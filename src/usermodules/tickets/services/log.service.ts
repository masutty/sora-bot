import { ContainerBuilder, MessageFlags } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import { settings } from "../settings";
import type { GuildRow, LogEvent, TicketRow } from "../types";
import { LOG_CHANNEL_BITS } from "./bot-perms";

const logger = new Logger("tickets");

/** A ticket open. `warnings` are setup problems found while opening (e.g. a role the bot cannot ping). */
export interface OpenLogEvent {
    kind: "open";
    ticket: TicketRow;
    warnings?: string[];
}

/** Every loggable event; task 5 adds one member per `LogEvent` kind plus its renderer in `RENDERERS`. */
export type TicketLogEvent = OpenLogEvent;

export interface LogPayload {
    components: ContainerBuilder[];
}

export interface LogDeps {
    /** True when the bot can view the channel and post embeds and files in it. */
    canPost(channelId: string): Promise<boolean>;
    send(channelId: string, payload: LogPayload): Promise<void>;
    warn(message: string): void;
}

const COLORS: Record<LogEvent, number> = {
    open: 0x57f287,
    claim: settings.accentColor,
    unclaim: 0x99aab5,
    takeover: 0xfee75c,
    members: settings.accentColor,
    transfer: 0xeb459e,
    close: 0xed4245,
};

/** `#N` plus the channel mention while the ticket is open. */
export function ticketRef(ticket: TicketRow): string {
    return ticket.channel_id && ticket.status === "open" ? `#${ticket.number} <#${ticket.channel_id}>` : `#${ticket.number}`;
}

function container(kind: LogEvent, title: string, lines: string[]): ContainerBuilder {
    return new ContainerBuilder()
        .setAccentColor(COLORS[kind])
        .addTextDisplayComponents((td) => td.setContent(`### ${title}\n${lines.join("\n")}`));
}

const RENDERERS: { [K in TicketLogEvent["kind"]]: (event: Extract<TicketLogEvent, { kind: K }>) => ContainerBuilder } = {
    open(event) {
        const { ticket } = event;
        const lines = [`- **Ticket:** ${ticketRef(ticket)}`, `- **Type:** ${ticket.type_name}`, `- **Opened by:** <@${ticket.author_id}>`];
        for (const warning of event.warnings ?? []) lines.push(`> ⚠️ ${warning}`);
        return container("open", "Ticket opened", lines);
    },
};

/** The log container of one event. Pure. */
export function buildLogContainer(event: TicketLogEvent): ContainerBuilder {
    return (RENDERERS[event.kind] as (e: TicketLogEvent) => ContainerBuilder)(event);
}

/** Posts the event to the log channel; skips silently when the event is disabled or the channel is unset or unpostable. Never throws. */
export async function logEvent(
    deps: LogDeps,
    guild: Pick<GuildRow, "guild_id" | "log_channel_id" | "log_events">,
    event: TicketLogEvent,
): Promise<void> {
    if (!guild.log_events.includes(event.kind)) return;
    const channelId = guild.log_channel_id;
    if (!channelId) return;
    try {
        if (!(await deps.canPost(channelId))) {
            deps.warn(`Cannot post ticket logs in channel ${channelId} of guild ${guild.guild_id}.`);
            return;
        }
        await deps.send(channelId, { components: [buildLogContainer(event)] });
    } catch (err) {
        deps.warn(
            `Failed to post a ${event.kind} ticket log in guild ${guild.guild_id}: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
}

export function defaultLogDeps(client: BotClient): LogDeps {
    async function textChannel(channelId: string) {
        const channel = await client.channels.fetch(channelId);
        if (!channel?.isTextBased() || !("send" in channel)) throw new Error(`Channel ${channelId} is not a sendable text channel`);
        return channel;
    }
    return {
        async canPost(channelId) {
            const channel = await textChannel(channelId);
            if (!("guild" in channel)) return false;
            const me = channel.guild.members.me ?? (await channel.guild.members.fetchMe());
            return channel.permissionsFor(me)?.has(LOG_CHANNEL_BITS) ?? false;
        },
        async send(channelId, payload) {
            const channel = await textChannel(channelId);
            await channel.send({ components: payload.components, flags: MessageFlags.IsComponentsV2, allowedMentions: NO_PINGS });
        },
        warn: (message) => logger.warn(message),
    };
}
