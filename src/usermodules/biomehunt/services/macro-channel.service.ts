import type { CategoryChannel, Guild, GuildMember, OverwriteResolvable, TextChannel, Webhook } from "discord.js";
import { ChannelType, PermissionFlagsBits, RESTJSONErrorCodes } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { encrypt } from "@/utils/crypto";
import { Logger } from "@/utils/logging";
import { isFlagEnabled } from "../repository/flags.repository";
import { getEnabledCategories, getOrCreateGuildConfig, insertCategory, isGuildReady } from "../repository/guilds.repository";
import {
    createMacroChannel,
    deleteMacroChannelOnly,
    deleteUserCascade,
    ensureUser,
    getMacroChannelByUserId,
    getUserByDiscordId,
    linkMacroChannel,
    lookupChannel,
    markMembersPresent,
    registerChannel,
    setNameBadges,
    setUserFlower,
    unregisterChannelByUserId,
} from "../repository/users.repository";
import type { GuildConfigRow } from "../types";
import { BiomeHuntError } from "../types";
import { webhookDm } from "../views/webhook.view";
import { initialChannelName } from "./channel-name.service";
import { ensureFlower, recordFlowerSafe } from "./flower.service";
import { clearLogDedup, describeDiscordError, guildLog } from "./guild-log.service";
import { createMacroCategory } from "./staff-access.service";
import { createTurns } from "./turns.service";

const logger = new Logger("biomehunt.services.macro-channel");

/** What a member can do in their own macro channel. */
export const MEMBER_ACCESS = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.SendMessages];

export interface MacroChannelResult {
    channelId: string;
    webhookUrl: string;
    /** The DM with the webhook didn't get through. Only for the staff: a member's own setup fails instead. */
    dmFailed: boolean;
    /** The channel this one took the place of. It is still in Discord. */
    replacedChannelId: string | null;
}

/** The bot's macro channel naming convention - a linked channel keeps its own name. */
export function macroChannelName(username: string): string {
    return `・${username
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .slice(0, 80)}`;
}

/** Tells the server's log channel a member's macro channel couldn't be created. */
function logMacroCreateFailure(guild: Guild, memberId: string, err: unknown, permission: string): Promise<void> {
    return guildLog(guild.client as BotClient, guild.id, {
        kind: "warning",
        title: "⚠️ Couldn't create a macro channel",
        body: `For <@${memberId}>: ${describeDiscordError(err, { 50013: `the bot is missing **${permission}**` })}.`,
        dedupKey: "macro-create",
    });
}

/** True only when Discord says the channel doesn't exist: missing from the cache isn't proof. */
export async function isChannelGone(guild: Guild, channelId: string): Promise<boolean> {
    if (guild.channels.cache.has(channelId)) return false;
    return guild.channels.fetch(channelId).then(
        () => false,
        (err: { code?: unknown }) => err?.code === RESTJSONErrorCodes.UnknownChannel,
    );
}

/** Deletes a macro channel in Discord. One that no longer exists is fine; any other failure throws. */
export async function deleteDiscordChannel(client: BotClient, channelId: string): Promise<void> {
    try {
        await (await client.channels.fetch(channelId))?.delete();
    } catch (err) {
        if ((err as { code?: unknown } | null)?.code !== RESTJSONErrorCodes.UnknownChannel) throw err;
    }
}

/** Why `deleteDiscordChannel` failed, for a message. */
export const describeDeleteFailure = (err: unknown) => describeDiscordError(err, { 50013: "I'm missing **Manage Channels** there" });

/** A macro channel deleted by hand counts as an unlink: the member keeps their history and can run `/bh setup` again. */
export async function forgetMacroChannel(channelId: string): Promise<void> {
    const entry = lookupChannel(channelId);
    if (entry) await deleteMacroChannelOnly(entry.userId, channelId);
}

const setupTurns = createTurns();

/**
 * Creates a member's macro channel. `byStaff`: a channel they already have is replaced, and closed DMs don't undo it.
 * One setup at a time per member: two at once would both see no channel and make one each.
 */
export function provisionMacroChannel(
    guild: Guild,
    member: GuildMember,
    opts: { dmUser?: boolean; byStaff?: boolean } = {},
): Promise<MacroChannelResult> {
    return setupTurns(`${guild.id}:${member.id}`, () => provision(guild, member, opts));
}

