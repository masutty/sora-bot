import {
    AttachmentBuilder,
    ChannelType,
    DiscordAPIError,
    type Message,
    MessageFlags,
    PermissionFlagsBits,
    RESTJSONErrorCodes,
} from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import { insertEvent, listEvents, type NewTicketEvent } from "../repository/events.repository";
import { allocateNumber, getGuild, isGuildConfigured } from "../repository/guilds.repository";
import {
    claimTicket as claimRow,
    closeTicket as closeRow,
    getTicket,
    getTicketByChannel,
    insertTicket,
    listOpenByAuthor,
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
import { formatMissing, missingPerms } from "./bot-perms";
import { claimChain, defaultLogDeps, type LogDeps, type LogFile, logEvent, type TicketLogEvent } from "./log.service";
import { memberOverwrite, type OverwriteSpec, staffOverwrites, ticketOverwrites, toDiscordOverwrites } from "./overwrites";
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
    /** Permission bits of the bot in the target category (or the guild when there is none). */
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
    guildInfo(guildId: string): Promise<{ name: string; botId: string }>;
    inspectTarget(guildId: string, categoryId: string | null): Promise<TargetInfo>;
    /** Returns the new channel id. Throws the Discord error as is. */
    createChannel(guildId: string, spec: { name: string; parentId: string | null; overwrites: OverwriteSpec[] }): Promise<string>;
    deleteChannel(channelId: string): Promise<void>;
    /** Returns the message id. */
    sendMessage(channelId: string, payload: TicketMessagePayload): Promise<string>;
    /** Posts to the log channel; must never throw. */
    log(guild: GuildRow, event: TicketLogEvent): Promise<void>;
}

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
    const openTickets = await deps.listOpenByAuthor(guildId, member.id);
    if (openTickets.length >= guild.max_open_per_user) {
        const links = openTickets.map((t) => (t.channel_id ? `<#${t.channel_id}>` : `#${t.number}`)).join(", ");
        const noun = openTickets.length === 1 ? "ticket" : "tickets";
        return { ok: false, reason: `You already have ${openTickets.length} open ${noun}: ${links}.` };
    }

    const info = await deps.guildInfo(guildId);
    const overwrites = ticketOverwrites({
        guild,
        type,
        authorId: member.id,
        botId: info.botId,
        authorPerms: mergeAuthorPerms(guild.author_perms, type.author_perms),
    });
    const target = await deps.inspectTarget(guildId, type.category_id ?? guild.default_category_id);
    const missing = formatMissing(missingPerms(target.bits, overwrites), target.where, "open tickets");
    if (missing) return { ok: false, reason: missing };

    const number = await deps.allocateNumber(guildId);
    let channelId: string;
    try {
        channelId = await deps.createChannel(guildId, { name: `ticket-${number}`, parentId: target.parentId, overwrites });
    } catch (err) {
        if (isCategoryFull(err)) return { ok: false, reason: "The ticket category is full." };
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

export function defaultTicketDeps(client: BotClient, logDeps: LogDeps = defaultLogDeps(client)): TicketActionDeps {
    return {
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
            return { name: guild.name, botId: client.user?.id ?? (await guild.members.fetchMe()).id };
        },
        async inspectTarget(guildId, categoryId) {
            const guild = await client.guilds.fetch(guildId);
            const me = guild.members.me ?? (await guild.members.fetchMe());
            const category = categoryId ? await guild.channels.fetch(categoryId).catch(() => null) : null;
            if (category?.type === ChannelType.GuildCategory) {
                return { bits: category.permissionsFor(me).bitfield, where: category.name, parentId: category.id };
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
            const channel = await client.channels.fetch(channelId);
            await channel?.delete();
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
        closeRow,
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
        async editOverwrites(channelId, change) {
            const channel = await client.channels.fetch(channelId);
            if (channel?.type !== ChannelType.GuildText) throw new Error(`Channel ${channelId} is not a ticket channel`);
            const touched = new Set([...change.remove, ...change.set.map((spec) => spec.id)]);
            const kept = channel.permissionOverwrites.cache
                .filter((o) => !touched.has(o.id))
                .map((o) => ({ id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield }));
            await channel.permissionOverwrites.set([...kept, ...toDiscordOverwrites(change.set)]);
        },
        async fetchMessages(channelId) {
            const channel = await client.channels.fetch(channelId);
            if (!channel?.isTextBased()) return [];
            const found: Message[] = [];
            let before: string | undefined;
            for (;;) {
                const page = await channel.messages.fetch({ limit: 100, before });
                found.push(...page.values());
                before = page.lastKey();
                if (page.size < 100 || !before) break;
            }
            found.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
            return found.map((m) => ({
                id: m.id,
                authorId: m.author.id,
                authorName: m.member?.displayName ?? m.author.displayName,
                avatarUrl: m.author.displayAvatarURL({ extension: "png", size: 64 }),
                createdAt: m.createdAt,
                content: [m.content, extractComponentText(m.components.map((c) => c.toJSON()))].filter(Boolean).join("\n"),
                attachments: [...m.attachments.values()].map((a) => ({ id: a.id, name: a.name, url: a.url, size: a.size })),
                embeds: m.embeds.map((e) => ({ title: e.title, description: e.description })),
            }));
        },
        async download(url) {
            const response = await fetch(url);
            return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
        },
        async dm(userId, message) {
            try {
                const user = await client.users.fetch(userId);
                await user.send({
                    content: message.content,
                    files: message.files.map((f) => new AttachmentBuilder(Buffer.from(f.data), { name: f.name })),
                });
                return true;
            } catch {
                return false;
            }
        },
    };
}

// ---------------------------------------------------------------------------
// Ticket actions
// ---------------------------------------------------------------------------

/** Discord and database access of the ticket actions, on top of the open path. */
export interface TicketActionDeps extends TicketDeps {
    getTicket(id: number): Promise<TicketRow | null>;
    getTicketByChannel(channelId: string): Promise<TicketRow | null>;
    /** Guarded updates: null means the row no longer matched (lost race). */
    claimRow(id: number, userId: string): Promise<TicketRow | null>;
    unclaimRow(id: number, fromUserId: string): Promise<TicketRow | null>;
    takeoverRow(id: number, userId: string, fromUserId: string): Promise<TicketRow | null>;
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
    /** Removes the overwrites of `remove`, then sets those of `set`; every other overwrite stays. */
    editOverwrites(channelId: string, change: { remove: string[]; set: OverwriteSpec[] }): Promise<void>;
    /** Every message of the channel, oldest first. */
    fetchMessages(channelId: string): Promise<TranscriptMessage[]>;
    /** Null when the file cannot be downloaded. */
    download(url: string): Promise<Uint8Array | null>;
    /** False when the user could not be messaged. */
    dm(userId: string, message: { content: string; files: LogFile[] }): Promise<boolean>;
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
    if (!(await deps.memberAccess(ticket.guild_id, input.userId))) return fail("That user is not in this server.");

    const perms = mergeAuthorPerms(guild.author_perms, type?.author_perms);
    await deps.editOverwrites(ticket.channel_id, { remove: [], set: [memberOverwrite(input.userId, perms)] });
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

    await deps.editOverwrites(ticket.channel_id, { remove: [input.userId], set: [] });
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

    const newStaff = staffOverwrites(guild, newType);
    const target = await deps.inspectTarget(guild.guild_id, newType.category_id ?? guild.default_category_id);
    const missing = formatMissing(missingPerms(target.bits, newStaff), target.where, "transfer tickets");
    if (missing) return fail(missing);

    await deps.setParent(channelId, target.parentId);
    const keep = new Set(newStaff.map((s) => s.id));
    const stale = staffOverwrites(guild, oldType)
        .map((s) => s.id)
        .filter((id) => !keep.has(id));
    await deps.editOverwrites(channelId, { remove: stale, set: newStaff });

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
    transcript: LogFile;
    attachments: LogFile[];
    serverName: string;
}

/** Fetches the channel, re-uploads the attachments that fit the budget and builds the HTML. */
async function buildTranscript(deps: TicketActionDeps, ticket: TicketRow, channelId: string): Promise<BuiltTranscript> {
    const [info, authorName, messages] = await Promise.all([
        deps.guildInfo(ticket.guild_id),
        deps.memberName(ticket.guild_id, ticket.author_id),
        deps.fetchMessages(channelId),
    ]);
    const maxBytes = settings.maxLogUploadBytes;
    const planned = planAttachments(messages, { maxBytes, maxFiles: settings.maxLogFiles - 1 });
    const saved: SavedAttachment[] = [];
    const attachments: LogFile[] = [];
    let total = 0;
    for (const [index, attachment] of planned.entries()) {
        const data = await deps.download(attachment.url).catch(() => null);
        if (!data || total + data.byteLength > maxBytes) continue;
        total += data.byteLength;
        const name = `${index + 1}-${safeFileName(attachment.name)}`;
        saved.push({ id: attachment.id, fileName: name });
        attachments.push({ name, data });
    }
    const html = buildTranscriptHtml({ ticket, serverName: info.name, authorName, messages, saved });
    const transcript = { name: `ticket-${ticket.number}.html`, data: new TextEncoder().encode(html) };
    return { transcript, attachments, serverName: info.name };
}

/**
 * Closes a ticket. Order: guarded status update, transcript, DM to the author (before the log, so the log can note a
 * failed DM), close log with the transcript, channel delete.
 */
export async function closeTicket(
    deps: TicketActionDeps,
    input: ActionInput & { reason?: string | null },
): Promise<ActionResult<{ ticket: TicketRow; dmFailed: boolean }>> {
    const ctx = await load(deps, input.ticketId);
    if (!ctx) return fail(GONE);
    const access = canClose(input.actor, ctx.guild, ctx.type, ctx.ticket);
    if (!access.ok) return fail(access.reason);
    const { guild } = ctx;

    const reason = input.reason?.trim() || null;
    const closed = await deps.closeRow(ctx.ticket.id, input.actor.id, reason);
    if (!closed) return fail(CLOSED);
    await deps.insertEvent({ ticketId: closed.id, kind: "close", actorId: input.actor.id, data: reason ? { reason } : null });

    const channelId = closed.channel_id;
    const logsClose = guild.log_events.includes("close") && guild.log_channel_id !== null;
    let built: BuiltTranscript | null = null;
    if (channelId && (logsClose || guild.dm_transcript)) {
        built = await buildTranscript(deps, closed, channelId).catch((err) => {
            logger.error(asError(err));
            return null;
        });
    }

    let dmFailed = false;
    if (built && guild.dm_transcript) {
        const content = `Here is the transcript of your ticket #${closed.number} in **${built.serverName}**.`;
        dmFailed = !(await deps.dm(closed.author_id, { content, files: [built.transcript] }).catch(() => false));
    }

    await deps.log(guild, {
        ...(await closeLogBase(deps, closed, input.actor.id, reason)),
        transcript: built?.transcript.name,
        files: built ? [built.transcript, ...built.attachments] : undefined,
        dmFailed,
    });

    if (channelId) {
        await deps
            .deleteChannel(channelId)
            .catch((err) => logger.warn(`Could not delete the channel of ticket ${closed.id}: ${asError(err).message}`));
    }
    return { ok: true, ticket: closed, dmFailed };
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
