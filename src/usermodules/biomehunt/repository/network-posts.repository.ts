import { query } from "@/database/connection";
import type {
    BallotWriteResult,
    NetworkAlertKind,
    NetworkAlertRow,
    NetworkBallotRow,
    NetworkMirrorRow,
    NetworkPostRow,
    NetworkVoteStatus,
    VoteChoice,
} from "../types";
import { type DueBatch, fairDueSql } from "./fair-due.repository";
import { ballotWriteResult } from "./votes.repository";

export interface InsertNetworkPostParams {
    id: string;
    originGuildId: string;
    originName: string;
    originIconUrl: string | null;
    inviteUrl: string | null;
    eventId: number | null;
    finderDiscordId: string;
    biome: string;
    serverLink: string;
    serverCode: string;
    publishAt: Date;
    /** A test relay - stored with its vote already closed (`inconclusive`) so it never opens one. */
    simulated?: boolean;
    /** A test post's only destinations - omit for a real post (every member). */
    relayGuildIds?: string[] | null;
}

export async function insertNetworkPost(p: InsertNetworkPostParams): Promise<NetworkPostRow> {
    const result = await query<NetworkPostRow>(
        `INSERT INTO bh_network_posts (id, origin_guild_id, origin_name, origin_icon_url, invite_url, event_id, finder_discord_id, biome,
                                       server_link, server_code, publish_at, simulated, relay_guild_ids, vote_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, CASE WHEN $12 THEN 'inconclusive' ELSE 'open' END)
         RETURNING *`,
        [
            p.id,
            p.originGuildId,
            p.originName,
            p.originIconUrl,
            p.inviteUrl,
            p.eventId,
            p.finderDiscordId,
            p.biome,
            p.serverLink,
            p.serverCode,
            p.publishAt,
            p.simulated ?? false,
            p.relayGuildIds ?? null,
        ],
    );
    return result.rows[0];
}

