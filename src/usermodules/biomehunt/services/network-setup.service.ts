import { ChannelType, type Guild, PermissionFlagsBits as P } from "discord.js";
import { UserFacingError } from "@/define";
import { formatBiomeName } from "../constants/biomes.constants";
import { createAlertsChannel, readOnlyDeny } from "./staff-access.service";

/** One thing the Network menu can make. A press makes exactly one. */
export type NetworkItem =
    | { kind: "networkChannel" }
    /** `roleId`: the alerts role already picked, which has to see the channel. */
    | { kind: "staffChannel"; roleId: string | null }
    | { kind: "staffRole" }
    | { kind: "pingRole"; biome: string }
    | { kind: "announceRole" };

export interface MadeItem {
    id: string;
    /** Deletes what was just made, for a save that failed. */
    undo(): Promise<void>;
}

const isChannelItem = (item: NetworkItem) => item.kind === "networkChannel" || item.kind === "staffChannel";

/** What the bot lacks to post in this channel, by name. Empty too when the channel or the bot can't be read. */
export function missingPostPermissions(guild: Guild, channelId: string | null): string[] {
    const channel = channelId ? guild.channels.cache.get(channelId) : undefined;
    const me = guild.members.me;
    const held = channel && me ? channel.permissionsFor(me) : null;
    if (!held) return [];
    const needed = [
        ["View Channel", P.ViewChannel],
        ["Send Messages", P.SendMessages],
    ] as const;
    return needed.filter(([, bit]) => !held.has(bit)).map(([name]) => name);
}

function roleName(botName: string, item: NetworkItem): string {
    if (item.kind === "pingRole") return `${botName}: ${formatBiomeName(item.biome)} ping`;
    return `${botName}: Network ${item.kind === "staffRole" ? "staff" : "announcements"}`;
}

/** Makes one channel or role. A missing permission is named in the error. */
export async function makeNetworkItem(guild: Guild, item: NetworkItem): Promise<MadeItem> {
    const me = guild.members.me ?? (await guild.members.fetchMe());
    const channel = isChannelItem(item);
    const what = channel ? "channel" : "role";
    if (!me.permissions.has(channel ? P.ManageChannels : P.ManageRoles)) {
        const permission = channel ? "Manage Channels" : "Manage Roles";
        throw new UserFacingError(`I couldn't create it. Give me the ${permission} permission, or pick a ${what}.`);
    }

    const made = await create().catch(() => {
        throw new UserFacingError(`I couldn't create it. Check my permissions, or pick a ${what}.`);
    });
    return {
        id: made.id,
        undo: async () => {
            await made.delete().catch(() => {});
        },
    };

    async function create(): Promise<{ id: string; delete(): Promise<unknown> }> {
        if (item.kind === "staffChannel") return createAlertsChannel(guild, item.roleId);
        if (item.kind === "networkChannel") {
            const bot = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.MentionEveryone].filter((bit) => me.permissions.has(bit));
            // Read-only: whoever sees the server's channels can read it, only the bot posts.
            return guild.channels.create({
                name: "network",
                type: ChannelType.GuildText,
                permissionOverwrites: [
                    { id: guild.id, deny: readOnlyDeny(me) },
                    { id: me.id, allow: bot },
                ],
            });
        }
        return guild.roles.create({
            name: roleName(guild.client.user.displayName, item),
            // Without this Discord copies everyone's permissions.
            permissions: [],
            hoist: false,
            // These roles exist to be pinged. Without Mention Everyone the ping needs a mentionable role.
            mentionable: !me.permissions.has(P.MentionEveryone),
        });
    }
}