async function provision(guild: Guild, member: GuildMember, opts: { dmUser?: boolean; byStaff?: boolean }): Promise<MacroChannelResult> {
    const dmUser = opts.dmUser ?? true;

    const { ready } = await isGuildReady(guild.id);
    if (!ready) {
        throw new BiomeHuntError(
            "It seems that this server is not fully configured yet! Please contact an administrator for more information.",
        );
    }

    let replacedChannelId: string | null = null;
    const isNew = !(await getUserByDiscordId(guild.id, member.id));
    const user = await ensureUser(guild.id, member.id);
    // They are here: in case the bot didn't see them come back.
    await markMembersPresent(guild.id, [member.id]);
    const existingChannel = await getMacroChannelByUserId(user.id);
    if (existingChannel && (await isChannelGone(guild, existingChannel.channel_id))) {
        // Deleted by hand while the bot was off: nothing is left to reset.
        await deleteMacroChannelOnly(user.id);
    } else if (existingChannel && !opts.byStaff) {
        throw new BiomeHuntError(
            `You already have a macro channel: <#${existingChannel.channel_id}>. Run \`/webhook\` to see its webhook or get a new one.`,
        );
    } else if (existingChannel) replacedChannelId = existingChannel.channel_id;

    const guildConfig = await getOrCreateGuildConfig(guild.id);
    const category = await findOrCreateCategory(guild, guildConfig, member.id);

    const { name, badges } = await initialChannelName(
        await isFlagEnabled(guild.id, "RARE_COUNT_IN_CHANNEL_NAME"),
        user.id,
        member.user.username,
    );

    let channel: TextChannel;
    try {
        channel = await guild.channels.create({
            name,
            type: ChannelType.GuildText,
            parent: category.id,
            permissionOverwrites: buildMacroChannelOverwrites(category, member),
        });
    } catch (err) {
        await logMacroCreateFailure(guild, member.id, err, "Manage Channels");
        throw err;
    }

    let webhook: Webhook;
    try {
        webhook = await channel.createWebhook({ name: "Biome Hunt Tracker" });
    } catch (err) {
        await channel.delete().catch(() => {});
        logger.error(err instanceof Error ? err : new Error(String(err)));
        await logMacroCreateFailure(guild, member.id, err, "Manage Webhooks");
        throw new BiomeHuntError("Failed to create a webhook for your channel. Please try again.");
    }

    const flowersEnabled = await isFlagEnabled(guild.id, "EXPERIMENT_WEBHOOK_FLOWERS");
    const flower = flowersEnabled ? await ensureFlower(webhook, user.flower, logger) : null;
    if (flower && !user.flower) {
        await setUserFlower(user.id, flower);
        await recordFlowerSafe(user.id, flower, logger);
    }

    try {
        const save = replacedChannelId ? linkMacroChannel : createMacroChannel;
        await save(user.id, channel.id, webhook.id, encrypt(webhook.url));
        if (badges) await setNameBadges(user.id, badges);
    } catch (err) {
        await webhook.delete().catch(() => {});
        await channel.delete().catch(() => {});
        throw err;
    }

    let dmFailed = false;
    const reason = replacedChannelId ? "moved" : opts.byStaff ? "created" : "setup";
    if (dmUser) {
        try {
            await member.send(webhookDm(reason, guild, { userId: user.id, channelId: channel.id, url: webhook.url }));
        } catch {
            dmFailed = true;
        }
        if (dmFailed && !opts.byStaff) {
            // Only a member who just joined is removed: anyone else keeps their history.
            if (isNew) await deleteUserCascade(user.id);
            else await deleteMacroChannelOnly(user.id);
            await webhook.delete().catch(() => {});
            await channel.delete().catch(() => {});
            throw new BiomeHuntError(
                "I couldn't send you a DM. Please enable direct messages from server members and try `/bh setup` again.",
            );
        }
    }

    unregisterChannelByUserId(user.id);
    registerChannel(channel.id, { userId: user.id, guildId: guild.id, webhookId: webhook.id });
    clearLogDedup(guild.id, "macro-create");
    return { channelId: channel.id, webhookUrl: webhook.url, dmFailed, replacedChannelId };
}

/**
 * Clones the category's own permission overwrites onto the new macro channel - so admins
 * control macro channel visibility entirely by configuring the category, the same way any
 * other Discord channel under it works - then layers the owner's access on top. Discord
 * doesn't auto-sync a freshly created channel to its parent's permissions (that only happens
 * via the "Sync Permissions" UI action), so this has to be done explicitly.
 */
function buildMacroChannelOverwrites(category: CategoryChannel, member: GuildMember): OverwriteResolvable[] {
    const cloned: OverwriteResolvable[] = category.permissionOverwrites.cache
        .filter((overwrite) => overwrite.id !== member.id)
        .map((overwrite) => ({ id: overwrite.id, type: overwrite.type, allow: overwrite.allow.bitfield, deny: overwrite.deny.bitfield }));

    return [
        ...cloned,
        {
            id: member.id,
            allow: MEMBER_ACCESS,
        },
    ];
}

async function findOrCreateCategory(guild: Guild, guildConfig: GuildConfigRow, memberId: string): Promise<CategoryChannel> {
    const enabled = await getEnabledCategories(guild.id);

    const categories = enabled
        .map((cat) => guild.channels.cache.get(cat.discord_category_id))
        .filter((c): c is CategoryChannel => c?.type === ChannelType.GuildCategory);
    // A bot that was removed and invited again lost its own permissions in the private channels it made.
    const me = guild.members.me ?? (await guild.members.fetchMe());
    const usable = (c: CategoryChannel) => c.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels]);
    const withSpace = categories.filter((c) => c.children.cache.size < 50);
    const free = withSpace.find(usable);
    if (free) return free;

    if (withSpace.length > 0 && !guildConfig.auto_create_categories) {
        await guildLog(guild.client as BotClient, guild.id, {
            kind: "warning",
            title: "⚠️ Couldn't create a macro channel",
            body: `For <@${memberId}>: give the bot **View Channel** and **Manage Channels** in ${withSpace.map((c) => `<#${c.id}>`).join(" ")}, or pick another category in \`/admin settings\`.`,
            dedupKey: "macro-create",
        });
        throw new BiomeHuntError("I can't create channels in this server's macro category. Please contact an administrator.");
    }

    if (!guildConfig.auto_create_categories) {
        throw new BiomeHuntError("There's no space available for a new macro channel right now. Please contact an administrator.");
    }

    try {
        // Older categories made here were visible to everyone: copy a hidden one if there is any. A copy of
        // one the bot can't use would lock it out of the new one too.
        const sources = categories.filter(usable);
        const hidden = sources.find((c) => c.permissionOverwrites.cache.get(guild.id)?.deny.has(PermissionFlagsBits.ViewChannel));
        const category = await createMacroCategory(guild, "Biome Hunting Macros", hidden ?? sources.at(-1));
        await insertCategory(guild.id, category.id);
        return category;
    } catch (err) {
        await logMacroCreateFailure(guild, memberId, err, "Manage Channels");
        throw err;
    }
}
