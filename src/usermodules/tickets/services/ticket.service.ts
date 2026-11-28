import { ChannelType, DiscordAPIError, MessageFlags, RESTJSONErrorCodes } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { Logger } from "@/utils/logging";
import { insertEvent } from "../repository/events.repository";
import { allocateNumber, getGuild, isGuildConfigured } from "../repository/guilds.repository";
import { insertTicket, listOpenByAuthor, updateTicket } from "../repository/tickets.repository";
import { getType } from "../repository/types.repository";
import type { GuildRow, TicketAnswer, TicketRow, TypeRow } from "../types";
import { buildTicketMessage, type TicketMessagePayload } from "../views/ticket.render";
import { mergeAuthorPerms } from "./author-perms";
import { formatMissing, missingPerms } from "./bot-perms";
import { defaultLogDeps, type LogDeps, logEvent, type TicketLogEvent } from "./log.service";
import { type OverwriteSpec, ticketOverwrites, toDiscordOverwrites } from "./overwrites";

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
    insertEvent(event: { ticketId: number; kind: "open"; actorId: string }): Promise<unknown>;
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

export function defaultTicketDeps(client: BotClient, logDeps: LogDeps = defaultLogDeps(client)): TicketDeps {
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
    };
}
