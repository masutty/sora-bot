import { query } from "@/database/connection";
import type { WeeklyMinimum } from "../types";
import { getOrCreateGuildConfig } from "./guilds.repository";

export async function getWeeklyMinimum(guildId: string): Promise<WeeklyMinimum | null> {
    const result = await query<WeeklyMinimum>(`SELECT * FROM bh_weekly_minimums WHERE guild_id = $1`, [guildId]);
    return result.rows[0] ?? null;
}

/**
 * Saves the settings and returns the stored row. The next close and the reminder mark belong to the
 * worker: an existing row keeps its own unless `reschedule`, so a menu left open over a close can't
 * bring the old week back and post its report twice.
 */
export async function saveWeeklyMinimum(m: WeeklyMinimum, reschedule: boolean): Promise<WeeklyMinimum> {
    await getOrCreateGuildConfig(m.guild_id);
    const result = await query<WeeklyMinimum>(
        `INSERT INTO bh_weekly_minimums AS w
             (guild_id, target_seconds, close_day_utc, close_hour_utc, exempt_role_ids, exempt_user_ids, remind, next_close_at, reminded)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (guild_id) DO UPDATE
         SET target_seconds = $2, close_day_utc = $3, close_hour_utc = $4, exempt_role_ids = $5, exempt_user_ids = $6,
             remind = $7,
             next_close_at = CASE WHEN $10 THEN $8 ELSE w.next_close_at END,
             reminded = CASE WHEN $10 THEN $9 ELSE w.reminded END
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
            reschedule,
        ],
    );
    return result.rows[0];
}

export async function deleteWeeklyMinimum(guildId: string): Promise<void> {
    await query(`DELETE FROM bh_weekly_minimums WHERE guild_id = $1`, [guildId]);
}

/** The minimums whose week closed, or whose reminder is due before `remindBefore`. */
export async function getDueWeeklyMinimums(now: Date, remindBefore: Date): Promise<WeeklyMinimum[]> {
    const result = await query<WeeklyMinimum>(
        `SELECT * FROM bh_weekly_minimums WHERE next_close_at <= $1 OR (remind AND NOT reminded AND next_close_at <= $2)`,
        [now, remindBefore],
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

/** Macro time in `[start, end)` of every member with a macro channel. The FILTER keeps members without sessions at 0 (see `getGuildActiveSecondsBetween`). */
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
         WHERE u.guild_id = $1 AND u.created_at < $3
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
