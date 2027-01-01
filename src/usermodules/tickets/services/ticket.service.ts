import {
    AttachmentBuilder,
    ChannelType,
    DiscordAPIError,
    type Message,
    MessageFlags,
    OverwriteType,
    PermissionFlagsBits,
    type PermissionOverwriteOptions,
    RESTJSONErrorCodes,
} from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { downloadBytes } from "@/utils/download";
import { NO_PINGS } from "@/utils/format";
import { createLimiter, QueueFullError } from "@/utils/limiter";
import { Logger } from "@/utils/logging";
import { insertEvent, listEvents, type NewTicketEvent } from "../repository/events.repository";
import { allocateNumber, getGuild, isGuildConfigured } from "../repository/guilds.repository";
import {
    beginClose,
    cancelClose,
    claimTicket as claimRow,
    closeTicket as closeRow,
    getTicket,
    getTicketByChannel,
    insertTicket,
    listOpenByAuthor,
    listOpenByGuild,
    takeoverTicket as takeoverRow,
    unclaimTicket as unclaimRow,
    updateTicket,
} from "../repository/tickets.repository";
import { getType } from "../repository/types.repository";
import { settings } from "../settings";
import type { GuildRow, Priority, TicketAnswer, TicketEventRow, TicketRow, TypeRow } from "../types";
import { buildTicketMessage, type TicketMessagePayload } from "../views/ticket.render";
import { type AccessMember, canClaim, canClose, canManage, canTakeover, canUnclaim, isStaffFor } from "./access";
import { mergeAuthorPerms } from "./author-perms";
import { permissionName } from "./bot-perms";
import {
    canLog,
    claimChain,
    defaultLogDeps,
    type LogDeps,
    type LogFile,
    logEvent,
    type TicketLogEvent,
    transcriptTargets,
} from "./log.service";
import {
    limitToBot,
    memberOverwrite,
    type OverwriteSpec,
    settableBits,
    staffOverwrites,
    ticketOverwrites,
    toDiscordOverwrites,
    toEditOptions,
} from "./overwrites";
import {
    buildTranscriptHtml,
    extractComponentText,
    planAttachments,
    type SavedAttachment,
    safeFileName,
    type TranscriptMessage,
} from "./transcript";

const logger = new Logger("tickets");

export interface OpenInput {
    guildId: string;
    member: { id: string; username: string };
    typeId: number;
    answers: TicketAnswer[];
}

export type OpenResult = { ok: true; channelId: string; ticketId: number; number: number } | { ok: false; reason: string };

/** Where the channel will be created and what the bot may do there. */
export interface TargetInfo {
    /** Permission bits the bot can set on a channel created there, see `settableBits`. */
    bits: bigint;
    /** Readable name of that place, e.g. the category name. */
    where: string;
    /** Category to create the channel in, or null when none is set or it no longer exists. */
    parentId: string | null;
}

export interface TicketDeps {
    /** Keys `guild:user` of the tickets being created right now. */
    locks: Set<string>;
    getGuild(guildId: string): Promise<GuildRow>;
    isConfigured(guildId: string): Promise<boolean>;
    getType(typeId: number): Promise<TypeRow | null>;
    listOpenByAuthor(guildId: string, authorId: string): Promise<TicketRow[]>;
    allocateNumber(guildId: string): Promise<number>;
    insertTicket: typeof insertTicket;
    insertEvent(event: NewTicketEvent): Promise<unknown>;
    setControlMessage(ticketId: number, messageId: string): Promise<unknown>;
    guildInfo(guildId: string): Promise<{ name: string; botId: string; roleIds: ReadonlySet<string> }>;
    /** False only when Discord says the channel is gone (10003). */
    channelExists(channelId: string): Promise<boolean>;
    /** Closes the open ticket of a channel that was deleted by hand. */
    markDeleted(channelId: string): Promise<unknown>;
    /** The first of `categoryIds` that still exists, else no category. */
    inspectTarget(guildId: string, categoryIds: Array<string | null>): Promise<TargetInfo>;
    /** Returns the new channel id. Throws the Discord error as is. */
    createChannel(guildId: string, spec: { name: string; parentId: string | null; overwrites: OverwriteSpec[] }): Promise<string>;
    deleteChannel(channelId: string): Promise<void>;
    /** Returns the message id. */
    sendMessage(channelId: string, payload: TicketMessagePayload): Promise<string>;
    /** Posts to the log channel; must never throw. False when it should have been posted and wasn't. */
    log(guild: GuildRow, event: TicketLogEvent): Promise<boolean>;
}

const transcripts = createLimiter(settings.transcriptQueue);

const sharedLocks = new Set<string>();

const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

/** True when Discord refused the channel because its category holds 50 channels. */
export function isCategoryFull(err: unknown): boolean {
    return (
        err instanceof DiscordAPIError &&
        err.code === RESTJSONErrorCodes.InvalidFormBodyOrContentType &&
        /maximum number of channels/i.test(err.message)
    );
}

const isDenied = (err: unknown) => err instanceof DiscordAPIError && (err.code === 50013 || err.code === 50001);
const CANT_CREATE = "I can't create ticket channels here. An admin must give me Manage Channels and Manage Roles.";

/** A readable line for a failed channel edit; the error is logged. */
function editFailure(err: unknown, what: string): string {
    logger.warn(`Could not ${what}: ${asError(err).message}`);
    if (isDenied(err)) return "I can't change this channel's permissions. An admin must give me Manage Channels and Manage Roles.";
    if (err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.UnknownChannel) return "This ticket's channel no longer exists.";
    return "Discord refused the change. Try again.";
}

/** Opens a ticket: checks the rules, creates `ticket-N`, stores the row, posts the control message and logs. */
export async function openTicket(deps: TicketDeps, input: OpenInput): Promise<OpenResult> {
    const lockKey = `${input.guildId}:${input.member.id}`;
    if (deps.locks.has(lockKey)) return { ok: false, reason: "Your ticket is already being created." };
    deps.locks.add(lockKey);
    try {
        return await open(deps, input);
    } finally {
        deps.locks.delete(lockKey);
    }
}

