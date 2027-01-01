import { query } from "@/database/connection";
import { TTLCache } from "@/utils/cache";
import { settings } from "../settings";
import type { ActivityStatus, GuildCategoryRow, GuildConfigRow, GuildRolesConfig } from "../types";

const configCache = new TTLCache<string, GuildConfigRow>(60 * 1000);
const rolesCache = new TTLCache<string, GuildRolesConfig>(60 * 1000);

function invalidate(guildId: string): void {
    configCache.delete(guildId);
    rolesCache.delete(guildId);
}

export async function getOrCreateGuildConfig(guildId: string): Promise<GuildConfigRow> {
    const cached = configCache.get(guildId);
    if (cached) return cached;

    const result = await query<GuildConfigRow>(
        `INSERT INTO bh_guilds (guild_id)
         VALUES ($1)
         ON CONFLICT (guild_id) DO UPDATE SET updated_at = bh_guilds.updated_at
         RETURNING *`,
        [guildId],
    );
    const row = result.rows[0];
    const { minGapS, minIdleS, minInactiveS } = settings.activity;
    const config = {
        ...row,
        session_gap_threshold_s: Math.max(row.session_gap_threshold_s, minGapS),
        idle_threshold_s: Math.max(row.idle_threshold_s, minIdleS),
        inactive_threshold_s: Math.max(row.inactive_threshold_s, minInactiveS),
    };
    configCache.set(guildId, config);
    return config;
}

export function invalidateGuildConfigCache(guildId: string): void {
    invalidate(guildId);
}

export async function updateThresholds(guildId: string, sessionGapS: number, idleS: number, inactiveS: number): Promise<void> {
    await query(
        `UPDATE bh_guilds
         SET session_gap_threshold_s = $2, idle_threshold_s = $3, inactive_threshold_s = $4, updated_at = NOW()
         WHERE guild_id = $1`,
        [guildId, sessionGapS, idleS, inactiveS],
    );
    invalidate(guildId);
}

export async function updateQuotaEvalHour(guildId: string, hourUtc: number): Promise<void> {
    await query(`UPDATE bh_guilds SET quota_eval_hour_utc = $2, updated_at = NOW() WHERE guild_id = $1`, [guildId, hourUtc]);
    invalidate(guildId);
}

/** Marks a guild's F-mode quota rewards as evaluated for today (UTC), so the daily sweep doesn't re-run today. */
export async function markQuotaEvaluated(guildId: string): Promise<void> {
    await query(`UPDATE bh_guilds SET quota_last_evaluated_date = (NOW() AT TIME ZONE 'UTC')::date WHERE guild_id = $1`, [guildId]);
    invalidate(guildId);
}

/**
 * Guilds with at least one F-mode quota role that are due for their daily
 * evaluation right now: past today's configured UTC eval hour, and not
 * already evaluated today. Computed entirely in SQL to avoid JS-side
 * timezone handling of the stored DATE column.
 */
export async function getGuildsDueForFixedRewardEval(): Promise<GuildConfigRow[]> {
    const result = await query<GuildConfigRow>(
        `SELECT g.* FROM bh_guilds g
         WHERE EXISTS (SELECT 1 FROM bh_quota_roles qr WHERE qr.guild_id = g.guild_id AND qr.mode = 'F')
           AND (g.quota_last_evaluated_date IS NULL OR g.quota_last_evaluated_date < (NOW() AT TIME ZONE 'UTC')::date)
           AND EXTRACT(HOUR FROM (NOW() AT TIME ZONE 'UTC')) >= g.quota_eval_hour_utc`,
    );
    return result.rows;
}

/** Sets how many hours after going inactive a user's macro channel is deleted. Whether that actually happens is gated by the AUTO_DELETE_ENABLED flag, not this value. */
export async function setAutoDeleteHours(guildId: string, seconds: number): Promise<void> {
    await query(`UPDATE bh_guilds SET delete_inactive_after_s = $2, updated_at = NOW() WHERE guild_id = $1`, [guildId, seconds]);
    invalidate(guildId);
}

export async function updateAutoCreateCategories(guildId: string, enabled: boolean): Promise<void> {
    await query(`UPDATE bh_guilds SET auto_create_categories = $2, updated_at = NOW() WHERE guild_id = $1`, [guildId, enabled]);
    invalidate(guildId);
}

export async function updateCounterChannel(guildId: string, channelId: string): Promise<void> {
    await query(`UPDATE bh_guilds SET counter_channel_id = $2, counter_message_id = NULL, updated_at = NOW() WHERE guild_id = $1`, [
        guildId,
        channelId,
    ]);
    invalidate(guildId);
}

export async function clearCounterChannel(guildId: string): Promise<void> {
    await query(`UPDATE bh_guilds SET counter_channel_id = NULL, counter_message_id = NULL, updated_at = NOW() WHERE guild_id = $1`, [
        guildId,
    ]);
    invalidate(guildId);
}

