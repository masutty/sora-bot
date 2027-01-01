import { query } from "@/database/connection";
import type { RoleUse } from "../types";

export async function isRoleApproved(guildId: string, roleId: string, use: RoleUse): Promise<boolean> {
    const result = await query(`SELECT 1 FROM bh_role_approvals WHERE guild_id = $1 AND role_id = $2 AND role_use = $3`, [
        guildId,
        roleId,
        use,
    ]);
    return (result.rowCount ?? 0) > 0;
}

export async function approveRole(guildId: string, roleId: string, use: RoleUse, approvedBy: string): Promise<void> {
    await query(
        // The server's own row too: its first menu may be the one that picks this role.
        `WITH g AS (INSERT INTO bh_guilds (guild_id) VALUES ($1) ON CONFLICT (guild_id) DO NOTHING)
         INSERT INTO bh_role_approvals (guild_id, role_id, role_use, approved_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (guild_id, role_id, role_use) DO UPDATE SET approved_by = $4, approved_at = NOW()`,
        [guildId, roleId, use, approvedBy],
    );
}

export async function revokeRoleApproval(guildId: string, roleId: string, use: RoleUse): Promise<void> {
    await query(`DELETE FROM bh_role_approvals WHERE guild_id = $1 AND role_id = $2 AND role_use = $3`, [guildId, roleId, use]);
}
