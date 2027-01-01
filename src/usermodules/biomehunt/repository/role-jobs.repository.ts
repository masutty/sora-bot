import type { PoolClient } from "pg";
import { query, transaction } from "@/database/connection";
import type { RoleJobRow, RoleUse } from "../types";
import { type DueBatch, fairDueSql } from "./fair-due.repository";

/**
 * `{ add: use }` gives the role, and says what for. Pass `client` to enqueue inside the caller's transaction. The job
 * carries the Discord id, so it outlives the profile.
 */
export async function enqueueRoleJob(
    guildId: string,
    userId: number,
    roleId: string,
    action: { add: RoleUse } | "remove",
    executeAfter?: Date,
    client?: PoolClient,
): Promise<void> {
    await (client ? client.query.bind(client) : query)(
        `INSERT INTO bh_role_jobs (guild_id, user_id, discord_user_id, role_id, action, execute_after, role_use)
         SELECT $1, u.id, u.discord_user_id, $3, $4, COALESCE($5::timestamptz, NOW()), $6 FROM bh_users u WHERE u.id = $2`,
        [guildId, userId, roleId, action === "remove" ? "remove" : "add", executeAfter ?? null, action === "remove" ? null : action.add],
    );
}

/**
 * Lets a member hold a fixed quota role until `expiresAt`, renewing it when they already do. The role is
 * given again unless they hold it for sure: a hold that ran out, or whose removal isn't waiting any more,
 * says nothing about the role. True when the access is new, not a renewal.
 */
export async function holdFixedQuotaRole(
    user: { guildId: string; userId: number },
    role: { id: number; roleId: string },
    expiresAt: Date,
    run: typeof transaction = transaction,
): Promise<boolean> {
    const { guildId, userId } = user;
    return run(async (db) => {
        await db.query(`SELECT 1 FROM bh_users WHERE id = $1 FOR UPDATE`, [userId]);
        const held = await db.query(
            `SELECT 1 FROM bh_user_quota_roles WHERE user_id = $1 AND quota_role_id = $2 AND (expires_at IS NULL OR expires_at > NOW())`,
            [userId, role.id],
        );
        await db.query(
            `INSERT INTO bh_user_quota_roles (user_id, quota_role_id, expires_at) VALUES ($1, $2, $3)
             ON CONFLICT (user_id, quota_role_id) DO UPDATE SET expires_at = $3`,
            [userId, role.id, expiresAt],
        );
        // One already due is left alone: the worker may be running it. It comes before the new jobs either way.
        const waiting = await db.query(
            `DELETE FROM bh_role_jobs j USING bh_users u
             WHERE u.id = $2 AND j.guild_id = $1 AND j.discord_user_id = u.discord_user_id AND j.role_id = $3
               AND j.action = 'remove' AND NOT j.processed AND j.execute_after > NOW()`,
            [guildId, userId, role.roleId],
        );
        const renewal = (held.rowCount ?? 0) > 0;
        if (!renewal || (waiting.rowCount ?? 0) === 0) await enqueueRoleJob(guildId, userId, role.roleId, { add: "quota" }, undefined, db);
        // After the add, and as a new row: a job is skipped when a later one for the same role was due (see `isSuperseded`).
        await enqueueRoleJob(guildId, userId, role.roleId, "remove", expiresAt, db);
        return !renewal;
    });
}