async function open(deps: TicketDeps, input: OpenInput): Promise<OpenResult> {
    const { guildId, member, typeId, answers } = input;
    if (!(await deps.isConfigured(guildId))) return { ok: false, reason: "Tickets are not set up on this server." };
    const type = await deps.getType(typeId);
    if (!type || type.guild_id !== guildId || !type.enabled) return { ok: false, reason: "This ticket type is no longer available." };

    const guild = await deps.getGuild(guildId);
    const rows = await deps.listOpenByAuthor(guildId, member.id);
    const openTickets: TicketRow[] = [];
    // Only a full list needs a look at Discord: a channel deleted while the bot was off must not count.
    for (const row of rows.length >= guild.max_open_per_user ? rows : []) {
        if (row.channel_id && !(await deps.channelExists(row.channel_id))) {
            await deps.markDeleted(row.channel_id).catch((err) => logger.warn(`Could not close ticket ${row.id}: ${asError(err).message}`));
            continue;
        }
        openTickets.push(row);
    }
    if (openTickets.length >= guild.max_open_per_user) {
        const links = openTickets.map((t) => (t.channel_id ? `<#${t.channel_id}>` : `#${t.number}`)).join(", ");
        const noun = openTickets.length === 1 ? "ticket" : "tickets";
        return { ok: false, reason: `You already have ${openTickets.length} open ${noun}: ${links}.` };
    }

    const info = await deps.guildInfo(guildId);
    const target = await deps.inspectTarget(guildId, [type.category_id, guild.default_category_id]);
    const { specs: overwrites, dropped } = limitToBot(
        ticketOverwrites({
            guild,
            type,
            authorId: member.id,
            botId: info.botId,
            authorPerms: mergeAuthorPerms(guild.author_perms, type.author_perms),
            knownRoleIds: info.roleIds,
        }),
        target.bits,
    );
    if (dropped.length > 0) logger.warn(`Ticket permissions skipped in guild ${guildId}: ${dropped.map(permissionName).join(", ")}`);

    const number = await deps.allocateNumber(guildId);
    let channelId: string;
    try {
        channelId = await deps.createChannel(guildId, { name: `ticket-${number}`, parentId: target.parentId, overwrites });
    } catch (err) {
        if (isCategoryFull(err)) return { ok: false, reason: "The ticket category is full." };
        if (isDenied(err)) {
            logger.warn(`Could not create a ticket channel in guild ${guildId}: ${asError(err).message}`);
            return { ok: false, reason: CANT_CREATE };
        }
        throw err;
    }

    let ticket: TicketRow;
    try {
        ticket = await deps.insertTicket({
            guildId,
            number,
            channelId,
            typeId: type.id,
            typeName: type.name,
            authorId: member.id,
            answers,
        });
        await deps.insertEvent({ ticketId: ticket.id, kind: "open", actorId: member.id });
    } catch (err) {
        await deps.deleteChannel(channelId).catch((e) => logger.error(asError(e)));
        throw err;
    }

    try {
        const payload = buildTicketMessage(ticket, type, guild, { authorUsername: member.username, serverName: info.name });
        const messageId = await deps.sendMessage(channelId, payload);
        await deps.setControlMessage(ticket.id, messageId);
    } catch (err) {
        logger.error(asError(err));
    }

    await deps.log(guild, { kind: "open", ticket });

    return { ok: true, channelId, ticketId: ticket.id, number };
}

const PAGE = 100;

const toTranscriptMessage = (m: Message): TranscriptMessage => ({
    id: m.id,
    authorId: m.author.id,
    authorName: m.member?.displayName ?? m.author.displayName,
    avatarUrl: m.author.displayAvatarURL({ extension: "png", size: 64 }),
    createdAt: m.createdAt,
    content: [m.content, extractComponentText(m.components.map((c) => c.toJSON()))].filter(Boolean).join("\n"),
    attachments: [...m.attachments.values()].map((a) => ({ id: a.id, name: a.name, url: a.url, size: a.size })),
    embeds: m.embeds.map((e) => ({ title: e.title, description: e.description })),
});

const textBytes = (m: TranscriptMessage) =>
    Buffer.byteLength(m.content) + m.embeds.reduce((sum, e) => sum + Buffer.byteLength(`${e.title ?? ""}${e.description ?? ""}`), 0);

/**
 * Reads a channel from its newest message back, up to the limits. Each page becomes plain text before the next one is
 * asked for, so only what the transcript needs stays in memory.
 */
export async function collectTranscript(
    fetchPage: (before: string | undefined) => Promise<ReadonlyMap<string, Message>>,
    limits: { messages: number; bytes: number } = { messages: settings.maxTranscriptMessages, bytes: settings.maxTranscriptBytes },
): Promise<{ messages: TranscriptMessage[]; cut: boolean }> {
    const found: TranscriptMessage[] = [];
    let bytes = 0;
    let cut = false;
    let before: string | undefined;
    for (;;) {
        // Newest first, whatever order the page came in.
        const page = [...(await fetchPage(before)).values()].sort((a, b) => b.createdTimestamp - a.createdTimestamp);
        for (const message of page) {
            if (found.length >= limits.messages || bytes >= limits.bytes) {
                cut = true;
                break;
            }
            const plain = toTranscriptMessage(message);
            bytes += textBytes(plain);
            found.push(plain);
        }
        before = page.at(-1)?.id;
        if (cut || page.length < PAGE) break;
    }
    return { messages: found.reverse(), cut };
}

