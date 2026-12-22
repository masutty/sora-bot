import { query } from "@/database/connection";
import type { GeneratorRow } from "../types";

export async function listGenerators(): Promise<GeneratorRow[]> {
    const { rows } = await query<GeneratorRow>(`SELECT channel_id, guild_id FROM tc_generators ORDER BY created_at, channel_id`);
    return rows;
}

export async function addGenerator(guildId: string, channelId: string): Promise<void> {
    await query(`INSERT INTO tc_generators (guild_id, channel_id) VALUES ($1, $2) ON CONFLICT (channel_id) DO NOTHING`, [
        guildId,
        channelId,
    ]);
}

export async function removeGenerator(channelId: string): Promise<void> {
    await query(`DELETE FROM tc_generators WHERE channel_id = $1`, [channelId]);
}
