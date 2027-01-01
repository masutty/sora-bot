import { query, transaction } from "@/database/connection";
import type { HeldLogRow } from "../types";

export interface NewHeldLog {
    title: string;
    body: string;
    footer: string | null;
    dedupKey: string | null;
}

/** Keeps a log entry, at most `limit` per server: the oldest go first. One with a known key replaces the older one. */
export async function holdLog(guildId: string, entry: NewHeldLog, limit: number): Promise<void> {
    await transaction(async (db) => {
        await db.query(
            `INSERT INTO bh_held_logs (guild_id, title, body, footer, dedup_key) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (guild_id, dedup_key) DO UPDATE
                 SET title = EXCLUDED.title, body = EXCLUDED.body, footer = EXCLUDED.footer, created_at = NOW()`,
            [guildId, entry.title, entry.body, entry.footer, entry.dedupKey],
        );
        await db.query(
            `DELETE FROM bh_held_logs WHERE id IN (
                 SELECT id FROM bh_held_logs WHERE guild_id = $1 ORDER BY created_at DESC, id DESC OFFSET $2)`,
            [guildId, limit],
        );
    });
}

/** Newest first. */
export async function getHeldLogs(guildId: string): Promise<HeldLogRow[]> {
    const result = await query<HeldLogRow>(`SELECT * FROM bh_held_logs WHERE guild_id = $1 ORDER BY created_at DESC, id DESC`, [guildId]);
    return result.rows;
}

/** Deletes only the given ones: another may have come since the list was read. */
export async function deleteHeldLogs(guildId: string, ids: number[]): Promise<void> {
    await query(`DELETE FROM bh_held_logs WHERE guild_id = $1 AND id = ANY($2)`, [guildId, ids]);
}