export function defaultTicketDeps(client: BotClient, logDeps: LogDeps = defaultLogDeps(client)): TicketActionDeps {
    const deps: TicketActionDeps = {
        locks: sharedLocks,
        getGuild,
        isConfigured: isGuildConfigured,
        getType,
        listOpenByAuthor,
        allocateNumber,
        insertTicket,
        insertEvent: (event) => insertEvent(event),
        setControlMessage: (ticketId, messageId) => updateTicket(ticketId, { controlMessageId: messageId }),
        async guildInfo(guildId) {
            const guild = await client.guilds.fetch(guildId);
            return {
                name: guild.name,
                botId: client.user?.id ?? (await guild.members.fetchMe()).id,
                roleIds: new Set(guild.roles.cache.keys()),
            };
        },
        async channelExists(channelId) {
            try {
                // From the cache when it is there, and Discord is asked only for one that isn't.
                await client.channels.fetch(channelId);
                return true;
            } catch (err) {
                return !(err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.UnknownChannel);
            }
        },
        markDeleted: (channelId) => markChannelDeleted(deps, channelId),
        async inspectTarget(guildId, categoryIds) {
            // The cache holds every channel, so a deleted category costs no request on each open.
            const guild = await client.guilds.fetch(guildId);
            const me = guild.members.me ?? (await guild.members.fetchMe());
            for (const categoryId of categoryIds) {
                const category = categoryId ? guild.channels.cache.get(categoryId) : null;
                if (category?.type === ChannelType.GuildCategory) {
                    const bits = settableBits(me.permissions.bitfield, category.permissionsFor(me).bitfield);
                    return { bits, where: category.name, parentId: category.id };
                }
            }
            return { bits: me.permissions.bitfield, where: guild.name, parentId: null };
        },
        async createChannel(guildId, spec) {
            const guild = await client.guilds.fetch(guildId);
            const channel = await guild.channels.create({
                name: spec.name,
                type: ChannelType.GuildText,
                parent: spec.parentId ?? undefined,
                permissionOverwrites: toDiscordOverwrites(spec.overwrites),
            });
            return channel.id;
        },
        async deleteChannel(channelId) {
            try {
                const channel = await client.channels.fetch(channelId);
                await channel?.delete();
            } catch (err) {
                // Already gone is what was asked for.
                if (!(err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.UnknownChannel)) throw err;
            }
        },
        async sendMessage(channelId, payload) {
            const channel = await client.channels.fetch(channelId);
            if (!channel?.isSendable()) throw new Error(`Channel ${channelId} is not sendable`);
            const sent = await channel.send({ ...payload, flags: MessageFlags.IsComponentsV2 });
            return sent.id;
        },
        log: (guild, event) => logEvent(logDeps, guild, event),
        getTicket,
        getTicketByChannel,
        claimRow,
        unclaimRow,
        takeoverRow,
        beginClose: (id) => beginClose(id, settings.closeLeaseMs),
        cancelClose,
        closeRow,
        canLog: (channelId) => canLog(logDeps, channelId),
        updateTicket,
        listEvents,
        async memberName(guildId, userId) {
            const guild = await client.guilds.fetch(guildId);
            const member = await guild.members.fetch(userId).catch(() => null);
            if (member) return member.displayName;
            return (await client.users.fetch(userId).catch(() => null))?.username ?? userId;
        },
        async memberAccess(guildId, userId) {
            const guild = await client.guilds.fetch(guildId);
            const member = await guild.members.fetch(userId).catch(() => null);
            if (!member) return null;
            return {
                id: member.id,
                roleIds: [...member.roles.cache.keys()],
                hasAdministrator: member.permissions.has(PermissionFlagsBits.Administrator),
            };
        },
        async editControlMessage(channelId, messageId, payload) {
            const channel = await client.channels.fetch(channelId);
            if (!channel?.isTextBased() || !("messages" in channel)) return;
            await channel.messages.edit(messageId, {
                components: payload.components,
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: payload.allowedMentions,
            });
        },
        async sendNotice(channelId, content) {
            const channel = await client.channels.fetch(channelId);
            if (!channel?.isSendable()) throw new Error(`Channel ${channelId} is not sendable`);
            await channel.send({ content, allowedMentions: NO_PINGS });
        },
        async setParent(channelId, parentId) {
            const channel = await client.channels.fetch(channelId);
            if (channel?.type !== ChannelType.GuildText) throw new Error(`Channel ${channelId} is not a ticket channel`);
            await channel.setParent(parentId, { lockPermissions: false });
        },
        async roleOverwriteIds(channelId) {
            const channel = await client.channels.fetch(channelId);
            if (channel?.type !== ChannelType.GuildText) throw new Error(`Channel ${channelId} is not a ticket channel`);
            return channel.permissionOverwrites.cache.filter((o) => o.type === OverwriteType.Role).map((o) => o.id);
        },
        async editOverwrites(channelId, change) {
            const channel = await client.channels.fetch(channelId);
            if (channel?.type !== ChannelType.GuildText) throw new Error(`Channel ${channelId} is not a ticket channel`);
            const me = channel.guild.members.me ?? (await channel.guild.members.fetchMe());
            const { specs, dropped } = limitToBot(change.set, channel.permissionsFor(me)?.bitfield ?? 0n);
            if (dropped.length > 0)
                logger.warn(`Ticket permissions skipped in channel ${channelId}: ${dropped.map(permissionName).join(", ")}`);
            for (const id of change.remove) {
                if (channel.permissionOverwrites.cache.has(id)) await channel.permissionOverwrites.delete(id);
            }
            for (const spec of specs) await channel.permissionOverwrites.edit(spec.id, toEditOptions(spec) as PermissionOverwriteOptions);
        },
        async isBot(userId) {
            return (await client.users.fetch(userId).catch(() => null))?.bot ?? false;
        },
        listOpenByGuild,
        async fetchMessages(channelId) {
            const channel = await client.channels.fetch(channelId);
            if (!channel?.isTextBased()) return { messages: [], cut: false };
            return collectTranscript((before) => channel.messages.fetch({ limit: PAGE, before, cache: false }));
        },
        download: (url, maxBytes) => downloadBytes(url, { maxBytes, timeoutMs: settings.downloadTimeoutMs }).catch(() => null),
        async dm(userId, message) {
            try {
                const user = await client.users.fetch(userId);
                await user.send({
                    content: message.content,
                    files: message.files.map((f) => new AttachmentBuilder(Buffer.from(f.data), { name: f.name })),
                });
                return "sent";
            } catch (err) {
                if (err instanceof DiscordAPIError && DM_REFUSED.has(Number(err.code))) return "refused";
                logger.warn(`Could not DM a transcript to ${userId}: ${asError(err).message}`);
                return "failed";
            }
        },
    };
    return deps;
}