/** Sets the channel where the bot posts problems and fake finds. */
export async function setLogChannel(guildId: string, channelId: string): Promise<void> {
    await query(`UPDATE bh_guilds SET log_channel_id = $2, updated_at = NOW() WHERE guild_id = $1`, [guildId, channelId]);
    invalidate(guildId);
}

export async function clearLogChannel(guildId: string): Promise<void> {
    await query(`UPDATE bh_guilds SET log_channel_id = NULL, updated_at = NOW() WHERE guild_id = $1`, [guildId]);
    invalidate(guildId);
}

export async function setCounterMessageId(guildId: string, messageId: string): Promise<void> {
    await query(`UPDATE bh_guilds SET counter_message_id = $2 WHERE guild_id = $1`, [guildId, messageId]);
    invalidate(guildId);
}

export async function getGuildsWithCounterEnabled(): Promise<GuildConfigRow[]> {
    const result = await query<GuildConfigRow>(`SELECT * FROM bh_guilds WHERE counter_channel_id IS NOT NULL`);
    return result.rows;
}

export async function insertCategory(guildId: string, categoryId: string): Promise<void> {
    await query(
        `INSERT INTO bh_guild_categories (guild_id, discord_category_id, is_enabled)
         VALUES ($1, $2, TRUE)
         ON CONFLICT (guild_id, discord_category_id) DO UPDATE SET is_enabled = TRUE`,
        [guildId, categoryId],
    );
}

export async function deleteCategory(guildId: string, categoryId: string): Promise<boolean> {
    const result = await query(`DELETE FROM bh_guild_categories WHERE guild_id = $1 AND discord_category_id = $2`, [guildId, categoryId]);
    return (result.rowCount ?? 0) > 0;
}

export async function getEnabledCategories(guildId: string): Promise<GuildCategoryRow[]> {
    const result = await query<GuildCategoryRow>(`SELECT * FROM bh_guild_categories WHERE guild_id = $1 AND is_enabled = TRUE`, [guildId]);
    return result.rows;
}

/** Forgets a channel deleted in Discord, wherever the settings use it. */
export async function forgetChannel(guildId: string, channelId: string): Promise<void> {
    await query(`DELETE FROM bh_guild_categories WHERE guild_id = $1 AND discord_category_id = $2`, [guildId, channelId]);
    await query(
        `UPDATE bh_guilds
         SET log_channel_id = NULLIF(log_channel_id, $2),
             counter_message_id = CASE WHEN counter_channel_id = $2 THEN NULL ELSE counter_message_id END,
             counter_channel_id = NULLIF(counter_channel_id, $2),
             updated_at = NOW()
         WHERE guild_id = $1 AND $2 IN (log_channel_id, counter_channel_id)`,
        [guildId, channelId],
    );
    invalidate(guildId);
}

/** Every channel the settings of any server use, for finding those deleted while the bot was off. */
export async function getSettingsChannels(): Promise<Array<{ guild_id: string; channel_id: string }>> {
    const result = await query<{ guild_id: string; channel_id: string }>(
        `SELECT guild_id, discord_category_id AS channel_id FROM bh_guild_categories
         UNION SELECT guild_id, log_channel_id FROM bh_guilds WHERE log_channel_id IS NOT NULL
         UNION SELECT guild_id, counter_channel_id FROM bh_guilds WHERE counter_channel_id IS NOT NULL`,
    );
    return result.rows;
}

/** Forgets an activity role deleted in Discord. */
export async function forgetActivityRole(guildId: string, roleId: string): Promise<void> {
    await query(
        `UPDATE bh_guild_roles
         SET active_role_id = NULLIF(active_role_id, $2), idle_role_id = NULLIF(idle_role_id, $2),
             inactive_role_id = NULLIF(inactive_role_id, $2)
         WHERE guild_id = $1 AND $2 IN (active_role_id, idle_role_id, inactive_role_id)`,
        [guildId, roleId],
    );
    invalidate(guildId);
}

/** `done` false makes the next start try again. */
export async function markStaffAccess(guildId: string, done: boolean): Promise<void> {
    await query(`UPDATE bh_guilds SET staff_access_synced_at = CASE WHEN $2::boolean THEN NOW() END WHERE guild_id = $1`, [guildId, done]);
}

/** Servers whose staff roles may still miss access to the channels the bot made: picked before it gave any, or it failed. */
export async function getGuildsWithoutStaffAccess(): Promise<string[]> {
    const result = await query<{ guild_id: string }>(
        `SELECT guild_id FROM bh_guilds g
         WHERE staff_access_synced_at IS NULL AND EXISTS (SELECT 1 FROM bh_guild_staff_roles s WHERE s.guild_id = g.guild_id)`,
    );
    return result.rows.map((r) => r.guild_id);
}

