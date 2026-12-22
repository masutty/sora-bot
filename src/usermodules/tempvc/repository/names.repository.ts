import { query } from "@/database/connection";
import type { NameRow } from "../types";

export async function getName(guildId: string, userId: string): Promise<string | null> {
    const { rows } = await query<{ name: string }>(`SELECT name FROM tc_names WHERE guild_id = $1 AND user_id = $2`, [guildId, userId]);
    return rows[0]?.name ?? null;
}

export async function setName(guildId: string, userId: string, name: string): Promise<void> {
    await query(
        `INSERT INTO tc_names (guild_id, user_id, name) VALUES ($1, $2, $3)
         ON CONFLICT (guild_id, user_id) DO UPDATE SET name = EXCLUDED.name, updated_at = NOW()`,
        [guildId, userId, name],
    );
}

export async function clearName(guildId: string, userId: string): Promise<void> {
    await query(`DELETE FROM tc_names WHERE guild_id = $1 AND user_id = $2`, [guildId, userId]);
}

export async function listNames(guildId: string): Promise<NameRow[]> {
    const { rows } = await query<NameRow>(`SELECT user_id, name FROM tc_names WHERE guild_id = $1 ORDER BY updated_at DESC, user_id`, [
        guildId,
    ]);
    return rows;
}