// ---------------------------------------------------------------------------
// Ticket actions
// ---------------------------------------------------------------------------

/** `refused`: the author can't be messaged (closed DMs, left the server). `failed`: anything else, worth another try. */
export type DmResult = "sent" | "refused" | "failed";

/** Closed DMs, no server in common, deleted account. */
const DM_REFUSED = new Set<number>([RESTJSONErrorCodes.CannotSendMessagesToThisUser, 50278, RESTJSONErrorCodes.UnknownUser]);

/** Discord and database access of the ticket actions, on top of the open path. */
export interface TicketActionDeps extends TicketDeps {
    getTicket(id: number): Promise<TicketRow | null>;
    getTicketByChannel(channelId: string): Promise<TicketRow | null>;
    /** Guarded updates: null means the row no longer matched (lost race). */
    claimRow(id: number, userId: string): Promise<TicketRow | null>;
    unclaimRow(id: number, fromUserId: string): Promise<TicketRow | null>;
    takeoverRow(id: number, userId: string, fromUserId: string): Promise<TicketRow | null>;
    /** Starts a close: null when the ticket is closed or someone else is closing it. */
    beginClose(id: number): Promise<TicketRow | null>;
    /** Ends a close that failed, so it can be tried again. */
    cancelClose(id: number): Promise<void>;
    closeRow(id: number, closedBy: string | null, reason: string | null): Promise<TicketRow | null>;
    updateTicket: typeof updateTicket;
    listEvents(ticketId: number, kinds: TicketEventRow["kind"][]): Promise<Pick<TicketEventRow, "kind" | "actor_id">[]>;
    /** Display name, falling back to the id. */
    memberName(guildId: string, userId: string): Promise<string>;
    /** Null when the user is not in the server. */
    memberAccess(guildId: string, userId: string): Promise<AccessMember | null>;
    /** Throws when the message is gone. */
    editControlMessage(channelId: string, messageId: string, payload: TicketMessagePayload): Promise<void>;
    sendNotice(channelId: string, content: string): Promise<void>;
    /** Moves the channel without syncing the category permissions. */
    setParent(channelId: string, parentId: string | null): Promise<void>;
    /** Ids of the role overwrites on the channel. */
    roleOverwriteIds(channelId: string): Promise<string[]>;
    /**
     * Removes the overwrites of `remove`, then edits those of `set` one by one (bits the bot can't set are dropped);
     * every other overwrite stays. Throws when Discord refuses.
     */
    editOverwrites(channelId: string, change: { remove: string[]; set: OverwriteSpec[] }): Promise<void>;
    /** True when the user is a bot account. */
    isBot(userId: string): Promise<boolean>;
    listOpenByGuild(guildId: string): Promise<TicketRow[]>;
    /** The newest messages of the channel up to the limits, oldest first. `cut`: older ones were left out. */
    fetchMessages(channelId: string): Promise<{ messages: TranscriptMessage[]; cut: boolean }>;
    /** Null when the file can't be downloaded, takes too long or is over `maxBytes`. */
    download(url: string, maxBytes: number): Promise<Uint8Array | null>;
    dm(userId: string, message: { content: string; files: LogFile[] }): Promise<DmResult>;
    /** Whether the log channel can be posted in now. Never throws. */
    canLog(channelId: string): Promise<boolean>;
}

export type ActionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; reason: string };

export interface ActionInput {
    ticketId: number;
    actor: AccessMember;
}

interface Ctx {
    ticket: TicketRow;
    guild: GuildRow;
    type: TypeRow | null;
}

const fail = (reason: string) => ({ ok: false as const, reason });
const GONE = "This ticket no longer exists.";
const CLOSED = "This ticket is closed.";
const CHANNEL_DELETED = "Channel deleted";
const CANT_DELETE = "This ticket is closed, but I couldn't delete this channel. Close it again to retry.";
const CLOSING = "This ticket is already being closed. If it's still here in 10 minutes, try again.";
const CANT_READ = "I couldn't read the messages for the transcript, so the ticket stays open. Try again.";
const BUSY = "I'm saving other tickets right now. Try again in a minute.";
const CANT_DM = "I couldn't send the author the transcript, so the ticket stays open. Try again.";
const cantLog = (channelId: string) =>
    `I couldn't post the transcript in <#${channelId}>, so the ticket stays open. An admin must fix my permissions there or change the log channel in \`/ticket settings\`.`;
const REASON_LOG_MAX = 1000;

async function load(deps: TicketActionDeps, ticketId: number): Promise<Ctx | null> {
    const ticket = await deps.getTicket(ticketId);
    if (!ticket) return null;
    const [guild, type] = await Promise.all([
        deps.getGuild(ticket.guild_id),
        ticket.type_id ? deps.getType(ticket.type_id) : Promise.resolve(null),
    ]);
    return { ticket, guild, type };
}

