import { AttachmentBuilder, ContainerBuilder, MessageFlags, SeparatorSpacingSize } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import { safe, tidy } from "@/utils/text";
import { settings } from "../settings";
import type { GuildRow, LogEvent, TicketEventRow, TicketRow } from "../types";
import { LOG_CHANNEL_BITS } from "./bot-perms";

const logger = new Logger("tickets");

/** A ticket open. `warnings` are setup problems found while opening (e.g. a role the bot cannot ping). */
export interface OpenLogEvent {
    kind: "open";
    ticket: TicketRow;
    warnings?: string[];
}

/** A file posted with a log message. */
export interface LogFile {
    name: string;
    data: Uint8Array;
}

export interface ClaimLogEvent {
    kind: "claim";
    ticket: TicketRow;
    actorId: string;
}

export interface UnclaimLogEvent {
    kind: "unclaim";
    ticket: TicketRow;
    actorId: string;
    /** The member who held the claim. */
    previousId: string;
}

export interface TakeoverLogEvent {
    kind: "takeover";
    ticket: TicketRow;
    actorId: string;
    fromId: string;
}

export interface MembersLogEvent {
    kind: "members";
    ticket: TicketRow;
    actorId: string;
    targetId: string;
    action: "add" | "remove";
}

export interface TransferLogEvent {
    kind: "transfer";
    ticket: TicketRow;
    actorId: string;
    fromTypeName: string;
    toTypeName: string;
    /** The claimer who lost the claim because they are not staff of the new type. */
    unclaimedId?: string;
}

export interface CloseLogEvent {
    kind: "close";
    /** The closed row. */
    ticket: TicketRow;
    /** Null when the channel was deleted by hand. */
    closedBy: string | null;
    reason: string | null;
    /** Everyone who held the claim, oldest first. */
    claimChain: string[];
    durationMs: number;
    /** Name of the transcript among `files`, shown as a File component. */
    transcript?: string;
    /** Transcript plus re-uploaded attachments. */
    files?: LogFile[];
    /** Names among `files` of the re-uploaded attachments: each is shown as a File component (V2 hides unreferenced ones). */
    attachments?: string[];
    /** The transcript alone, sent when the message with the attachments fails. */
    fallback?: LogFile;
    dmFailed?: boolean;
}

/** Every loggable event: one member per `LogEvent` kind plus its renderer in `RENDERERS`. */
export type TicketLogEvent =
    | OpenLogEvent
    | ClaimLogEvent
    | UnclaimLogEvent
    | TakeoverLogEvent
    | MembersLogEvent
    | TransferLogEvent
    | CloseLogEvent;

