import { query } from "@/database/connection";
import type { BlockRow } from "../types";

const COLUMNS = "guild_id, user_id, reason, blocked_by, expires_at, notified";
/** Expired blocks stay in the table until replaced or removed, but nothing ever reads them. */
const ACTIVE = "(expires_at IS NULL OR expires_at > NOW())";

export async function getBlock(guildId: string, userId: string): Promise<BlockRow | null> {
    const { rows } = await query<BlockRow>(`SELECT ${COLUMNS} FROM tc_blocks WHERE guild_id = $1 AND user_id = $2 AND ${ACTIVE}`, [
        guildId,
        userId,
    ]);
    return rows[0] ?? null;
}

export async function listBlocks(guildId: string): Promise<BlockRow[]> {
    const { rows } = await query<BlockRow>(
        `SELECT ${COLUMNS} FROM tc_blocks WHERE guild_id = $1 AND ${ACTIVE} ORDER BY created_at DESC, user_id`,
        [guildId],
    );
    return rows;
}

/** Creates or replaces the member's block; a replaced one is announced to them again. */
export async function saveBlock(row: Omit<BlockRow, "notified">): Promise<void> {
    await query(
        `INSERT INTO tc_blocks (guild_id, user_id, reason, blocked_by, expires_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (guild_id, user_id) DO UPDATE
         SET reason = EXCLUDED.reason, blocked_by = EXCLUDED.blocked_by, expires_at = EXCLUDED.expires_at,
             notified = FALSE, created_at = NOW()`,
        [row.guild_id, row.user_id, row.reason, row.blocked_by, row.expires_at],
    );
}

export async function markNotified(guildId: string, userId: string): Promise<void> {
    await query(`UPDATE tc_blocks SET notified = TRUE WHERE guild_id = $1 AND user_id = $2`, [guildId, userId]);
}

/** Whether an active block was removed. */
export async function removeBlock(guildId: string, userId: string): Promise<boolean> {
    const { rowCount } = await query(`DELETE FROM tc_blocks WHERE guild_id = $1 AND user_id = $2 AND ${ACTIVE}`, [guildId, userId]);
    return (rowCount ?? 0) > 0;
}