/** Edits the control message to match the row; a missing message or a failed edit is ignored. */
async function refreshControl(deps: TicketActionDeps, ticket: TicketRow, guild: GuildRow, type: TypeRow | null): Promise<void> {
    if (!ticket.channel_id || !ticket.control_message_id) return;
    try {
        const [info, authorName] = await Promise.all([deps.guildInfo(ticket.guild_id), deps.memberName(ticket.guild_id, ticket.author_id)]);
        const payload = buildTicketMessage(ticket, type, guild, { authorUsername: authorName, serverName: info.name });
        await deps.editControlMessage(ticket.channel_id, ticket.control_message_id, payload);
    } catch (err) {
        logger.warn(`Could not refresh the control message of ticket ${ticket.id}: ${asError(err).message}`);
    }
}

/** Why a guarded update found nothing: reads the row again. */
async function holderReason(deps: TicketActionDeps, ticketId: number): Promise<string> {
    const fresh = await deps.getTicket(ticketId);
    if (!fresh || fresh.status !== "open") return CLOSED;
    return fresh.claimed_by ? `This ticket changed hands. <@${fresh.claimed_by}> handles it now.` : "This ticket is not claimed.";
}

export async function claimTicket(deps: TicketActionDeps, input: ActionInput): Promise<ActionResult<{ ticket: TicketRow }>> {
    const ctx = await load(deps, input.ticketId);
    if (!ctx) return fail(GONE);
    const access = canClaim(input.actor, ctx.guild, ctx.type, ctx.ticket);
    if (!access.ok) return fail(access.reason);

    const ticket = await deps.claimRow(ctx.ticket.id, input.actor.id);
    if (!ticket) {
        const fresh = await deps.getTicket(ctx.ticket.id);
        if (!fresh || fresh.status !== "open") return fail(CLOSED);
        return fail(
            fresh.claimed_by
                ? `<@${fresh.claimed_by}> claimed this ticket first. Use Take over if you want it.`
                : "Could not claim this ticket. Try again.",
        );
    }
    await deps.insertEvent({ ticketId: ticket.id, kind: "claim", actorId: input.actor.id });
    await refreshControl(deps, ticket, ctx.guild, ctx.type);
    await deps.log(ctx.guild, { kind: "claim", ticket, actorId: input.actor.id });
    return { ok: true, ticket };
}

export async function unclaimTicket(deps: TicketActionDeps, input: ActionInput): Promise<ActionResult<{ ticket: TicketRow }>> {
    const ctx = await load(deps, input.ticketId);
    if (!ctx) return fail(GONE);
    const access = canUnclaim(input.actor, ctx.guild, ctx.ticket);
    if (!access.ok) return fail(access.reason);
    const previousId = ctx.ticket.claimed_by as string;

    const ticket = await deps.unclaimRow(ctx.ticket.id, previousId);
    if (!ticket) return fail(await holderReason(deps, ctx.ticket.id));
    await deps.insertEvent({ ticketId: ticket.id, kind: "unclaim", actorId: input.actor.id, targetId: previousId });
    await refreshControl(deps, ticket, ctx.guild, ctx.type);
    await deps.log(ctx.guild, { kind: "unclaim", ticket, actorId: input.actor.id, previousId });
    return { ok: true, ticket };
}

/** `expectedClaimer` is the claimer the confirm showed; a different current claimer cancels the take over. */
export async function takeoverTicket(
    deps: TicketActionDeps,
    input: ActionInput & { expectedClaimer: string },
): Promise<ActionResult<{ ticket: TicketRow }>> {
    const ctx = await load(deps, input.ticketId);
    if (!ctx) return fail(GONE);
    const access = canTakeover(input.actor, ctx.guild, ctx.type, ctx.ticket);
    if (!access.ok) return fail(access.reason);

    const ticket = await deps.takeoverRow(ctx.ticket.id, input.actor.id, input.expectedClaimer);
    if (!ticket) return fail(await holderReason(deps, ctx.ticket.id));
    await deps.insertEvent({ ticketId: ticket.id, kind: "takeover", actorId: input.actor.id, targetId: input.expectedClaimer });
    await refreshControl(deps, ticket, ctx.guild, ctx.type);
    if (ticket.channel_id) {
        await deps
            .sendNotice(ticket.channel_id, `<@${input.actor.id}> took over this ticket from <@${input.expectedClaimer}>.`)
            .catch((err) => logger.warn(`Could not post the take over notice of ticket ${ticket.id}: ${asError(err).message}`));
    }
    await deps.log(ctx.guild, { kind: "takeover", ticket, actorId: input.actor.id, fromId: input.expectedClaimer });
    return { ok: true, ticket };
}

/** This bot or any other bot account. */
async function isBotUser(deps: TicketActionDeps, guildId: string, userId: string): Promise<boolean> {
    const { botId } = await deps.guildInfo(guildId);
    return userId === botId || (await deps.isBot(userId));
}

export async function addMember(
    deps: TicketActionDeps,
    input: ActionInput & { userId: string },
): Promise<ActionResult<{ ticket: TicketRow }>> {
    const ctx = await load(deps, input.ticketId);
    if (!ctx) return fail(GONE);
    const access = canManage(input.actor, ctx.guild, ctx.type, ctx.ticket);
    if (!access.ok) return fail(access.reason);
    const { ticket, guild, type } = ctx;
    if (!ticket.channel_id) return fail(GONE);
    if (input.userId === ticket.author_id) return fail("The author already has access.");
    if (await isBotUser(deps, ticket.guild_id, input.userId)) return fail("Bots can't be added to a ticket.");
    if (!(await deps.memberAccess(ticket.guild_id, input.userId))) return fail("That user is not in this server.");

    const perms = mergeAuthorPerms(guild.author_perms, type?.author_perms);
    try {
        await deps.editOverwrites(ticket.channel_id, { remove: [], set: [memberOverwrite(input.userId, perms)] });
    } catch (err) {
        return fail(editFailure(err, `add a member to ticket ${ticket.id}`));
    }
    await deps.insertEvent({ ticketId: ticket.id, kind: "add", actorId: input.actor.id, targetId: input.userId });
    await deps.log(guild, { kind: "members", ticket, actorId: input.actor.id, targetId: input.userId, action: "add" });
    return { ok: true, ticket };
}

