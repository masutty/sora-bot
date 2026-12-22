import { ChannelType, type GuildMember, OverwriteType, PermissionFlagsBits, type VoiceBasedChannel } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { Logger } from "@/utils/logging";
import { permissionName } from "@/utils/permission-names";
import { flagOn, OWNER_PERM_CHOICES, ownerPerms } from "../settings";
import type { GuildConfig, OwnerPerm } from "../types";

const logger = new Logger("tempvc");

/** What the bot needs in a generator and in the channels made from it. Discord ignores the others without View and Connect. */
const BOT_ACCESS = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.Connect,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.MoveMembers,
] as const;

const OWNER_CHOICES = Object.keys(OWNER_PERM_CHOICES) as OwnerPerm[];

const UNKNOWN_CHANNEL = 10003;
const MISSING_PERMISSIONS = 50013;

/** What the rules need to know about a member, so they never touch discord.js. */
export interface MemberInfo {
    id: string;
    guildId: string;
    userName: string;
    displayName: string;
    /** Has Manage Channels in the server. */
    isStaff: boolean;
    isBot: boolean;
}

export interface CreateChannelInput {
    guildId: string;
    generatorId: string;
    name: string;
    copyGenerator: boolean;
}

/** Every Discord call the service makes on channels and members. */
export interface Gateway {
    /** The server is cached and not in an outage. */
    guildReady(guildId: string): boolean;
    /** The new channel's id. Rejects when Discord refuses it. */
    createChannel(input: CreateChannelInput): Promise<string>;
    /** Moves them only while they are still in `from`. False when they aren't, or the move was refused. */
    move(member: MemberInfo, from: string, to: string): Promise<boolean>;
    /** Disconnects them only while they are still in `from`. */
    disconnect(member: MemberInfo, from: string): Promise<void>;
    /** An already deleted channel is not an error. */
    deleteChannel(guildId: string, channelId: string): Promise<void>;
    /** Who is in the channel, bots included; null when the channel is gone. */
    members(guildId: string, channelId: string): MemberInfo[] | null;
    /** Takes the owner permissions from `from` and gives `perms` to `to`. Never rejects: the channel works without them. */
    setOwnerPerms(guildId: string, channelId: string, change: { from: string | null; to: string; perms: OwnerPerm[] }): Promise<void>;
    /** Names of the permissions the bot lacks to run this generator. */
    missingPerms(guildId: string, generatorId: string, config: GuildConfig): string[];
    /** Names of the owner permissions the bot can't give, because it doesn't have them in the server. */
    lacks(guildId: string, perms: OwnerPerm[]): string[];
}

const hasCode = (err: unknown, code: number) => (err as { code?: unknown } | null)?.code === code;

export function memberInfo(member: GuildMember): MemberInfo {
    return {
        id: member.id,
        guildId: member.guild.id,
        userName: member.user.username,
        displayName: member.displayName,
        isStaff: member.permissions.has(PermissionFlagsBits.ManageChannels),
        isBot: member.user.bot,
    };
}

