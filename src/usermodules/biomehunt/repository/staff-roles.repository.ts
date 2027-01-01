import { query, transaction } from "@/database/connection";
import type { StaffLevel } from "../types";
import { getOrCreateGuildConfig } from "./guilds.repository";

export interface StaffRoleRow {
    guild_id: string;
    role_id: string;
    level: StaffLevel;
}

export async function getAllStaffRoles(): Promise<StaffRoleRow[]> {
    return (await query<StaffRoleRow>(`SELECT guild_id, role_id, level FROM bh_guild_staff_roles`)).rows;
}

/** Replaces a level's roles, in one statement so a failure never leaves half of them. */
export async function replaceStaffRoles(guildId: string, level: StaffLevel, roleIds: string[]): Promise<void> {
    await getOrCreateGuildConfig(guildId);
    await query(
        `WITH gone AS (
             DELETE FROM bh_guild_staff_roles WHERE guild_id = $1 AND level = $2 AND NOT (role_id = ANY($3::varchar[]))
         )
         INSERT INTO bh_guild_staff_roles (guild_id, level, role_id)
         SELECT $1, $2, UNNEST($3::varchar[])
         ON CONFLICT DO NOTHING`,
        [guildId, level, roleIds],
    );
}

/** Gives a level its first role. False when it has one: staff who got in meanwhile must not be thrown out. */
export async function fillStaffRole(guildId: string, level: StaffLevel, roleId: string): Promise<boolean> {
    await getOrCreateGuildConfig(guildId);
    return transaction(async (db) => {
        // Two fills at once would both find the level empty. Any other insert waits too, on its foreign key.
        await db.query(`SELECT 1 FROM bh_guilds WHERE guild_id = $1 FOR UPDATE`, [guildId]);
        const result = await db.query(
            `INSERT INTO bh_guild_staff_roles (guild_id, level, role_id)
             SELECT $1::varchar, $2::varchar, $3 WHERE NOT EXISTS (SELECT 1 FROM bh_guild_staff_roles WHERE guild_id = $1 AND level = $2)
             ON CONFLICT DO NOTHING`,
            [guildId, level, roleId],
        );
        return (result.rowCount ?? 0) > 0;
    });
}

/** Forgets roles that no longer exist in Discord, whatever their level. */
export async function deleteStaffRoles(guildId: string, roleIds: string[]): Promise<void> {
    await query(`DELETE FROM bh_guild_staff_roles WHERE guild_id = $1 AND role_id = ANY($2::varchar[])`, [guildId, roleIds]);
}