/** Removes an added member; the author can never be removed. */
export async function removeMember(
    deps: TicketActionDeps,
    input: ActionInput & { userId: string },
): Promise<ActionResult<{ ticket: TicketRow }>> {
    const ctx = await load(deps, input.ticketId);
    if (!ctx) return fail(GONE);
    const access = canManage(input.actor, ctx.guild, ctx.type, ctx.ticket);
    if (!access.ok) return fail(access.reason);
    const { ticket, guild } = ctx;
    if (!ticket.channel_id) return fail(GONE);
    if (input.userId === ticket.author_id) return fail("The author can't be removed from their ticket.");
    if (await isBotUser(deps, ticket.guild_id, input.userId)) return fail("Bots can't be removed from a ticket.");

    try {
        await deps.editOverwrites(ticket.channel_id, { remove: [input.userId], set: [] });
    } catch (err) {
        return fail(editFailure(err, `remove a member from ticket ${ticket.id}`));
    }
    await deps.insertEvent({ ticketId: ticket.id, kind: "remove", actorId: input.actor.id, targetId: input.userId });
    await deps.log(guild, { kind: "members", ticket, actorId: input.actor.id, targetId: input.userId, action: "remove" });
    return { ok: true, ticket };
}

/** Priority is shown on the control message and kept in the events; it has no log event. */
export async function setPriority(
    deps: TicketActionDeps,
    input: ActionInput & { priority: Priority },
): Promise<ActionResult<{ ticket: TicketRow }>> {
    const ctx = await load(deps, input.ticketId);
    if (!ctx) return fail(GONE);
    const access = canManage(input.actor, ctx.guild, ctx.type, ctx.ticket);
    if (!access.ok) return fail(access.reason);
    if (ctx.ticket.priority === input.priority) return { ok: true, ticket: ctx.ticket };

    const ticket = await deps.updateTicket(ctx.ticket.id, { priority: input.priority });
    if (!ticket) return fail(GONE);
    await deps.insertEvent({
        ticketId: ticket.id,
        kind: "priority",
        actorId: input.actor.id,
        data: { from: ctx.ticket.priority, to: input.priority },
    });
    await refreshControl(deps, ticket, ctx.guild, ctx.type);
    return { ok: true, ticket };
}

/** Best effort: puts the staff overwrites of the old type back after a failed transfer. */
async function restoreStaff(
    deps: TicketActionDeps,
    channelId: string,
    present: string[],
    guild: GuildRow,
    oldType: TypeRow | null,
    roleIds: ReadonlySet<string>,
): Promise<void> {
    try {
        const old = staffOverwrites(guild, oldType, roleIds);
        const now = await deps.roleOverwriteIds(channelId);
        await deps.editOverwrites(channelId, {
            remove: now.filter((id) => id !== guild.guild_id && !present.includes(id)),
            set: old.filter((spec) => present.includes(spec.id) && !now.includes(spec.id)),
        });
    } catch (err) {
        logger.warn(`Could not restore the permissions of channel ${channelId}: ${asError(err).message}`);
    }
}

/**
 * Changes the type: moves the channel to the new category (permissions not synced), swaps the staff overwrites,
 * and clears the claim when the claimer is not staff of the new type (Ticket Admins always are).
 */
export async function transferTicket(
    deps: TicketActionDeps,
    input: ActionInput & { newTypeId: number },
): Promise<ActionResult<{ ticket: TicketRow; unclaimedId: string | null }>> {
    const ctx = await load(deps, input.ticketId);
    if (!ctx) return fail(GONE);
    const access = canManage(input.actor, ctx.guild, ctx.type, ctx.ticket);
    if (!access.ok) return fail(access.reason);
    const { guild, type: oldType } = ctx;
    const channelId = ctx.ticket.channel_id;
    if (!channelId) return fail(GONE);

    const newType = await deps.getType(input.newTypeId);
    if (!newType || newType.guild_id !== guild.guild_id || !newType.enabled) return fail("This ticket type is no longer available.");
    if (newType.id === ctx.ticket.type_id) return fail("This ticket already has that type.");

    const info = await deps.guildInfo(guild.guild_id);
    const newStaff = staffOverwrites(guild, newType, info.roleIds);
    const target = await deps.inspectTarget(guild.guild_id, [newType.category_id, guild.default_category_id]);

    // Overwrites first, then the move; a failure leaves the row untouched and puts the overwrites back.
    let present: string[] = [];
    try {
        present = await deps.roleOverwriteIds(channelId);
        const keep = new Set([guild.guild_id, ...newStaff.map((s) => s.id)]);
        await deps.editOverwrites(channelId, { remove: present.filter((id) => !keep.has(id)), set: newStaff });
        await deps.setParent(channelId, target.parentId);
    } catch (err) {
        await restoreStaff(deps, channelId, present, guild, oldType, info.roleIds);
        return fail(editFailure(err, `transfer ticket ${ctx.ticket.id}`));
    }

    let ticket = await deps.updateTicket(ctx.ticket.id, { typeId: newType.id, typeName: newType.name });
    if (!ticket) return fail(GONE);
    await deps.insertEvent({
        ticketId: ticket.id,
        kind: "transfer",
        actorId: input.actor.id,
        data: { fromTypeId: ctx.ticket.type_id, from: ctx.ticket.type_name, toTypeId: newType.id, to: newType.name },
    });

    let unclaimedId: string | null = null;
    const claimer = ticket.claimed_by;
    if (claimer) {
        const member = await deps.memberAccess(guild.guild_id, claimer);
        if (!member || !isStaffFor(member, guild, newType)) {
            const cleared = await deps.unclaimRow(ticket.id, claimer);
            if (cleared) {
                ticket = cleared;
                unclaimedId = claimer;
                await deps.insertEvent({
                    ticketId: ticket.id,
                    kind: "unclaim",
                    actorId: input.actor.id,
                    targetId: claimer,
                    data: { reason: "transfer" },
                });
            }
        }
    }

    await refreshControl(deps, ticket, guild, newType);
    await deps.log(guild, {
        kind: "transfer",
        ticket,
        actorId: input.actor.id,
        fromTypeName: ctx.ticket.type_name,
        toTypeName: newType.name,
        unclaimedId: unclaimedId ?? undefined,
    });
    return { ok: true, ticket, unclaimedId };
}

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Everything the close log needs that does not depend on a transcript. */
async function closeLogBase(deps: TicketActionDeps, closed: TicketRow, closedBy: string | null, reason: string | null) {
    const events = await deps.listEvents(closed.id, ["claim", "takeover", "unclaim"]);
    return {
        kind: "close" as const,
        ticket: closed,
        closedBy,
        reason: reason ? truncate(reason, REASON_LOG_MAX) : null,
        claimChain: claimChain(events),
        durationMs: (closed.closed_at ?? new Date()).getTime() - closed.opened_at.getTime(),
    };
}

