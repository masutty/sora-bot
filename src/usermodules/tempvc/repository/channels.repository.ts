import { query } from "@/database/connection";
import type { ChannelRow } from "../types";

export async function listChannels(): Promise<ChannelRow[]> {
    const { rows } = await query<ChannelRow>(`SELECT * FROM tc_channels ORDER BY created_at`);
    return rows;
}

export async function insertChannel(row: Omit<ChannelRow, "created_at">): Promise<ChannelRow> {
    const { rows } = await query<ChannelRow>(
        `INSERT INTO tc_channels (channel_id, guild_id, owner_id, creator_id, number) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [row.channel_id, row.guild_id, row.owner_id, row.creator_id, row.number],
    );
    return rows[0] as ChannelRow;
}

export async function setOwner(channelId: string, ownerId: string): Promise<void> {
    await query(`UPDATE tc_channels SET owner_id = $2 WHERE channel_id = $1`, [channelId, ownerId]);
}

export async function deleteChannel(channelId: string): Promise<void> {
    await query(`DELETE FROM tc_channels WHERE channel_id = $1`, [channelId]);
}
