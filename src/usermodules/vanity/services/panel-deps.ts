import { type Guild, PermissionFlagsBits } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { roleBatchBacklog, runRoleBatch } from "@/define";
import * as grantsRepo from "../repository/grants.repository";
import type { PanelDeps } from "../views/panel.view";
import { postPayload } from "../views/post.render";
import { createVanityDiscord } from "./discord-deps";
import { vanityService } from "./vanity.service";

/** The panel's real wiring for one server. */
export function createPanelDeps(client: BotClient, guild: Guild): PanelDeps {
    const messageOf = async (post: { channelId: string; messageId: string }) => {
        const channel = await client.channels.fetch(post.channelId).catch(() => null);
        if (!channel?.isTextBased()) return null;
        return channel.messages.fetch(post.messageId).catch(() => null);
    };

    return {
        service: vanityService(grantsRepo, createVanityDiscord(client)),
        roleName: (roleId) => guild.roles.cache.get(roleId)?.name ?? roleId,
        memberName: (userId) => guild.members.cache.get(userId)?.displayName ?? client.users.cache.get(userId)?.username ?? userId,
        backlog: () => roleBatchBacklog(guild.id),
        async post() {
            const post = await grantsRepo.getPost(guild.id);
            return post && (await messageOf(post)) ? { channelId: post.channelId } : null;
        },
        async postIn(channelId, userId) {
            const channel = await client.channels.fetch(channelId).catch(() => null);
            const member = await guild.members.fetch(userId).catch(() => null);
            const may = channel && "guild" in channel && channel.guild.id === guild.id && member ? channel.permissionsFor(member) : null;
            if (!may?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]))
                return `You need **View Channel** and **Send Messages** in <#${channelId}>.`;
            if (!channel?.isSendable()) return `I can't post in <#${channelId}>.`;
            const sent = await channel.send(postPayload()).catch(() => null);
            if (!sent) return `I can't post in <#${channelId}>, so check my permissions there.`;
            const old = await grantsRepo.getPost(guild.id);
            await grantsRepo.setPost(guild.id, channelId, sent.id);
            if (old) await (await messageOf(old))?.delete().catch(() => {});
            return null;
        },
        async takeOffMany(roleId, userIds, onProgress) {
            const result = await runRoleBatch(
                client,
                guild.id,
                userIds.map((userId) => ({ userId, roleId, action: "remove" as const })),
                { reason: "Vanity role removed", onProgress },
            );
            return { failed: result.failed.length };
        },
    };
}
