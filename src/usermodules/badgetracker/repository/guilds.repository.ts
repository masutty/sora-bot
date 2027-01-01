import { query } from "@/database/connection";
import type { TrackerGuildRow } from "../types";

export async function getTrackerGuild(guildId: string): Promise<TrackerGuildRow> {
    const result = await query<TrackerGuildRow>(`SELECT guild_id, channel_id, posting FROM bt_guilds WHERE guild_id = $1`, [guildId]);
    return result.rows[0] ?? { guild_id: guildId, channel_id: null, posting: true };
}

export async function setPosting(guildId: string, posting: boolean): Promise<void> {
    await query(
        `INSERT INTO bt_guilds (guild_id, posting) VALUES ($1, $2)
         ON CONFLICT (guild_id) DO UPDATE SET posting = $2`,
        [guildId, posting],
    );
}

export async function setTrackerChannel(guildId: string, channelId: string | null): Promise<void> {
    await query(
        `INSERT INTO bt_guilds (guild_id, channel_id) VALUES ($1, $2)
         ON CONFLICT (guild_id) DO UPDATE SET channel_id = $2`,
        [guildId, channelId],
    );
}

/** Clears the Tracking Channel only while it still equals `channelId`, so a newly set channel survives a stale clear. */
export async function clearTrackerChannelIf(guildId: string, channelId: string): Promise<void> {
    await query(`UPDATE bt_guilds SET channel_id = NULL WHERE guild_id = $1 AND channel_id = $2`, [guildId, channelId]);
}
