import { type Guild, PermissionFlagsBits } from "discord.js";

const fetchMember = (guild: Guild, userId: string) => guild.members.fetch({ user: userId, force: true }).catch(() => null);

/**
 * Why this person can't have the bot ping a role, or null. The bot may be allowed to ping every role: a menu must
 * not lend that to someone Discord wouldn't let ping it. Administrator counts as holding every permission.
 */
export async function pingProblem(guild: Guild, userId: string, roleId: string): Promise<string | null> {
    const role = guild.roles.cache.get(roleId);
    if (!role) return "That role no longer exists.";
    if (role.mentionable) return null;
    const member = await fetchMember(guild, userId);
    if (member?.permissions.has(PermissionFlagsBits.MentionEveryone)) return null;
    return `You can't pick <@&${roleId}>. It isn't mentionable, and you don't have the permission to mention all roles.`;
}

/** Why this person can't have the bot post in a channel, or null: they must be able to see it and send there. */
export async function postProblem(guild: Guild, userId: string, channelId: string): Promise<string | null> {
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel) return "That channel no longer exists.";
    const member = await fetchMember(guild, userId);
    const allowed = member && channel.permissionsFor(member).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]);
    return allowed ? null : `You can't pick <#${channelId}>. You need to be able to see it and send messages there.`;
}
