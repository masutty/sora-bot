import { ChannelType, DiscordAPIError, type Guild, PermissionFlagsBits, RESTJSONErrorCodes } from "discord.js";
import { UserFacingError } from "@/define";
import { listAnd, permissionName } from "@/utils/permission-names";
import type { Style } from "../types";

export type ChannelProblem = { type: "gone" } | { type: "permissions"; names: string } | null;

export const CREATE_FAILED = "I couldn't create it. Give me the **Manage Channels** permission, or pick a channel yourself.";

export function isPostable(guild: Guild, channelId: string): boolean {
    const type = guild.channels.cache.get(channelId)?.type;
    return type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement;
}

/** What stops the bot from posting there, from the cache. */
export function channelProblem(guild: Guild, channelId: string, style: Style): ChannelProblem {
    const channel = guild.channels.cache.get(channelId);
    if (!channel) return { type: "gone" };
    const me = guild.members.me;
    const wanted = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
    if (style === "container") wanted.push(PermissionFlagsBits.EmbedLinks);
    const have = me ? channel.permissionsFor(me) : null;
    const missing = wanted.filter((permission) => !have?.has(permission));
    return missing.length > 0 ? { type: "permissions", names: listAnd(missing.map(permissionName)) } : null;
}

/** A channel whoever sees the server can read, where only the bot posts. */
export async function createAnnounceChannel(guild: Guild, name: string): Promise<string> {
    const me = guild.members.me ?? (await guild.members.fetchMe());
    if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) throw new UserFacingError(CREATE_FAILED);
    // A bot can only set overwrites for permissions it holds itself.
    const held = (permissions: bigint[]) => permissions.filter((permission) => me.permissions.has(permission));
    try {
        const channel = await guild.channels.create({
            name,
            type: ChannelType.GuildText,
            permissionOverwrites: [
                {
                    id: guild.id,
                    deny: [
                        PermissionFlagsBits.SendMessages,
                        ...held([
                            PermissionFlagsBits.SendMessagesInThreads,
                            PermissionFlagsBits.CreatePublicThreads,
                            PermissionFlagsBits.CreatePrivateThreads,
                        ]),
                    ],
                },
                {
                    id: me.id,
                    allow: held([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]),
                },
            ],
        });
        return channel.id;
    } catch (err) {
        if (err instanceof DiscordAPIError && err.code === RESTJSONErrorCodes.MissingPermissions) throw new UserFacingError(CREATE_FAILED);
        throw err;
    }
}