export interface LogPayload {
    components: ContainerBuilder[];
    files?: LogFile[];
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

/** `- **Label:** value`; extra lines of a multi-line value continue with `> `. */
function bullet(label: string, value: string): string {
    const [first = "", ...rest] = value.split("\n");
    return [`- **${label}:** ${first}`, ...rest.map((line) => `> ${line}`)].join("\n");
}

/** "2d 3h", "4m 10s", "12s": the two largest units. */
export function formatDuration(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const units: [string, number][] = [
        ["d", Math.floor(total / 86_400)],
        ["h", Math.floor((total % 86_400) / 3600)],
        ["m", Math.floor((total % 3600) / 60)],
        ["s", total % 60],
    ];
    const shown = units.filter(([, n]) => n > 0).slice(0, 2);
    return shown.length > 0 ? shown.map(([u, n]) => `${n}${u}`).join(" ") : "0s";
}

/** Who held the claim, oldest first, from the claim and takeover events; consecutive repeats are merged. */
export function claimChain(events: readonly Pick<TicketEventRow, "kind" | "actor_id">[]): string[] {
    const chain: string[] = [];
    for (const event of events) {
        if ((event.kind === "claim" || event.kind === "takeover") && event.actor_id && chain[chain.length - 1] !== event.actor_id) {
            chain.push(event.actor_id);
        }
    }
    return chain;
}

const RENDERERS: { [K in TicketLogEvent["kind"]]: (event: Extract<TicketLogEvent, { kind: K }>) => ContainerBuilder } = {
    open(event) {
        const { ticket } = event;
        const lines = [`- **Ticket:** ${ticketRef(ticket)}`, `- **Type:** ${ticket.type_name}`, `- **Opened by:** <@${ticket.author_id}>`];
        for (const warning of event.warnings ?? []) lines.push(`> ⚠️ ${warning}`);
        return container("open", "Ticket opened", lines);
    },
    claim(event) {
        return container("claim", "Ticket claimed", [
            bullet("Ticket", ticketRef(event.ticket)),
            bullet("Type", event.ticket.type_name),
            bullet("Claimed by", `<@${event.actorId}>`),
        ]);
    },
    unclaim(event) {
        const lines = [
            bullet("Ticket", ticketRef(event.ticket)),
            bullet("Type", event.ticket.type_name),
            bullet("Unclaimed by", `<@${event.actorId}>`),
        ];
        if (event.previousId !== event.actorId) lines.push(bullet("Held by", `<@${event.previousId}>`));
        return container("unclaim", "Ticket unclaimed", lines);
    },
    takeover(event) {
        return container("takeover", "Ticket taken over", [
            bullet("Ticket", ticketRef(event.ticket)),
            bullet("Type", event.ticket.type_name),
            bullet("Taken over by", `<@${event.actorId}>`),
            bullet("Previously", `<@${event.fromId}>`),
        ]);
    },
    members(event) {
        const added = event.action === "add";
        return container("members", added ? "Member added" : "Member removed", [
            bullet("Ticket", ticketRef(event.ticket)),
            bullet("Type", event.ticket.type_name),
            bullet(added ? "Added by" : "Removed by", `<@${event.actorId}>`),
            bullet("Member", `<@${event.targetId}>`),
        ]);
    },
    transfer(event) {
        const lines = [
            bullet("Ticket", ticketRef(event.ticket)),
            bullet("Transferred by", `<@${event.actorId}>`),
            bullet("From", event.fromTypeName),
            bullet("To", event.toTypeName),
        ];
        if (event.unclaimedId) lines.push(bullet("Unclaimed", `<@${event.unclaimedId}>`));
        return container("transfer", "Ticket transferred", lines);
    },
    close(event) {
        const { ticket } = event;
        const lines = [
            bullet("Ticket", ticketRef(ticket)),
            bullet("Type", ticket.type_name),
            bullet("Opened by", `<@${ticket.author_id}>`),
            bullet("Claimed by", event.claimChain.length > 0 ? event.claimChain.map((id) => `<@${id}>`).join(" → ") : "Not claimed"),
            bullet("Closed by", event.closedBy ? `<@${event.closedBy}>` : "Unknown"),
            bullet("Duration", formatDuration(event.durationMs)),
        ];
        if (event.reason) lines.push(bullet("Reason", safe(tidy(event.reason))));
        if (event.dmFailed) lines.push("-# I couldn't DM the author.");
        const box = container("close", "Ticket closed", lines);
        if (event.transcript) {
            box.addSeparatorComponents((s) => s.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
            box.addFileComponents((f) => f.setURL(`attachment://${event.transcript}`));
            for (const name of event.attachments ?? []) box.addFileComponents((f) => f.setURL(`attachment://${name}`));
        }
        return box;
    },
};

/** The log container of one event. Pure. */
export function buildLogContainer(event: TicketLogEvent): ContainerBuilder {
    return (RENDERERS[event.kind] as (e: TicketLogEvent) => ContainerBuilder)(event);
}

/** Where the transcript of a closed ticket goes. */
export const transcriptTargets = (guild: Pick<GuildRow, "log_channel_id" | "log_events" | "dm_transcript">) => ({
    log: guild.log_events.includes("close") && guild.log_channel_id !== null,
    dm: guild.dm_transcript,
});

/** Whether logs can be posted in the channel now. A channel that can't be read counts as no. Never throws. */
export const canLog = (deps: LogDeps, channelId: string): Promise<boolean> => deps.canPost(channelId).catch(() => false);

/** Posts the event to the log channel. False when it should have been posted and wasn't; an event or channel that is off is fine. Never throws. */
export async function logEvent(
    deps: LogDeps,
    guild: Pick<GuildRow, "guild_id" | "log_channel_id" | "log_events">,
    event: TicketLogEvent,
): Promise<boolean> {
    if (!guild.log_events.includes(event.kind)) return true;
    const channelId = guild.log_channel_id;
    if (!channelId) return true;
    try {
        if (!(await deps.canPost(channelId))) {
            deps.warn(`Cannot post ticket logs in channel ${channelId} of guild ${guild.guild_id}.`);
            return false;
        }
        await deps.send(channelId, { components: [buildLogContainer(event)], files: event.kind === "close" ? event.files : undefined });
        return true;
    } catch (err) {
        deps.warn(failure(guild.guild_id, event.kind, err));
        if (event.kind !== "close" || !event.fallback) return false;
        return retryTranscriptOnly(deps, guild.guild_id, channelId, event, event.fallback);
    }
}

const failure = (guildId: string, kind: string, err: unknown) =>
    `Failed to post a ${kind} ticket log in guild ${guildId}: ${err instanceof Error ? err.message : String(err)}`;

/** One more try for a close log whose attachments made the message fail: the transcript alone, as the only file. */
async function retryTranscriptOnly(
    deps: LogDeps,
    guildId: string,
    channelId: string,
    event: CloseLogEvent,
    fallback: LogFile,
): Promise<boolean> {
    const plain: CloseLogEvent = { ...event, transcript: fallback.name, files: [fallback], attachments: [], fallback: undefined };
    try {
        await deps.send(channelId, { components: [buildLogContainer(plain)], files: plain.files });
        return true;
    } catch (err) {
        deps.warn(failure(guildId, event.kind, err));
        return false;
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
            await channel.send({
                components: payload.components,
                files: payload.files?.map((f) => new AttachmentBuilder(Buffer.from(f.data), { name: f.name })),
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: NO_PINGS,
            });
        },
        warn: (message) => logger.warn(message),
    };
}
