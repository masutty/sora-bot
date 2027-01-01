import { ChannelType, type GuildBasedChannel, type GuildMember, PermissionFlagsBits } from "discord.js";

export type ChannelAccess = "ok" | "not_text" | "user_cannot_see" | "user_cannot_manage" | "bot_missing_perms";

/** A sticky is a message of the bot in the channel, so it needs what posting and removing one there needs. */
const MEMBER_PERMISSIONS = [PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageMessages];

const BOT_PERMISSIONS = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.ReadMessageHistory,
];

/** Text and announcement channels only; the member must see the channel, send and manage messages there, and the bot needs the posting permissions. */
export function channelAccess(channel: GuildBasedChannel, member: GuildMember, me: GuildMember): ChannelAccess {
    if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) return "not_text";
    const mine = channel.permissionsFor(member);
    if (!mine?.has(PermissionFlagsBits.ViewChannel)) return "user_cannot_see";
    if (!mine.has(MEMBER_PERMISSIONS)) return "user_cannot_manage";
    if (!channel.permissionsFor(me)?.has(BOT_PERMISSIONS)) return "bot_missing_perms";
    return "ok";
}

/** The member's own refusal, whatever the bot can do: enough for deleting a sticky. */
export const isRefusedToMember = (access: ChannelAccess): access is "user_cannot_see" | "user_cannot_manage" =>
    access === "user_cannot_see" || access === "user_cannot_manage";

const MEMBER_NEEDS = (id: string) => `You need View Channel, Send Messages and Manage Messages in <#${id}>.`;

export const accessMessage: Record<Exclude<ChannelAccess, "ok">, (channelId: string) => string> = {
    not_text: (id) => `<#${id}> is not a text channel.`,
    user_cannot_see: MEMBER_NEEDS,
    user_cannot_manage: MEMBER_NEEDS,
    bot_missing_perms: (id) => `I need View Channel, Send Messages, Manage Messages and Read Message History in <#${id}>.`,
};
