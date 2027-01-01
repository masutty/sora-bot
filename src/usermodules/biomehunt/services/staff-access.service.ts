import {
    type CategoryChannel,
    ChannelType,
    type Guild,
    type GuildChannel,
    type GuildMember,
    type NonThreadGuildBasedChannel,
    type OverwriteData,
    OverwriteType,
    PermissionFlagsBits as P,
} from "discord.js";
import { Logger } from "@/utils/logging";
import { getEnabledCategories, getOrCreateGuildConfig, markStaffAccess } from "../repository/guilds.repository";
import { getNetworkGuild } from "../repository/network.repository";
import { lookupChannel } from "../repository/users.repository";
import { getStaffRoles } from "./staff.service";

const logger = new Logger("biomehunt.services.staff-access");

/** What a staff role gets in the private channels the bot makes. */
const STAFF_BITS = [P.ViewChannel, P.ReadMessageHistory];
/** What the bot gives itself in them. Also how it knows them again, see `madeByBot`. */
const BOT_BITS = {
    category: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.ManageChannels, P.ManageWebhooks],
    log: [P.ViewChannel, P.SendMessages, P.EmbedLinks],
    // Mention Everyone lets the ping reach a role nobody else may mention.
    alerts: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.MentionEveryone],
};
export type PrivateKind = keyof typeof BOT_BITS;

const sum = (bits: bigint[]) => bits.reduce((all, bit) => all | bit, 0n);
const staffIds = (guildId: string) => {
    const { admin, mod } = getStaffRoles(guildId);
    return [...new Set([...admin, ...mod])];
};

