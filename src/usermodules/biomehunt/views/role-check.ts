import type { Guild } from "discord.js";
import { roleDanger } from "@/utils/member-hierarchy";

/** False when the role is managed, missing, or not below the bot's highest role. */
export function canBotAssignRole(guild: Guild, roleId: string): boolean {
    const role = guild.roles.cache.get(roleId);
    const me = guild.members.me;
    if (!role || !me || role.managed) return false;
    return me.roles.highest.comparePositionTo(role) > 0;
}

/** The staff-permission warning for a role the bot will hand out, or null (see `roleDanger`). */
export function roleDangerIn(guild: Guild, roleId: string): string | null {
    return roleDanger(guild.roles.cache.get(roleId) ?? null);
}