export function createGateway(client: BotClient): Gateway {
    const voiceChannel = (guildId: string, channelId: string): VoiceBasedChannel | null => {
        const channel = client.guilds.cache.get(guildId)?.channels.cache.get(channelId);
        return channel?.isVoiceBased() ? channel : null;
    };
    /** The member's voice state, only while they are in `channelId`. */
    const voiceIn = (member: MemberInfo, channelId: string) => {
        const voice = client.guilds.cache.get(member.guildId)?.voiceStates.cache.get(member.id);
        return voice?.channelId === channelId ? voice : null;
    };

    return {
        guildReady: (guildId) => client.guilds.cache.get(guildId)?.available === true,

        async createChannel({ guildId, generatorId, name, copyGenerator }) {
            const guild = client.guilds.cache.get(guildId);
            const generator = voiceChannel(guildId, generatorId);
            if (!guild || !generator) throw new Error(`Generator ${generatorId} is gone`);
            const base = { name, type: ChannelType.GuildVoice as const, parent: generator.parentId };
            if (!copyGenerator) return (await guild.channels.create(base)).id;

            const copied = { ...base, bitrate: generator.bitrate, userLimit: generator.userLimit };
            const me = guild.members.me;
            const permissionOverwrites = generator.permissionOverwrites.cache.map(({ id, type, allow, deny }) => ({
                id,
                type,
                allow,
                deny,
            }));
            // The bot keeps its own access: a private generator would otherwise lock it out of the copy.
            // Only what it has, or Discord refuses the whole list.
            const overwrites = me
                ? [
                      ...permissionOverwrites.filter((o) => o.id !== me.id),
                      {
                          id: me.id,
                          type: OverwriteType.Member,
                          allow: BOT_ACCESS.filter((bit) => me.permissions.has(bit)).reduce((bits, bit) => bits | bit, 0n),
                          deny: 0n,
                      },
                  ]
                : permissionOverwrites;
            try {
                return (await guild.channels.create({ ...copied, permissionOverwrites: overwrites })).id;
            } catch (err) {
                // The bot can't grant a permission it lacks: a channel without them beats no channel.
                if (!hasCode(err, MISSING_PERMISSIONS)) throw err;
                logger.warn(`Could not copy the permissions of generator ${generatorId}, so the channel follows its category.`);
                return (await guild.channels.create(copied)).id;
            }
        },

        async move(member, from, to) {
            const voice = voiceIn(member, from);
            if (!voice) return false;
            return voice.setChannel(to).then(
                () => true,
                () => false,
            );
        },

        async disconnect(member, from) {
            await voiceIn(member, from)
                ?.disconnect()
                .catch((err: unknown) => logger.warn(`Could not disconnect ${member.id}: ${String(err)}`));
        },

        async deleteChannel(guildId, channelId) {
            try {
                await voiceChannel(guildId, channelId)?.delete();
            } catch (err) {
                if (!hasCode(err, UNKNOWN_CHANNEL)) throw err;
            }
        },

        members(guildId, channelId) {
            const channel = voiceChannel(guildId, channelId);
            return channel ? [...channel.members.values()].map(memberInfo) : null;
        },

        async setOwnerPerms(guildId, channelId, { from, to, perms }) {
            const overwrites = voiceChannel(guildId, channelId)?.permissionOverwrites;
            const me = client.guilds.cache.get(guildId)?.members.me;
            if (!overwrites || !me) return;
            const warn = (err: unknown) => logger.warn(`Could not change the owner permissions of ${channelId}: ${String(err)}`);
            const type = { type: OverwriteType.Member };

            const old = from ? overwrites.cache.get(from) : undefined;
            const held = OWNER_CHOICES.filter((perm) => old?.allow.has(PermissionFlagsBits[perm], false));
            if (from && old && held.length) {
                const other = held.reduce((bits, perm) => bits & ~PermissionFlagsBits[perm], old.allow.bitfield) | old.deny.bitfield;
                const taken = Object.fromEntries(held.map((perm) => [perm, null]));
                await (other === 0n ? old.delete() : overwrites.edit(from, taken, type)).catch(warn);
            }
            // Discord refuses the whole change if it has a permission the bot lacks.
            const given = perms.filter((perm) => me.permissions.has(PermissionFlagsBits[perm]));
            if (given.length) await overwrites.edit(to, Object.fromEntries(given.map((perm) => [perm, true])), type).catch(warn);
        },

        lacks(guildId, perms) {
            const me = client.guilds.cache.get(guildId)?.members.me;
            if (!me) return [];
            return perms
                .map((perm) => PermissionFlagsBits[perm])
                .filter((bit) => !me.permissions.has(bit))
                .map(permissionName);
        },

        missingPerms(guildId, generatorId, config) {
            const copyGenerator = flagOn(config, "COPY_GENERATOR");
            const me = client.guilds.cache.get(guildId)?.members.me;
            const generator = voiceChannel(guildId, generatorId);
            if (!me || !generator) return [];
            const have = me.permissionsIn(generator);
            const needed: bigint[] =
                copyGenerator || ownerPerms(config).length ? [...BOT_ACCESS, PermissionFlagsBits.ManageRoles] : [...BOT_ACCESS];
            // A copy can only give the bot what it has in the whole server.
            const has = (bit: bigint) => have.has(bit) && (!copyGenerator || me.permissions.has(bit));
            return needed.filter((bit) => !has(bit)).map(permissionName);
        },
    };
}