/** Replaces everything still queued for a member by the removal of every role the module gave them. For a profile about to be deleted. */
export async function removeAllRolesOf(client: PoolClient, userId: number): Promise<void> {
    const roles = await client.query<{ guild_id: string; discord_user_id: string; role_id: string }>(
        `SELECT u.guild_id, u.discord_user_id, r.role_id
         FROM bh_users u
         CROSS JOIN LATERAL (
             SELECT j.role_id FROM bh_role_jobs j
             WHERE j.guild_id = u.guild_id AND j.discord_user_id = u.discord_user_id AND NOT j.processed
             UNION
             SELECT qr.role_id FROM bh_user_quota_roles uqr JOIN bh_quota_roles qr ON qr.id = uqr.quota_role_id
             WHERE uqr.user_id = u.id AND (uqr.expires_at IS NULL OR uqr.expires_at > NOW())
             UNION
             SELECT br.role_id FROM bh_user_badges b JOIN bh_guild_badge_roles br ON br.badge = b.badge AND br.guild_id = u.guild_id
             WHERE b.user_id = u.id
             UNION
             SELECT CASE u.current_status WHEN 'active' THEN gr.active_role_id WHEN 'idle' THEN gr.idle_role_id ELSE gr.inactive_role_id END
             FROM bh_guild_roles gr WHERE gr.guild_id = u.guild_id
         ) r
         WHERE u.id = $1 AND r.role_id IS NOT NULL`,
        [userId],
    );
    await client.query(
        `DELETE FROM bh_role_jobs j USING bh_users u
         WHERE u.id = $1 AND j.guild_id = u.guild_id AND j.discord_user_id = u.discord_user_id AND NOT j.processed`,
        [userId],
    );
    for (const { role_id, guild_id } of roles.rows) await enqueueRoleJob(guild_id, userId, role_id, "remove", undefined, client);
}

export async function getPendingJobs(batch: DueBatch): Promise<RoleJobRow[]> {
    const result = await query<RoleJobRow>(
        ...fairDueSql({ from: "bh_role_jobs", guild: "guild_id", due: "execute_after", key: "id", where: "t.processed = FALSE" }, batch),
    );
    return result.rows;
}

/** Whether a later job for the same member and role already ran or is due: an older one that was retried must not undo it. */
export async function isSuperseded(jobId: number): Promise<boolean> {
    const result = await query(
        `SELECT 1 FROM bh_role_jobs j
         JOIN bh_role_jobs later ON later.guild_id = j.guild_id AND later.discord_user_id = j.discord_user_id
              AND later.role_id = j.role_id AND later.id > j.id
         WHERE j.id = $1 AND (later.processed OR later.retry_count > 0 OR later.execute_after <= NOW())
         LIMIT 1`,
        [jobId],
    );
    return (result.rowCount ?? 0) > 0;
}

/** Deletes finished jobs due before `before`, at most `limit`. One that still holds back an older waiting job stays. */
export async function purgeFinishedJobs(before: Date, limit: number): Promise<number> {
    const result = await query(
        `DELETE FROM bh_role_jobs WHERE id IN (
             SELECT j.id FROM bh_role_jobs j
             WHERE j.processed AND j.execute_after < $1
               AND NOT EXISTS (SELECT 1 FROM bh_role_jobs older
                               WHERE older.guild_id = j.guild_id AND older.discord_user_id = j.discord_user_id
                                 AND older.role_id = j.role_id AND older.id < j.id AND NOT older.processed)
             LIMIT $2)`,
        [before, limit],
    );
    return result.rowCount ?? 0;
}

export async function markJobProcessed(jobId: number): Promise<void> {
    await query(`UPDATE bh_role_jobs SET processed = TRUE WHERE id = $1`, [jobId]);
}

/** Runs the jobs that wait to give this role now: an Administrator just approved it. */
export async function releaseRoleJobs(guildId: string, roleId: string, use: RoleUse): Promise<void> {
    await query(
        `UPDATE bh_role_jobs SET execute_after = NOW()
          WHERE guild_id = $1 AND role_id = $2 AND role_use = $3 AND action = 'add' AND NOT processed AND execute_after > NOW()`,
        [guildId, roleId, use],
    );
}

export async function rescheduleJob(jobId: number, nextRetryCount: number, executeAfter: Date): Promise<void> {
    await query(`UPDATE bh_role_jobs SET retry_count = $2, execute_after = $3 WHERE id = $1`, [jobId, nextRetryCount, executeAfter]);
}
