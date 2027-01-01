import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { defineCommand, type GuildCommandContext } from "@/define";
import { CommandCategory } from "@/types";
import { fillChannel, getMessages, saveMessage, turnOn } from "../repository/messages.repository";
import { channelProblem, createAnnounceChannel, isPostable } from "../services/channel.service";
import { type WelcomeDeps, welcomeView } from "../views/welcome.view";

export function defaultWelcomeDeps(ctx: GuildCommandContext): WelcomeDeps {
    const { guild, member } = ctx;
    return {
        load: () => getMessages(guild.id),
        save: (kind, patch) => saveMessage(guild.id, kind, patch),
        turnOn: (kind) => turnOn(guild.id, kind),
        fillChannel: (kind, channelId, replacing) => fillChannel(guild.id, kind, channelId, replacing),
        channelProblem: (channelId, style) => channelProblem(guild, channelId, style),
        isPostable: (channelId) => isPostable(guild, channelId),
        createChannel: (name) => createAnnounceChannel(guild, name),
        deleteChannel: async (channelId) => {
            await guild.channels.delete(channelId).catch(() => {});
        },
        send: async (channelId, message) => {
            const channel = guild.channels.cache.get(channelId);
            if (!channel?.isSendable()) throw new Error("The channel can't take messages.");
            await channel.send(message);
        },
        isAdmin: async (userId) => {
            const current = guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));
            return current?.permissions.has(PermissionFlagsBits.Administrator) ?? false;
        },
        sample: () => ({
            person: {
                id: member.id,
                username: member.user.username,
                displayName: member.displayName,
                avatarUrl: member.displayAvatarURL({ size: 256 }),
            },
            server: { name: guild.name, memberCount: guild.memberCount },
        }),
    };
}

export default defineCommand({
    name: "welcome",
    description: "Set up the welcome and goodbye messages.",
    category: CommandCategory.ADMIN,
    showOnHelp: true,
    guildOnly: true,
    adminOnly: true,
    options: new SlashCommandBuilder().setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async run(ctx) {
        await ctx.open(welcomeView(defaultWelcomeDeps(ctx)), undefined, { ephemeral: true });
    },
});