/** Hidden from everyone but the bot and the staff roles. The bot may only grant what it has itself. */
function privateOverwrites(guild: Guild, me: GuildMember, kind: PrivateKind): OverwriteData[] {
    const mine = (bits: bigint[]) => bits.filter((bit) => me.permissions.has(bit));
    return [
        { id: guild.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
        { id: me.id, type: OverwriteType.Member, allow: mine(BOT_BITS[kind]) },
        ...staffIds(guild.id)
            .filter((id) => guild.roles.cache.has(id))
            .map((id) => ({ id, type: OverwriteType.Role, allow: mine(STAFF_BITS) })),
    ];
}

const fetchMe = async (guild: Guild) => guild.members.me ?? (await guild.members.fetchMe());

/**
 * A category for macro channels, which copy its permissions. `like` copies another category's
 * permissions; without it only the bot, the staff roles and each channel's own member can see it.
 */
export async function createMacroCategory(guild: Guild, name = "Macro channels", like?: CategoryChannel): Promise<CategoryChannel> {
    const permissionOverwrites = like
        ? like.permissionOverwrites.cache.map((o) => ({ id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield }))
        : privateOverwrites(guild, await fetchMe(guild), "category");
    return guild.channels.create({ name, type: ChannelType.GuildCategory, permissionOverwrites });
}

export async function createLogChannel(guild: Guild): Promise<string> {
    const permissionOverwrites = privateOverwrites(guild, await fetchMe(guild), "log");
    return (await guild.channels.create({ name: "bot-logs", type: ChannelType.GuildText, permissionOverwrites })).id;
}

/** The private channel the Network warns staff in. Its role sees it even though it is not one of the bot's staff roles. */
export async function createAlertsChannel(guild: Guild, roleId: string | null): Promise<GuildChannel> {
    const me = await fetchMe(guild);
    const overwrites = privateOverwrites(guild, me, "alerts");
    if (roleId && guild.roles.cache.has(roleId) && !overwrites.some((o) => o.id === roleId)) {
        overwrites.push({ id: roleId, type: OverwriteType.Role, allow: STAFF_BITS.filter((bit) => me.permissions.has(bit)) });
    }
    return guild.channels.create({ name: "network-alerts", type: ChannelType.GuildText, permissionOverwrites: overwrites });
}

/** Lets the alerts role see an alerts channel the bot made. A channel an admin set up is left as it is. */
export async function letSeeAlerts(guild: Guild, channelId: string, roleId: string): Promise<void> {
    const channel = guild.channels.cache.get(channelId);
    if (!channel || channel.isThread() || !madeByBot(channel, guild.client.user.id, "alerts")) return;
    if (channel.permissionOverwrites.cache.has(roleId)) return;
    await channel.permissionOverwrites.edit(roleId, { ViewChannel: true, ReadMessageHistory: true }, { type: OverwriteType.Role });
}

/** Takes an alerts channel the bot made back from a role that is no longer the alerts role. Staff roles and admins' edits stay. */
export async function dropAlertsRole(guild: Guild, channelId: string, roleId: string): Promise<void> {
    const channel = guild.channels.cache.get(channelId);
    if (!channel || channel.isThread() || !madeByBot(channel, guild.client.user.id, "alerts")) return;
    const current = channel.permissionOverwrites.cache.get(roleId);
    if (staffIds(guild.id).includes(roleId) || current?.allow.bitfield !== sum(STAFF_BITS) || current.deny.bitfield !== 0n) return;
    await channel.permissionOverwrites.delete(roleId);
}

/** What a channel everyone reads and only the bot posts in denies them. The bot may only deny what it holds. */
export function readOnlyDeny(me: GuildMember): bigint[] {
    const threads = [P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads];
    return [P.SendMessages, ...threads.filter((bit) => me.permissions.has(bit))];
}

/** Whether this still has the permissions the bot made it with. A channel an admin set up is theirs: the bot leaves it alone. */
function madeByBot(channel: NonThreadGuildBasedChannel, botId: string, kind: PrivateKind): boolean {
    const everyone = channel.permissionOverwrites.cache.get(channel.guild.id);
    const bot = channel.permissionOverwrites.cache.get(botId);
    if (!bot || everyone?.deny.bitfield !== P.ViewChannel) return false;
    const allowed = bot.allow.bitfield;
    const all = sum(BOT_BITS[kind]);
    if (kind === "log") return allowed === all;
    if (kind === "alerts") return (allowed & ~all) === 0n && bot.allow.has(BOT_BITS.log, false);
    // Made while the bot lacked some of its permissions, a category has fewer. Manage Channels it always has.
    return (allowed & ~all) === 0n && bot.allow.has([P.ViewChannel, P.ManageChannels], false);
}

/** Brings one channel in line with the staff roles as they are now. A role an admin already set there keeps its permissions. */
async function syncChannel(channel: NonThreadGuildBasedChannel, removed: string[]): Promise<void> {
    const staff = staffIds(channel.guild.id);
    const overwrites = channel.permissionOverwrites;
    for (const id of staff) {
        if (overwrites.cache.has(id) || !channel.guild.roles.cache.has(id)) continue;
        await overwrites.edit(id, { ViewChannel: true, ReadMessageHistory: true }, { type: OverwriteType.Role });
    }
    for (const id of removed) {
        const current = overwrites.cache.get(id);
        // Anything but exactly what the bot gives was changed by an admin.
        if (staff.includes(id) || current?.allow.bitfield !== sum(STAFF_BITS) || current.deny.bitfield !== 0n) continue;
        await overwrites.delete(id);
    }
}

export interface StaffAccessDeps {
    categoryIds(guildId: string): Promise<string[]>;
    logChannelId(guildId: string): Promise<string | null>;
    /** The Network's alerts channel and the role it pings. */
    alerts(guildId: string): Promise<{ channelId: string | null; roleId: string | null }>;
    isMacroChannel(channelId: string): boolean;
    /** Remembers whether every channel worked. */
    mark(guildId: string, done: boolean): Promise<void>;
}

const defaultDeps: StaffAccessDeps = {
    categoryIds: async (guildId) => (await getEnabledCategories(guildId)).map((c) => c.discord_category_id),
    logChannelId: async (guildId) => (await getOrCreateGuildConfig(guildId)).log_channel_id,
    alerts: async (guildId) => {
        const row = await getNetworkGuild(guildId);
        return { channelId: row?.staff_channel_id ?? null, roleId: row?.staff_role_id ?? null };
    },
    isMacroChannel: (channelId) => lookupChannel(channelId) !== null,
    mark: markStaffAccess,
};

/**
 * Lets the staff roles see the private channels the bot made, and takes it back from `removed`.
 * Resolves with the channels that failed, once the categories, the log and the alerts channels are done. The
 * macro channels can be hundreds, so they go on in the background, as `rest`.
 */
export async function syncStaffAccess(
    guild: Guild,
    removed: string[] = [],
    deps: StaffAccessDeps = defaultDeps,
): Promise<{ failed: string[]; rest: Promise<void> }> {
    const botId = guild.client.user.id;
    const [categoryIds, logId, alerts] = await Promise.all([
        deps.categoryIds(guild.id),
        deps.logChannelId(guild.id),
        deps.alerts(guild.id),
    ]);
    const categories = categoryIds
        .map((id) => guild.channels.cache.get(id))
        .filter((c): c is CategoryChannel => c?.type === ChannelType.GuildCategory && madeByBot(c, botId, "category"));
    const log = logId ? guild.channels.cache.get(logId) : undefined;
    const alertsChannel = alerts.channelId ? guild.channels.cache.get(alerts.channelId) : undefined;

    const failed: string[] = [];
    const sync = async (channel: NonThreadGuildBasedChannel) => {
        try {
            // The alerts role keeps its channel even once it stops being a staff role.
            await syncChannel(channel, channel.id === alerts.channelId ? removed.filter((id) => id !== alerts.roleId) : removed);
        } catch (err) {
            failed.push(channel.id);
            logger.warn(`Could not update staff access in ${channel.id}`, { error: err instanceof Error ? err.message : String(err) });
        }
    };
    const macros = categories.flatMap((c) => [...c.children.cache.values()].filter((child) => deps.isMacroChannel(child.id)));
    for (const category of categories) await sync(category);
    if (log && !log.isThread() && madeByBot(log, botId, "log")) await sync(log);
    if (alertsChannel && alertsChannel !== log && !alertsChannel.isThread() && madeByBot(alertsChannel, botId, "alerts")) {
        await sync(alertsChannel);
    }

    const rest = async () => {
        // The bot can't edit permissions at all: don't repeat that for every channel.
        if (failed.length === 0) for (const channel of macros) await sync(channel);
        await deps.mark(guild.id, failed.length === 0);
    };
    return { failed: [...failed], rest: rest().catch((err) => logger.error(err instanceof Error ? err : new Error(String(err)))) };
}