interface BuiltTranscript {
    /** The log copy: re-uploaded attachments are noted as saved in the log message. */
    transcript: LogFile;
    /** The same transcript linking the original URLs: for the DM and as the fallback of a failed log. */
    plain: LogFile;
    attachments: LogFile[];
    serverName: string;
}

const encodeHtml = (html: string): Uint8Array => new TextEncoder().encode(html);

/** Fetches the channel, re-uploads the attachments that fit the budget (only when `save`) and builds the HTML. */
async function buildTranscript(deps: TicketActionDeps, ticket: TicketRow, channelId: string, save: boolean): Promise<BuiltTranscript> {
    const [info, authorName, { messages, cut }] = await Promise.all([
        deps.guildInfo(ticket.guild_id),
        deps.memberName(ticket.guild_id, ticket.author_id),
        deps.fetchMessages(channelId),
    ]);
    const fileName = `ticket-${ticket.number}.html`;
    const page = (saved: SavedAttachment[], linkOriginals: boolean): LogFile => ({
        name: fileName,
        data: encodeHtml(
            buildTranscriptHtml({
                ticket,
                serverName: info.name,
                authorName,
                messages,
                cut,
                maxBytes: settings.maxTranscriptBytes,
                saved,
                linkOriginals,
            }),
        ),
    });
    const plain = page([], true);
    if (!save) return { transcript: plain, plain, attachments: [], serverName: info.name };

    // The transcript counts against the upload budget too.
    const maxBytes = settings.maxLogUploadBytes;
    const budget = maxBytes - plain.data.byteLength;
    const planned = planAttachments(messages, { maxBytes: budget, maxFiles: settings.maxLogFiles - 1 });
    const saved: SavedAttachment[] = [];
    const attachments: LogFile[] = [];
    let total = 0;
    for (const [index, attachment] of planned.entries()) {
        const data = await deps.download(attachment.url, budget - total).catch(() => null);
        if (!data || total + data.byteLength > budget) continue;
        total += data.byteLength;
        const name = `${index + 1}-${safeFileName(attachment.name)}`;
        saved.push({ id: attachment.id, fileName: name });
        attachments.push({ name, data });
    }
    if (saved.length === 0) return { transcript: page([], false), plain, attachments, serverName: info.name };

    // The "saved" notes make the page a little bigger: drop the last attachments until everything fits.
    let transcript = page(saved, false);
    while (attachments.length > 0 && total + transcript.data.byteLength > maxBytes) {
        const dropped = attachments.pop() as LogFile;
        saved.pop();
        total -= dropped.data.byteLength;
        transcript = page(saved, false);
    }
    return { transcript: attachments.length > 0 ? transcript : page([], false), plain, attachments, serverName: info.name };
}

/**
 * Saves the transcript where the server wants it and posts the close log. Nothing is closed yet, so a failure keeps the
 * ticket. The DM goes before the log, which notes an author who can't be messaged; the log channel is checked before
 * the DM, so a broken one doesn't send the author a copy on every try.
 */
async function deliverTranscript(
    deps: TicketActionDeps,
    guild: GuildRow,
    closing: TicketRow,
    reason: string | null,
): Promise<ActionResult<{ dmFailed: boolean }>> {
    const channelId = closing.channel_id;
    const targets = transcriptTargets(guild);
    const logChannelId = guild.log_channel_id as string;
    if (channelId && targets.log && !(await deps.canLog(logChannelId))) return fail(cantLog(logChannelId));

    let built: BuiltTranscript | null = null;
    if (channelId && (targets.log || targets.dm)) {
        try {
            built = await buildTranscript(deps, closing, channelId, targets.log);
        } catch (err) {
            logger.error(asError(err));
            return fail(CANT_READ);
        }
    }

    let dm: DmResult = "sent";
    if (built && targets.dm) {
        const content = `Here is the transcript of your ticket #${closing.number} in **${built.serverName}**.`;
        dm = await deps.dm(closing.author_id, { content, files: [built.plain] });
        // With a log the transcript is saved anyway.
        if (dm === "failed" && !targets.log) return fail(CANT_DM);
    }

    const posted = await deps.log(guild, {
        ...(await closeLogBase(deps, closing, closing.closed_by, reason)),
        transcript: built?.transcript.name,
        files: built ? [built.transcript, ...built.attachments] : undefined,
        attachments: built?.attachments.map((a) => a.name),
        fallback: built && built.attachments.length > 0 ? built.plain : undefined,
        dmFailed: dm !== "sent",
    });
    if (!posted && built && targets.log) return fail(cantLog(logChannelId));
    return { ok: true, dmFailed: dm !== "sent" };
}

