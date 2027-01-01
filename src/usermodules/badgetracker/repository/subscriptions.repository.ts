import type { PoolClient } from "pg";
import { query, transaction } from "@/database/connection";
import type { FanoutRow, GuildBadgeRow, RobloxBadge } from "../types";

/** One change to the badge lists at a time, so two at once can't pass a limit together or drop a badge being added. */
const locked = <T>(fn: (db: PoolClient) => Promise<T>) =>
    transaction(async (db) => {
        await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('bt_subscriptions', 0))`);
        return fn(db);
    });

const DELETE_ORPHANS = `DELETE FROM bt_badges b WHERE NOT EXISTS (SELECT 1 FROM bt_subscriptions s WHERE s.badge_id = b.badge_id)`;

type Db = { query: PoolClient["query"] };

async function botIsFull(db: Db, badgeId: string, guildIds: string[], max: number): Promise<boolean> {
    const { rows } = await db.query<{ n: number; known: boolean }>(
        `SELECT COUNT(DISTINCT badge_id)::int AS n, COALESCE(BOOL_OR(badge_id = $1), FALSE) AS known
         FROM bt_subscriptions WHERE guild_id = ANY($2)`,
        [badgeId, guildIds],
    );
    return !rows[0]?.known && (rows[0]?.n ?? 0) >= max;
}

/**
 * Whether a badge no server tracks yet is one too many. `guildIds` are the servers the bot is in:
 * a server that removed the bot keeps its badges, but they don't use up the limit.
 */
export const isBotFull = (badgeId: string, guildIds: string[], max: number) =>
    botIsFull({ query: query as Db["query"] }, badgeId, guildIds, max);

export interface NewSubscription {
    guildId: string;
    badge: RobloxBadge;
    iconUrl: string | null;
    roleId: string | null;
    now: Date;
    maxPerGuild: number;
    maxBadges: number;
    guildIds: string[];
}

export type AddResult = "added" | "duplicate" | "guild_full" | "bot_full";

export const addSubscription = (n: NewSubscription): Promise<AddResult> =>
    locked(async (db) => {
        const { rows } = await db.query<{ n: number; known: boolean }>(
            `SELECT COUNT(*)::int AS n, COALESCE(BOOL_OR(badge_id = $2), FALSE) AS known FROM bt_subscriptions WHERE guild_id = $1`,
            [n.guildId, n.badge.id],
        );
        if (rows[0]?.known) return "duplicate";
        if ((rows[0]?.n ?? 0) >= n.maxPerGuild) return "guild_full";
        if (await botIsFull(db, n.badge.id, n.guildIds, n.maxBadges)) return "bot_full";

        await db.query(
            `INSERT INTO bt_badges (badge_id, name, description, icon_url, awarded_count, last_checked_at, meta_refreshed_at)
             VALUES ($1, $2, $3, $4, $5, $6, $6)
             ON CONFLICT (badge_id) DO UPDATE
             SET name = $2, description = $3, icon_url = $4, deleted = FALSE, not_found_streak = 0`,
            [n.badge.id, n.badge.name, n.badge.description, n.iconUrl, n.badge.awardedCount, n.now],
        );
        await db.query(`INSERT INTO bt_subscriptions (guild_id, badge_id, ping_role_id) VALUES ($1, $2, $3)`, [
            n.guildId,
            n.badge.id,
            n.roleId,
        ]);
        return "added";
    });

type Defaults = readonly { id: string; name: string }[];

/** Adds the default badges the server doesn't track yet, in order, while there is room. Returns the names added. */
async function insertDefaults(db: Db, guildId: string, defaults: Defaults, maxPerGuild: number): Promise<string[]> {
    const added: string[] = [];
    for (const [i, badge] of defaults.entries()) {
        // The old refresh date makes the next check fetch the real name, description and icon.
        await db.query(
            `INSERT INTO bt_badges (badge_id, name, meta_refreshed_at) VALUES ($1, $2, 'epoch') ON CONFLICT (badge_id) DO NOTHING`,
            [badge.id, badge.name],
        );
        // The list is sorted by date, and NOW() is the same for the whole transaction.
        const result = await db.query(
            `INSERT INTO bt_subscriptions (guild_id, badge_id, created_at)
             SELECT $1::varchar, $2::varchar, NOW() + $3::int * INTERVAL '1 millisecond'
             WHERE (SELECT COUNT(*) FROM bt_subscriptions WHERE guild_id = $1::varchar) < $4::int
             ON CONFLICT (guild_id, badge_id) DO NOTHING`,
            [guildId, badge.id, i, maxPerGuild],
        );
        if (result.rowCount) added.push(badge.name);
    }
    await db.query(DELETE_ORPHANS);
    return added;
}

/** Gives a server its starting badges, once: the ones it removes later stay removed. */
export const addDefaultBadges = (guildId: string, defaults: Defaults, maxPerGuild: number): Promise<void> =>
    locked(async (db) => {
        const claim = await db.query(
            `INSERT INTO bt_guilds (guild_id, defaults_added) VALUES ($1, TRUE)
             ON CONFLICT (guild_id) DO UPDATE SET defaults_added = TRUE WHERE NOT bt_guilds.defaults_added`,
            [guildId],
        );
        if (claim.rowCount) await insertDefaults(db, guildId, defaults, maxPerGuild);
    });

/** The same badges for a server that already had its turn. What it tracks now stays as it is. */
export const restoreDefaultBadges = (guildId: string, defaults: Defaults, maxPerGuild: number): Promise<string[]> =>
    locked(async (db) => {
        await db.query(
            `INSERT INTO bt_guilds (guild_id, defaults_added) VALUES ($1, TRUE)
             ON CONFLICT (guild_id) DO UPDATE SET defaults_added = TRUE`,
            [guildId],
        );
        return insertDefaults(db, guildId, defaults, maxPerGuild);
    });

export const removeSubscription = (guildId: string, badgeId: string): Promise<boolean> =>
    locked(async (db) => {
        const result = await db.query(`DELETE FROM bt_subscriptions WHERE guild_id = $1 AND badge_id = $2`, [guildId, badgeId]);
        await db.query(DELETE_ORPHANS);
        return (result.rowCount ?? 0) > 0;
    });

export async function getGuildBadges(guildId: string): Promise<GuildBadgeRow[]> {
    const result = await query<GuildBadgeRow>(
        `SELECT s.guild_id, s.badge_id, s.ping_role_id, s.custom_description, s.accent_color,
                b.name, b.description, b.icon_url, b.awarded_count, b.deleted
         FROM bt_subscriptions s
         JOIN bt_badges b ON b.badge_id = s.badge_id
         WHERE s.guild_id = $1
         ORDER BY s.created_at`,
        [guildId],
    );
    return result.rows;
}

export async function countGuildSubscriptions(guildId: string): Promise<number> {
    const result = await query<{ count: string }>(`SELECT COUNT(*) AS count FROM bt_subscriptions WHERE guild_id = $1`, [guildId]);
    return Number(result.rows[0]?.count ?? 0);
}

export async function setPingRole(guildId: string, badgeId: string, roleId: string | null): Promise<boolean> {
    const result = await query(`UPDATE bt_subscriptions SET ping_role_id = $3 WHERE guild_id = $1 AND badge_id = $2`, [
        guildId,
        badgeId,
        roleId,
    ]);
    return (result.rowCount ?? 0) > 0;
}

export async function setCustomDescription(guildId: string, badgeId: string, text: string | null): Promise<boolean> {
    const result = await query(`UPDATE bt_subscriptions SET custom_description = $3 WHERE guild_id = $1 AND badge_id = $2`, [
        guildId,
        badgeId,
        text,
    ]);
    return (result.rowCount ?? 0) > 0;
}

export async function setAccentColor(guildId: string, badgeId: string, color: number | null): Promise<boolean> {
    const result = await query(`UPDATE bt_subscriptions SET accent_color = $3 WHERE guild_id = $1 AND badge_id = $2`, [
        guildId,
        badgeId,
        color,
    ]);
    return (result.rowCount ?? 0) > 0;
}

/** Servers with posting off are left out, so their badges aren't checked for them. */
export async function getAllFanoutRows(): Promise<FanoutRow[]> {
    const result = await query<FanoutRow>(
        `SELECT s.guild_id, s.badge_id, s.ping_role_id, s.custom_description, s.accent_color, g.channel_id
         FROM bt_subscriptions s
         JOIN bt_guilds g ON g.guild_id = s.guild_id
         WHERE g.posting`,
    );
    return result.rows;
}

export async function getFanoutRowsForBadge(badgeId: string): Promise<FanoutRow[]> {
    const result = await query<FanoutRow>(
        `SELECT s.guild_id, s.badge_id, s.ping_role_id, s.custom_description, s.accent_color, g.channel_id
         FROM bt_subscriptions s
         JOIN bt_guilds g ON g.guild_id = s.guild_id
         WHERE s.badge_id = $1 AND g.posting`,
        [badgeId],
    );
    return result.rows;
}
