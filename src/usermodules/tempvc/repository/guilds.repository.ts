import { query } from "@/database/connection";
import { defaultConfig } from "../settings";
import type { GuildConfig } from "../types";

export type ConfigPatch = Partial<Omit<GuildConfig, "guild_id">>;

const COLUMNS = [
    "member_limit",
    "server_limit",
    "empty_delay_s",
    "name_mode",
    "name_template",
    "alert_channel_id",
    "flags",
    "owner_perms",
] as const;

const SELECTED = `guild_id, ${COLUMNS.join(", ")}`;

export async function getConfig(guildId: string): Promise<GuildConfig> {
    const { rows } = await query<GuildConfig>(`SELECT ${SELECTED} FROM tc_guilds WHERE guild_id = $1`, [guildId]);
    return rows[0] ?? defaultConfig(guildId);
}

/** Updates only the columns present in `patch`; `null` is a value (no limit), `undefined` is skipped. */
export async function updateConfig(guildId: string, patch: ConfigPatch): Promise<GuildConfig> {
    const sets: string[] = [];
    const params: unknown[] = [guildId];
    for (const column of COLUMNS) {
        const value = patch[column];
        if (value === undefined) continue;
        params.push(column === "flags" ? JSON.stringify(value) : value);
        sets.push(`${column} = $${params.length}`);
    }
    if (sets.length === 0) return getConfig(guildId);
    await query(`INSERT INTO tc_guilds (guild_id) VALUES ($1) ON CONFLICT (guild_id) DO NOTHING`, [guildId]);
    const { rows } = await query<GuildConfig>(`UPDATE tc_guilds SET ${sets.join(", ")} WHERE guild_id = $1 RETURNING ${SELECTED}`, params);
    return rows[0] ?? defaultConfig(guildId);
}
