import { transcriptTargets } from "../services/log.service";
import type { GuildRow } from "../types";

/** What closing does on this server, for every place that asks before it. */
export function closeWarning(guild: Pick<GuildRow, "log_channel_id" | "log_events" | "dm_transcript">): string {
    const { log, dm } = transcriptTargets(guild);
    const deleted = "This channel is deleted for good.";
    if (log && dm) return `${deleted} The transcript goes to the log channel and to the author by DM.`;
    if (log) return `${deleted} The transcript goes to the log channel.`;
    if (dm) return `${deleted} The author gets the transcript by DM.`;
    return `${deleted} No transcript is saved.`;
}

/** The answer to whoever closed the ticket. */
export const closedText = (number: number, dmFailed: boolean) =>
    `Ticket #${number} closed.${dmFailed ? " I couldn't DM the author the transcript." : ""}`;
