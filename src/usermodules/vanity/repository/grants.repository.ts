import { query, transaction } from "@/database/connection";

// ─── Vanity roles ────────────────────────────────────────────────────────────

/** False when it was already a vanity role. */
export async function addVanityRole(guildId: string, roleId: string, by: string): Promise<boolean> {
    const result = await query(`INSERT INTO vanity_roles (guild_id, role_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [
        guildId,
        roleId,
        by,
    ]);
    return (result.rowCount ?? 0) > 0;
}

export async function isVanityRole(guildId: string, roleId: string): Promise<boolean> {
    const result = await query(`SELECT 1 FROM vanity_roles WHERE guild_id = $1 AND role_id = $2`, [guildId, roleId]);
    return (result.rowCount ?? 0) > 0;
}

/** The server's vanity roles, oldest first, with how many members were granted each. */
export async function listVanityRoles(guildId: string): Promise<{ roleId: string; members: number }[]> {
    const result = await query<{ role_id: string; members: string }>(
        `SELECT r.role_id, COUNT(g.user_id) AS members
         FROM vanity_roles r LEFT JOIN vanity_grants g ON g.guild_id = r.guild_id AND g.role_id = r.role_id
         WHERE r.guild_id = $1 GROUP BY r.role_id, r.added_at ORDER BY r.added_at, r.role_id`,
        [guildId],
    );
    return result.rows.map((r) => ({ roleId: r.role_id, members: Number(r.members) }));
}

/** Stops a role being a vanity role and drops its grants (also when Discord deleted the role). */
export async function deleteRole(guildId: string, roleId: string): Promise<void> {
    await transaction(async (tx) => {
        await tx.query(`DELETE FROM vanity_grants WHERE guild_id = $1 AND role_id = $2`, [guildId, roleId]);
        await tx.query(`DELETE FROM vanity_roles WHERE guild_id = $1 AND role_id = $2`, [guildId, roleId]);
    });
}

// ─── Grants ──────────────────────────────────────────────────────────────────

/** False when the member already had that grant. */
export async function grant(guildId: string, userId: string, roleId: string, by: string): Promise<boolean> {
    const result = await query(
        `INSERT INTO vanity_grants (guild_id, user_id, role_id, granted_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [guildId, userId, roleId, by],
    );
    return (result.rowCount ?? 0) > 0;
}

/** False when there was no such grant. */
export async function revoke(guildId: string, userId: string, roleId: string): Promise<boolean> {
    const result = await query(`DELETE FROM vanity_grants WHERE guild_id = $1 AND user_id = $2 AND role_id = $3`, [
        guildId,
        userId,
        roleId,
    ]);
    return (result.rowCount ?? 0) > 0;
}

/** The roles granted to a member, oldest grant first. */
export async function listUserRoles(guildId: string, userId: string): Promise<string[]> {
    const result = await query<{ role_id: string }>(
        `SELECT role_id FROM vanity_grants WHERE guild_id = $1 AND user_id = $2 ORDER BY granted_at, role_id`,
        [guildId, userId],
    );
    return result.rows.map((r) => r.role_id);
}

/** The members granted a role, oldest grant first. */
export async function listRoleMembers(guildId: string, roleId: string): Promise<string[]> {
    const result = await query<{ user_id: string }>(
        `SELECT user_id FROM vanity_grants WHERE guild_id = $1 AND role_id = $2 ORDER BY granted_at, user_id`,
        [guildId, roleId],
    );
    return result.rows.map((r) => r.user_id);
}

// ─── Post ────────────────────────────────────────────────────────────────────

export async function getPost(guildId: string): Promise<{ channelId: string; messageId: string } | null> {
    const result = await query<{ channel_id: string; message_id: string }>(
        `SELECT channel_id, message_id FROM vanity_posts WHERE guild_id = $1`,
        [guildId],
    );
    const row = result.rows[0];
    return row ? { channelId: row.channel_id, messageId: row.message_id } : null;
}

export async function setPost(guildId: string, channelId: string, messageId: string): Promise<void> {
    await query(
        `INSERT INTO vanity_posts (guild_id, channel_id, message_id) VALUES ($1, $2, $3)
         ON CONFLICT (guild_id) DO UPDATE SET channel_id = EXCLUDED.channel_id, message_id = EXCLUDED.message_id`,
        [guildId, channelId, messageId],
    );
}