export async function getNetworkPost(id: string): Promise<NetworkPostRow | null> {
    const result = await query<NetworkPostRow>(`SELECT * FROM bh_network_posts WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
}

/** Every non-discarded post of `biome` created since `since` - what deduplication compares a new find against. */
export async function getRecentNetworkPosts(biome: string, since: Date): Promise<NetworkPostRow[]> {
    const result = await query<NetworkPostRow>(
        `SELECT * FROM bh_network_posts WHERE biome = $1 AND created_at >= $2 AND status <> 'discarded' ORDER BY created_at`,
        [biome, since],
    );
    return result.rows;
}

export async function getDuePendingPosts(batch: DueBatch): Promise<NetworkPostRow[]> {
    const result = await query<NetworkPostRow>(
        ...fairDueSql(
            { from: "bh_network_posts", guild: "origin_guild_id", due: "publish_at", key: "id", where: "t.status = 'pending'" },
            batch,
        ),
    );
    return result.rows;
}

/** Posts still `publishing` although they were due before `before` - the bot died mid fan-out. `busyGuilds` may still be sending theirs. */
export async function getStalePublishingPosts(before: Date, busyGuilds: string[], limit: number): Promise<NetworkPostRow[]> {
    const result = await query<NetworkPostRow>(
        `SELECT * FROM bh_network_posts
         WHERE status = 'publishing' AND publish_at < $1 AND origin_guild_id <> ALL($2::varchar[])
         ORDER BY publish_at, id LIMIT $3`,
        [before, busyGuilds, limit],
    );
    return result.rows;
}

/** Compare-and-set `pending` → `publishing` - `false` means another tick already took it. */
export async function claimNetworkPost(id: string): Promise<boolean> {
    const result = await query(`UPDATE bh_network_posts SET status = 'publishing' WHERE id = $1 AND status = 'pending'`, [id]);
    return (result.rowCount ?? 0) > 0;
}

export async function markNetworkPostPublished(id: string, publishedAt: Date, voteClosesAt: Date): Promise<void> {
    await query(`UPDATE bh_network_posts SET status = 'published', published_at = $2, vote_closes_at = $3 WHERE id = $1`, [
        id,
        publishedAt,
        voteClosesAt,
    ]);
}

export async function markNetworkPostDiscarded(id: string): Promise<void> {
    await query(`UPDATE bh_network_posts SET status = 'discarded' WHERE id = $1 AND status IN ('pending', 'publishing')`, [id]);
}

export async function insertNetworkMirror(m: NetworkMirrorRow): Promise<void> {
    await query(
        `INSERT INTO bh_network_mirrors (post_id, guild_id, channel_id, message_id, role_id) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (post_id, guild_id) DO NOTHING`,
        [m.post_id, m.guild_id, m.channel_id, m.message_id, m.role_id],
    );
}

export async function getNetworkMirrors(postId: string): Promise<NetworkMirrorRow[]> {
    const result = await query<NetworkMirrorRow>(`SELECT * FROM bh_network_mirrors WHERE post_id = $1`, [postId]);
    return result.rows;
}

/**
 * One ballot, atomically conditioned on the post's vote still being open - same switch-once rule
 * as `insertBallot` in votes.repository.ts. The (post, user) primary key is one vote per person;
 * `guild_id` stays the server of the first click.
 */
export async function insertNetworkBallot(
    postId: string,
    discordUserId: string,
    guildId: string,
    choice: VoteChoice,
): Promise<BallotWriteResult> {
    const result = await query<{ inserted: boolean | null; still_open: boolean; previous: VoteChoice | null }>(
        `WITH up AS (
             INSERT INTO bh_network_ballots (post_id, discord_user_id, guild_id, choice)
             SELECT $1, $2, $3, $4
             WHERE EXISTS (SELECT 1 FROM bh_network_posts WHERE id = $1 AND status IN ('publishing', 'published') AND vote_status = 'open')
             ON CONFLICT (post_id, discord_user_id) DO UPDATE SET choice = EXCLUDED.choice, changed = TRUE
                 WHERE bh_network_ballots.choice <> EXCLUDED.choice AND NOT bh_network_ballots.changed
             RETURNING (xmax = 0) AS inserted
         )
         SELECT (SELECT inserted FROM up) AS inserted,
                EXISTS(SELECT 1 FROM bh_network_posts WHERE id = $1 AND status IN ('publishing', 'published') AND vote_status = 'open') AS still_open,
                (SELECT choice FROM bh_network_ballots WHERE post_id = $1 AND discord_user_id = $2) AS previous`,
        [postId, discordUserId, guildId, choice],
    );
    return ballotWriteResult(result.rows[0], choice);
}

export async function getNetworkBallots(postId: string): Promise<NetworkBallotRow[]> {
    const result = await query<NetworkBallotRow>(`SELECT * FROM bh_network_ballots WHERE post_id = $1`, [postId]);
    return result.rows;
}

export async function getDueOpenNetworkVotes(batch: DueBatch): Promise<NetworkPostRow[]> {
    const result = await query<NetworkPostRow>(
        ...fairDueSql(
            {
                from: "bh_network_posts",
                guild: "origin_guild_id",
                due: "vote_closes_at",
                key: "id",
                where: "t.status = 'published' AND t.vote_status = 'open'",
            },
            batch,
        ),
    );
    return result.rows;
}

/**
 * Compare-and-set close: `null` means the vote is no longer at `from` (the worker and an owner raced) - apply nothing.
 * `decidedBy` is the bot owner who decided it - `null` when the ballots decided it. `from` is the status it is
 * expected at: `open` for a close, the current result for an owner overriding a closed vote.
 */
export async function closeNetworkVoteRow(
    id: string,
    status: NetworkVoteStatus,
    closedBy: string | null,
    decidedBy: string | null = null,
    from: NetworkVoteStatus = "open",
): Promise<NetworkPostRow | null> {
    const result = await query<NetworkPostRow>(
        `UPDATE bh_network_posts SET vote_status = $2, vote_closed_by = $3, vote_decided_by = $4
         WHERE id = $1 AND status = 'published' AND vote_status = $5
         RETURNING *`,
        [id, status, closedBy, decidedBy, from],
    );
    return result.rows[0] ?? null;
}

export interface InsertNetworkAlertParams {
    kind: NetworkAlertKind;
    guildId: string | null;
    discordUserId: string | null;
    postId: string | null;
    details: string;
    notified: boolean;
}

export async function insertNetworkAlert(a: InsertNetworkAlertParams): Promise<void> {
    await query(
        `INSERT INTO bh_network_alerts (kind, guild_id, discord_user_id, post_id, details, notified) VALUES ($1, $2, $3, $4, $5, $6)`,
        [a.kind, a.guildId, a.discordUserId, a.postId, a.details, a.notified],
    );
}

/** Drops a post's alerts of `kind` - a Fake verdict the bot owner overturned no longer counts. */
export async function deleteNetworkAlertsForPost(kind: NetworkAlertKind, postId: string): Promise<void> {
    await query(`DELETE FROM bh_network_alerts WHERE kind = $1 AND post_id = $2`, [kind, postId]);
}

export async function hasNetworkAlert(kind: NetworkAlertKind, discordUserId: string): Promise<boolean> {
    const result = await query(`SELECT 1 FROM bh_network_alerts WHERE kind = $1 AND discord_user_id = $2 LIMIT 1`, [kind, discordUserId]);
    return (result.rowCount ?? 0) > 0;
}

export async function getUnnotifiedNetworkAlerts(kind: NetworkAlertKind): Promise<NetworkAlertRow[]> {
    const result = await query<NetworkAlertRow>(
        `SELECT * FROM bh_network_alerts WHERE kind = $1 AND notified = FALSE ORDER BY created_at`,
        [kind],
    );
    return result.rows;
}

export async function markNetworkAlertsNotified(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    await query(`UPDATE bh_network_alerts SET notified = TRUE WHERE id = ANY($1::bigint[])`, [ids]);
}

/** The latest alerts about a guild or a user (whichever is given), newest first. */
export async function getRecentNetworkAlerts(
    filter: { guildId?: string; discordUserId?: string },
    limit: number,
): Promise<NetworkAlertRow[]> {
    const result = await query<NetworkAlertRow>(
        `SELECT * FROM bh_network_alerts
         WHERE ($1::varchar IS NULL OR guild_id = $1) AND ($2::varchar IS NULL OR discord_user_id = $2)
         ORDER BY created_at DESC LIMIT $3`,
        [filter.guildId ?? null, filter.discordUserId ?? null, limit],
    );
    return result.rows;
}

export interface NetworkStatsRow {
    posts: number;
    fakes: number;
    multi: number;
    queued: number;
    open_votes: number;
    banned_guilds: number;
    banned_users: number;
}

/** The Network-wide numbers for `/network-admin overview` - posts/fakes/multi macro since `since`, the rest right now. Test relays don't count as posts. */
export async function getNetworkStats(since: Date): Promise<NetworkStatsRow> {
    const result = await query<Record<keyof NetworkStatsRow, string>>(
        `SELECT
             (SELECT COUNT(*) FROM bh_network_posts WHERE status = 'published' AND NOT simulated AND created_at >= $1) AS posts,
             (SELECT COUNT(*) FROM bh_network_alerts WHERE kind = 'fake_verdict' AND created_at >= $1) AS fakes,
             (SELECT COUNT(*) FROM bh_network_alerts WHERE kind = 'multi_macro' AND created_at >= $1) AS multi,
             (SELECT COUNT(*) FROM bh_network_posts WHERE status IN ('pending', 'publishing')) AS queued,
             (SELECT COUNT(*) FROM bh_network_posts WHERE status IN ('publishing', 'published') AND vote_status = 'open') AS open_votes,
             (SELECT COUNT(*) FROM bh_network_bans WHERE kind = 'guild') AS banned_guilds,
             (SELECT COUNT(*) FROM bh_network_bans WHERE kind = 'user') AS banned_users`,
        [since],
    );
    const row = result.rows[0];
    return {
        posts: Number(row.posts),
        fakes: Number(row.fakes),
        multi: Number(row.multi),
        queued: Number(row.queued),
        open_votes: Number(row.open_votes),
        banned_guilds: Number(row.banned_guilds),
        banned_users: Number(row.banned_users),
    };
}

/** A member's real Network posts (tests left out), newest first - from every origin server. */
export async function getNetworkPostsByFinder(discordUserId: string): Promise<NetworkPostRow[]> {
    const result = await query<NetworkPostRow>(
        `SELECT * FROM bh_network_posts
         WHERE finder_discord_id = $1 AND NOT simulated AND status IN ('published', 'publishing')
         ORDER BY created_at DESC`,
        [discordUserId],
    );
    return result.rows;
}

/** The real Network post made from a local find's event - `null` when it never reached the Network. */
export async function getNetworkPostByEventId(eventId: number): Promise<NetworkPostRow | null> {
    const result = await query<NetworkPostRow>(
        `SELECT * FROM bh_network_posts
         WHERE event_id = $1 AND NOT simulated AND status IN ('published', 'publishing')
         ORDER BY created_at DESC LIMIT 1`,
        [eventId],
    );
    return result.rows[0] ?? null;
}

/** The newest real Network posts `guildId` can see: its own finds, and those with a Mirror there. */
export async function getRecentNetworkPostsInGuild(guildId: string, limit: number): Promise<NetworkPostRow[]> {
    const result = await query<NetworkPostRow>(
        `SELECT p.* FROM bh_network_posts p
         WHERE NOT p.simulated AND p.status IN ('published', 'publishing')
           AND (p.origin_guild_id = $1 OR EXISTS (SELECT 1 FROM bh_network_mirrors m WHERE m.post_id = p.id AND m.guild_id = $1))
         ORDER BY p.created_at DESC LIMIT $2`,
        [guildId, limit],
    );
    return result.rows;
}

/** The post a Mirror message in `guildId` belongs to. */
export async function getNetworkPostIdByMirrorMessage(guildId: string, messageId: string): Promise<string | null> {
    const result = await query<{ post_id: string }>(`SELECT post_id FROM bh_network_mirrors WHERE guild_id = $1 AND message_id = $2`, [
        guildId,
        messageId,
    ]);
    return result.rows[0]?.post_id ?? null;
}
