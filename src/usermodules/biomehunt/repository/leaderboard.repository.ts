import { query } from "@/database/connection";
import { COUNTED_FIND_SQL } from "./users.repository";

export type LeaderboardMetric = "hours" | "rares" | "session" | "biomes" | "merchants" | "seeds";
/** The rankings that can be narrowed to one biome or merchant. */
export type FilteredMetric = "biomes" | "merchants";

/** Days each period reaches back - `null` for all time. */
export const LEADERBOARD_PERIOD_DAYS = { week: 7, month: 30, all: null } as const;
export type LeaderboardPeriod = keyof typeof LEADERBOARD_PERIOD_DAYS;

export interface LeaderboardRow {
    discordUserId: string;
    /** Counted finds, macro seconds or Seeds earned. */
    value: number;
}

/** `$3` = the biomes to count, NULL for every one. */
const FINDS_SQL = `SELECT u.discord_user_id, COUNT(*) AS value
            FROM bh_activity_events e
            JOIN bh_users u ON u.id = e.user_id
            WHERE u.guild_id = $1 AND e.event_type = 'started' AND e.biome IS NOT NULL
              AND ($3::text[] IS NULL OR e.biome = ANY($3::text[])) AND ${COUNTED_FIND_SQL}
              AND ($2::int IS NULL OR e.received_at >= NOW() - $2::int * INTERVAL '1 day')
            GROUP BY u.discord_user_id`;

/** `$1` = guild, `$2` = days (NULL for all time). Every query returns `discord_user_id` and `value`, zero values skipped. */
const SQL: Record<LeaderboardMetric, string> = {
    hours: `SELECT u.discord_user_id,
                   SUM(CASE WHEN $2::int IS NULL THEN s.duration_seconds
                            ELSE GREATEST(0, EXTRACT(EPOCH FROM s.ended_at - GREATEST(s.started_at, NOW() - $2::int * INTERVAL '1 day'))) END) AS value
            FROM bh_activity_sessions s
            JOIN bh_users u ON u.id = s.user_id
            WHERE u.guild_id = $1 AND s.counted
            GROUP BY u.discord_user_id`,
    rares: FINDS_SQL,
    session: `SELECT u.discord_user_id, MAX(s.duration_seconds) AS value
            FROM bh_activity_sessions s
            JOIN bh_users u ON u.id = s.user_id
            WHERE u.guild_id = $1 AND s.counted
              AND ($2::int IS NULL OR s.ended_at >= NOW() - $2::int * INTERVAL '1 day')
            GROUP BY u.discord_user_id`,
    biomes: FINDS_SQL,
    // No counted predicate: merchant finds take no validity vote, and an uncounted pause records none.
    merchants: `SELECT u.discord_user_id, COUNT(*) AS value
            FROM bh_merchant_events m
            JOIN bh_users u ON u.id = m.user_id
            WHERE u.guild_id = $1 AND ($3::text IS NULL OR m.merchant = $3::text)
              AND ($2::int IS NULL OR m.received_at >= NOW() - $2::int * INTERVAL '1 day')
            GROUP BY u.discord_user_id`,
    seeds: `SELECT u.discord_user_id, SUM(r.seeds_awarded) AS value
            FROM bh_biome_rewards r
            JOIN bh_users u ON u.id = r.user_id
            WHERE u.guild_id = $1
              AND ($2::int IS NULL OR r.awarded_at >= NOW() - $2::int * INTERVAL '1 day')
            GROUP BY u.discord_user_id`,
};

/**
 * A server's members ranked by `metric` over `period` (rolling window), best first, ties by Discord id, zero values left out.
 * Finds go by the event's time; Hours clips sessions to the window; Longest session takes the whole length of
 * sessions that ended in it. `filter` is the one biome or merchant to count, and `rareBiomes` what Rares counts.
 */
export async function getLeaderboard(
    guildId: string,
    metric: LeaderboardMetric,
    period: LeaderboardPeriod,
    rareBiomes: string[],
    filter: string | null = null,
): Promise<LeaderboardRow[]> {
    const params: unknown[] = [guildId, LEADERBOARD_PERIOD_DAYS[period]];
    if (metric === "rares") params.push(rareBiomes);
    if (metric === "biomes") params.push(filter === null ? null : [filter]);
    if (metric === "merchants") params.push(filter);
    const result = await query<{ discord_user_id: string; value: string | null }>(
        `SELECT discord_user_id, value FROM (${SQL[metric]}) ranked
         WHERE COALESCE(value, 0) > 0
         ORDER BY value DESC, discord_user_id ASC`,
        params,
    );
    return result.rows.map((r) => ({ discordUserId: r.discord_user_id, value: Math.floor(Number(r.value)) })).filter((r) => r.value > 0);
}

const FILTER_SQL: Record<FilteredMetric, string> = {
    biomes: `SELECT DISTINCT e.biome AS key
            FROM bh_activity_events e
            JOIN bh_users u ON u.id = e.user_id
            WHERE u.guild_id = $1 AND e.event_type = 'started' AND e.biome IS NOT NULL AND ${COUNTED_FIND_SQL}`,
    merchants: `SELECT DISTINCT m.merchant AS key
            FROM bh_merchant_events m
            JOIN bh_users u ON u.id = m.user_id
            WHERE u.guild_id = $1`,
};

/** The biomes or merchants this server has ever found, in no particular order. */
export async function getLeaderboardFilterKeys(guildId: string, metric: FilteredMetric): Promise<string[]> {
    const result = await query<{ key: string }>(FILTER_SQL[metric], [guildId]);
    return result.rows.map((r) => r.key);
}
