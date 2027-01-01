import { query, transaction } from "@/database/connection";
import type { WeeklyMinimum } from "../types";
import { getOrCreateGuildConfig } from "./guilds.repository";

export async function getWeeklyMinimum(guildId: string): Promise<WeeklyMinimum | null> {
    const result = await query<WeeklyMinimum>(`SELECT * FROM bh_weekly_minimums WHERE guild_id = $1`, [guildId]);
    return result.rows[0] ?? null;
}

/** Creates a server's minimum. Null when there is one already: another admin set it up meanwhile. */
export async function createWeeklyMinimum(m: WeeklyMinimum): Promise<WeeklyMinimum | null> {
    await getOrCreateGuildConfig(m.guild_id);
    const result = await query<WeeklyMinimum>(
        `INSERT INTO bh_weekly_minimums
             (guild_id, target_seconds, close_day_utc, close_hour_utc, exempt_role_ids, exempt_user_ids, remind, next_close_at, reminded)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (guild_id) DO NOTHING
         RETURNING *`,
        [
            m.guild_id,
            m.target_seconds,
            m.close_day_utc,
            m.close_hour_utc,
            m.exempt_role_ids,
            m.exempt_user_ids,
            m.remind,
            m.next_close_at,
            m.reminded,
        ],
    );
    return result.rows[0] ?? null;
}

export type WeeklyMinimumPatch = Partial<
    Pick<WeeklyMinimum, "target_seconds" | "close_day_utc" | "close_hour_utc" | "exempt_role_ids" | "exempt_user_ids" | "remind">
>;

/**
 * Changes only what is in `patch` and returns the stored row, or null when the minimum was removed. The next close
 * and the reminder mark belong to the worker: they change only when the closing time does, or when the reminder is
 * turned on, and then `plan` works them out from the row as it is now, not as an open menu remembers it.
 */
export async function patchWeeklyMinimum(
    guildId: string,
    patch: WeeklyMinimumPatch,
    plan: (m: WeeklyMinimum) => WeeklyMinimum,
    run: typeof transaction = transaction,
): Promise<WeeklyMinimum | null> {
    return run(async (db) => {
        const stored = (await db.query<WeeklyMinimum>(`SELECT * FROM bh_weekly_minimums WHERE guild_id = $1 FOR UPDATE`, [guildId]))
            .rows[0];
        if (!stored) return null;
        const next = { ...stored, ...patch };
        const replan =
            next.close_day_utc !== stored.close_day_utc || next.close_hour_utc !== stored.close_hour_utc || (next.remind && !stored.remind);
        const m = replan ? plan(next) : next;
        const result = await db.query<WeeklyMinimum>(
            `UPDATE bh_weekly_minimums
             SET target_seconds = $2, close_day_utc = $3, close_hour_utc = $4, exempt_role_ids = $5, exempt_user_ids = $6,
                 remind = $7, next_close_at = $8, reminded = $9
             WHERE guild_id = $1 RETURNING *`,
            [
                guildId,
                m.target_seconds,
                m.close_day_utc,
                m.close_hour_utc,
                m.exempt_role_ids,
                m.exempt_user_ids,
                m.remind,
                m.next_close_at,
                m.reminded,
            ],
        );
        return result.rows[0];
    });
}

export async function deleteWeeklyMinimum(guildId: string): Promise<void> {
    await query(`DELETE FROM bh_weekly_minimums WHERE guild_id = $1`, [guildId]);
}

/** The minimums whose week closed, or whose reminder is due before `remindBefore`, without the servers in `skip`. */
export async function getDueWeeklyMinimums(now: Date, remindBefore: Date, skip: string[], limit: number): Promise<WeeklyMinimum[]> {
    const result = await query<WeeklyMinimum>(
        `SELECT * FROM bh_weekly_minimums
         WHERE (next_close_at <= $1 OR (remind AND NOT reminded AND next_close_at <= $2)) AND guild_id <> ALL($3::varchar[])
         ORDER BY next_close_at, guild_id LIMIT $4`,
        [now, remindBefore, skip, limit],
    );
    return result.rows;
}

/** Moves on to the next week. False when another run already did, so a report is posted once. */
export async function claimWeekClose(guildId: string, now: Date, nextClose: Date): Promise<boolean> {
    const result = await query(
        `UPDATE bh_weekly_minimums SET next_close_at = $3, reminded = FALSE WHERE guild_id = $1 AND next_close_at <= $2`,
        [guildId, now, nextClose],
    );
    return (result.rowCount ?? 0) > 0;
}

/** False when this week's reminder already went out. */
export async function claimWeekReminder(guildId: string): Promise<boolean> {
    const result = await query(`UPDATE bh_weekly_minimums SET reminded = TRUE WHERE guild_id = $1 AND remind AND NOT reminded`, [guildId]);
    return (result.rowCount ?? 0) > 0;
}

export interface WeekActivityRow {
    discordUserId: string;
    channelId: string;
    joinedAt: Date;
    /** Paused at the end of the range, or now while it still runs. */
    paused: boolean;
    activeSeconds: number;
}

/** Macro time in `[start, end)` of every member with a macro channel who is still in the server. The FILTER keeps members without sessions at 0 (see `getGuildActiveSecondsBetween`). */
export async function getWeekActivity(guildId: string, start: Date, end: Date, now: Date): Promise<WeekActivityRow[]> {
    const result = await query<{ discord_user_id: string; channel_id: string; created_at: Date; paused: boolean; total: string | null }>(
        `SELECT u.discord_user_id, c.channel_id, u.created_at,
                EXISTS (SELECT 1 FROM bh_pauses p
                        WHERE p.user_id = u.id AND p.started_at <= $4 AND (p.ended_at IS NULL OR p.ended_at > $4)) AS paused,
                SUM(GREATEST(0, EXTRACT(EPOCH FROM (LEAST(s.ended_at, $3) - GREATEST(s.started_at, $2)))))
                    FILTER (WHERE s.id IS NOT NULL) AS total
         FROM bh_users u
         JOIN bh_user_macro_channels c ON c.user_id = u.id
         LEFT JOIN bh_activity_sessions s ON s.user_id = u.id AND s.counted AND s.ended_at >= $2 AND s.started_at <= $3
         WHERE u.guild_id = $1 AND u.left_at IS NULL AND u.created_at < $3
         GROUP BY u.id, c.channel_id`,
        [guildId, start, end, now < end ? now : end],
    );
    return result.rows.map((r) => ({
        discordUserId: r.discord_user_id,
        channelId: r.channel_id,
        joinedAt: r.created_at,
        paused: r.paused,
        activeSeconds: Number(r.total ?? 0),
    }));
}