export async function getGuildRoles(guildId: string): Promise<GuildRolesConfig> {
    const cached = rolesCache.get(guildId);
    if (cached) return cached;

    const result = await query<{ active_role_id: string | null; idle_role_id: string | null; inactive_role_id: string | null }>(
        `INSERT INTO bh_guild_roles (guild_id)
         VALUES ($1)
         ON CONFLICT (guild_id) DO UPDATE SET guild_id = bh_guild_roles.guild_id
         RETURNING active_role_id, idle_role_id, inactive_role_id`,
        [guildId],
    );
    const row = result.rows[0];
    const roles: GuildRolesConfig = { active: row.active_role_id, idle: row.idle_role_id, inactive: row.inactive_role_id };
    rolesCache.set(guildId, roles);
    return roles;
}

async function clearGuildRoles(guildId: string): Promise<void> {
    await query(`UPDATE bh_guild_roles SET active_role_id = NULL, idle_role_id = NULL, inactive_role_id = NULL WHERE guild_id = $1`, [
        guildId,
    ]);
    invalidate(guildId);
}

const STATUS_ROLE_COLUMN: Record<ActivityStatus, string> = {
    active: "active_role_id",
    idle: "idle_role_id",
    inactive: "inactive_role_id",
};

/** Sets (or unsets, with `null`) a single status role at a time - `column` is always one of the 3 hardcoded literals above, never user input. */
export async function setGuildRoleForStatus(guildId: string, status: ActivityStatus, roleId: string | null): Promise<void> {
    await getGuildRoles(guildId); // ensure the row exists
    const column = STATUS_ROLE_COLUMN[status];
    await query(`UPDATE bh_guild_roles SET ${column} = $2 WHERE guild_id = $1`, [guildId, roleId]);
    invalidate(guildId);
}

/** Sets a status's role only while it is still `expected` (null: none). False when another admin changed it meanwhile. */
export async function fillGuildRoleForStatus(
    guildId: string,
    status: ActivityStatus,
    expected: string | null,
    roleId: string,
): Promise<boolean> {
    const column = STATUS_ROLE_COLUMN[status];
    const result = await query(`UPDATE bh_guild_roles SET ${column} = $3 WHERE guild_id = $1 AND ${column} IS NOT DISTINCT FROM $2`, [
        guildId,
        expected,
        roleId,
    ]);
    invalidate(guildId);
    return (result.rowCount ?? 0) > 0;
}

export async function isGuildReady(guildId: string): Promise<{ ready: boolean; hasCategory: boolean }> {
    await getOrCreateGuildConfig(guildId);
    const categories = await getEnabledCategories(guildId);
    const hasCategory = categories.length > 0;
    // Status roles are optional: the status worker skips a status with no role.
    return { ready: hasCategory, hasCategory };
}

export interface StaleGuildSummary {
    guild_id: string;
    user_count: number;
    macro_channel_count: number;
}

/** Every guild_id this module has data for, regardless of whether the bot is still in that guild. */
export async function getAllGuildIds(): Promise<string[]> {
    const result = await query<{ guild_id: string }>(`SELECT guild_id FROM bh_guilds`);
    return result.rows.map((r) => r.guild_id);
}

/** User/macro-channel counts for a set of guilds - context for deciding whether a cleanup is safe. */
export async function getGuildDataSummary(guildIds: string[]): Promise<StaleGuildSummary[]> {
    if (guildIds.length === 0) return [];
    const result = await query<{ guild_id: string; user_count: string; macro_channel_count: string }>(
        `SELECT
            g.guild_id,
            COUNT(DISTINCT u.id) AS user_count,
            COUNT(DISTINCT mc.user_id) AS macro_channel_count
         FROM bh_guilds g
         LEFT JOIN bh_users u ON u.guild_id = g.guild_id
         LEFT JOIN bh_user_macro_channels mc ON mc.user_id = u.id
         WHERE g.guild_id = ANY($1)
         GROUP BY g.guild_id`,
        [guildIds],
    );
    // COUNT(...) comes back as a string from pg (bigint) - cast to number for a summary this small.
    return result.rows.map((r) => ({
        guild_id: r.guild_id,
        user_count: Number(r.user_count),
        macro_channel_count: Number(r.macro_channel_count),
    }));
}

/** Deletes entire guilds' hunting data (users, macro channels, quotas, badges, etc - all cascade off bh_guilds). Returns how many guild rows were removed. */
export async function deleteGuildData(guildIds: string[]): Promise<number> {
    if (guildIds.length === 0) return 0;
    const result = await query(`DELETE FROM bh_guilds WHERE guild_id = ANY($1)`, [guildIds]);
    return result.rowCount ?? 0;
}

export async function resetGuildConfig(guildId: string): Promise<void> {
    await query(`DELETE FROM bh_guild_categories WHERE guild_id = $1`, [guildId]);
    await clearGuildRoles(guildId);
    await query(
        `UPDATE bh_guilds
         SET session_gap_threshold_s = 1200, idle_threshold_s = 1800, inactive_threshold_s = 86400,
             auto_create_categories = FALSE, delete_inactive_after_s = 86400,
             counter_channel_id = NULL, counter_message_id = NULL, log_channel_id = NULL, updated_at = NOW()
         WHERE guild_id = $1`,
        [guildId],
    );
    invalidate(guildId);
}
