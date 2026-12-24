import { config } from "@/config";
import type { GuildModuleRow } from "@/core/modules/module-state";
import { query } from "./connection";

export async function getAllGuildModules(): Promise<GuildModuleRow[]> {
    const result = await query<GuildModuleRow>(`SELECT guild_id, module, enabled FROM guild_modules`);
    return result.rows;
}

export async function saveGuildModule(guildId: string, module: string, enabled: boolean): Promise<void> {
    await query(
        `INSERT INTO guild_modules (guild_id, module, enabled)
         VALUES ($1, $2, $3)
         ON CONFLICT (guild_id, module) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW()`,
        [guildId, module, enabled],
    );
}

/** What each server was last sent as slash commands, as a hash. */
export async function getSlashHashes(): Promise<Map<string, string>> {
    const result = await query<{ id: string; slash_hash: string }>(`SELECT id, slash_hash FROM guilds WHERE slash_hash IS NOT NULL`);
    return new Map(result.rows.map((row) => [row.id, row.slash_hash]));
}

export async function saveSlashHash(guildId: string, hash: string): Promise<void> {
    await query(
        `INSERT INTO guilds (id, prefix, slash_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (id) DO UPDATE SET slash_hash = EXCLUDED.slash_hash`,
        [guildId, config.bot.defaultPrefix, hash],
    );
}

/** True for the one caller that gets to send the prefix notice in this server. */
export async function claimPrefixNotice(guildId: string): Promise<boolean> {
    const result = await query(`UPDATE guilds SET prefix_notice_at = NOW() WHERE id = $1 AND prefix_notice_at IS NULL RETURNING id`, [
        guildId,
    ]);
    return result.rows.length > 0;
}