/**
 * Closes a ticket. Order: claim the close, transcript, DM and log, guarded status update, channel delete. Until the
 * status update the ticket is open, so a failure or a restart leaves one that can be closed again. After it, closing
 * again only deletes the channel that is left.
 */
export async function closeTicket(
    deps: TicketActionDeps,
    input: ActionInput & { reason?: string | null; deferDelete?: boolean },
): Promise<Closed> {
    const ctx = await load(deps, input.ticketId);
    if (!ctx) return fail(GONE);
    const access = canClose(input.actor, ctx.guild, ctx.type, ctx.ticket);
    if (!access.ok) return fail(access.reason);

    const done = async (ticket: TicketRow, dmFailed: boolean) => {
        const channelId = ticket.channel_id;
        // With `deferDelete` the caller finishes after it answered, so its last edit never meets a deleted channel.
        const finish = async () => {
            if (!channelId) return;
            try {
                await deps.deleteChannel(channelId);
            } catch (err) {
                logger.error(asError(err));
                await deps
                    .sendNotice(channelId, CANT_DELETE)
                    .catch((e) => logger.warn(`Could not post the close notice of ticket ${ticket.id}: ${asError(e).message}`));
            }
        };
        if (!input.deferDelete) await finish();
        return { ok: true as const, ticket, dmFailed, finish };
    };

    if (ctx.ticket.status !== "open") {
        const left = ctx.ticket.channel_id !== null && (await deps.channelExists(ctx.ticket.channel_id));
        return left ? done(ctx.ticket, false) : fail(CLOSED);
    }

    const targets = transcriptTargets(ctx.guild);
    const needsTranscript = ctx.ticket.channel_id !== null && (targets.log || targets.dm);
    if (!needsTranscript) return closeOpen(deps, ctx, input, done);
    // The turn comes before the close starts, so waiting doesn't use up its lease.
    return transcripts
        .run(() => closeOpen(deps, ctx, input, done))
        .catch((err) => {
            if (err instanceof QueueFullError) return fail(BUSY);
            throw err;
        });
}

type Closed = ActionResult<{ ticket: TicketRow; dmFailed: boolean; finish: () => Promise<void> }>;

/** The close of a ticket that was open a moment ago. */
async function closeOpen(
    deps: TicketActionDeps,
    ctx: Ctx,
    input: ActionInput & { reason?: string | null },
    done: (ticket: TicketRow, dmFailed: boolean) => Promise<Closed>,
): Promise<Closed> {
    const reason = input.reason?.trim() || null;
    const claimed = await deps.beginClose(ctx.ticket.id);
    if (!claimed) return fail((await deps.getTicket(ctx.ticket.id))?.status === "open" ? CLOSING : CLOSED);

    const giveUp = () =>
        deps.cancelClose(claimed.id).catch((err) => logger.warn(`Could not release ticket ${claimed.id}: ${asError(err).message}`));
    let closed: TicketRow | null;
    let dmFailed: boolean;
    try {
        const closing: TicketRow = {
            ...claimed,
            status: "closed",
            closed_at: new Date(),
            closed_by: input.actor.id,
            close_reason: reason,
        };
        const delivered = await deliverTranscript(deps, ctx.guild, closing, reason);
        if (!delivered.ok) {
            await giveUp();
            return delivered;
        }
        dmFailed = delivered.dmFailed;
        closed = await deps.closeRow(claimed.id, input.actor.id, reason);
    } catch (err) {
        await giveUp();
        throw err;
    }
    if (!closed) return fail(CLOSED);
    await deps.insertEvent({ ticketId: closed.id, kind: "close", actorId: input.actor.id, data: reason ? { reason } : null });
    return done(closed, dmFailed);
}

/**
 * Re-applies the staff and admin overwrites of every open ticket of the guild after a role list changed: roles that
 * are no longer staff lose their overwrite, new ones get it. Never throws.
 */
export async function syncStaffOverwrites(deps: TicketActionDeps, guildId: string): Promise<void> {
    try {
        const [guild, info, tickets] = await Promise.all([deps.getGuild(guildId), deps.guildInfo(guildId), deps.listOpenByGuild(guildId)]);
        const types = new Map<number, TypeRow | null>();
        for (const ticket of tickets) {
            const channelId = ticket.channel_id;
            if (!channelId) continue;
            try {
                if (ticket.type_id && !types.has(ticket.type_id)) types.set(ticket.type_id, await deps.getType(ticket.type_id));
                const wanted = staffOverwrites(guild, ticket.type_id ? (types.get(ticket.type_id) ?? null) : null, info.roleIds);
                const keep = new Set([guildId, ...wanted.map((s) => s.id)]);
                const stale = (await deps.roleOverwriteIds(channelId)).filter((id) => !keep.has(id));
                await deps.editOverwrites(channelId, { remove: stale, set: wanted });
            } catch (err) {
                logger.warn(`Could not sync the roles of ticket ${ticket.id}: ${asError(err).message}`);
            }
        }
    } catch (err) {
        logger.warn(`Could not sync the ticket roles of guild ${guildId}: ${asError(err).message}`);
    }
}

/** A ticket channel deleted by hand: the open ticket is closed with reason "Channel deleted", logged, without a transcript. */
export async function markChannelDeleted(deps: TicketActionDeps, channelId: string): Promise<TicketRow | null> {
    const ticket = await deps.getTicketByChannel(channelId);
    if (!ticket || ticket.status !== "open") return null;
    const closed = await deps.closeRow(ticket.id, null, CHANNEL_DELETED);
    if (!closed) return null;
    await deps.insertEvent({ ticketId: closed.id, kind: "close", actorId: null, data: { reason: CHANNEL_DELETED } });
    const guild = await deps.getGuild(closed.guild_id);
    await deps.log(guild, await closeLogBase(deps, closed, null, CHANNEL_DELETED));
    return closed;
}
