import { type Client, type Guild, PermissionFlagsBits } from "discord.js";
import { handOutProblem, isStaffRole } from "@/define";
import { giveRoleProblem, roleDanger } from "@/utils/member-hierarchy";
import type { VanityDiscord } from "./vanity.service";

/** The bot's Discord side of vanity roles, through the guild's own managers. */
export function createVanityDiscord(client: Client): VanityDiscord {
    const guildOf = (guildId: string): Guild => {
        const guild = client.guilds.cache.get(guildId);
        if (!guild) throw new Error(`Guild ${guildId} is not cached`);
        return guild;
    };
    const memberOf = (guild: Guild, userId: string) => guild.members.fetch(userId).catch(() => null);
    const roleOf = (guild: Guild, roleId: string) => guild.roles.cache.get(roleId) ?? null;

    return {
        async canGive(guildId, actorId, roleId) {
            const guild = guildOf(guildId);
            const me = guild.members.me ?? (await guild.members.fetchMe());
            const actor = await memberOf(guild, actorId);
            if (!actor) return "You're not in that server.";
            return giveRoleProblem({ id: guildId, ownerId: guild.ownerId }, me, actor, roleOf(guild, roleId));
        },
        handOutProblem: (guildId, actorId, roleId) => handOutProblem(guildOf(guildId), actorId, roleId),
        isStaffRole,
        async canBotGive(guildId, roleId) {
            const guild = guildOf(guildId);
            const me = guild.members.me ?? (await guild.members.fetchMe());
            const role = roleOf(guild, roleId);
            return (
                !!role &&
                !role.managed &&
                role.id !== guildId &&
                me.permissions.has(PermissionFlagsBits.ManageRoles) &&
                me.roles.highest.comparePositionTo(role) > 0
            );
        },
        danger: (guildId, roleId) => roleDanger(roleOf(guildOf(guildId), roleId)),
        roleExists: (guildId, roleId) => roleOf(guildOf(guildId), roleId) !== null,
        async holding(guildId, roleId, userIds) {
            const guild = guildOf(guildId);
            const out: string[] = [];
            // One gateway request per 100 members instead of one REST call each.
            for (let i = 0; i < userIds.length; i += 100) {
                const members = await guild.members.fetch({ user: userIds.slice(i, i + 100) }).catch(() => null);
                for (const member of members?.values() ?? []) if (member.roles.cache.has(roleId)) out.push(member.id);
            }
            return userIds.filter((id) => out.includes(id));
        },
        async memberRoles(guildId, userId) {
            const member = await memberOf(guildOf(guildId), userId);
            return member ? [...member.roles.cache.keys()] : null;
        },
        async add(guildId, userId, roleId) {
            await guildOf(guildId).members.addRole({ user: userId, role: roleId, reason: "Vanity role turned on" });
        },
        async remove(guildId, userId, roleId) {
            await guildOf(guildId).members.removeRole({ user: userId, role: roleId, reason: "Vanity role turned off" });
        },
    };
}
