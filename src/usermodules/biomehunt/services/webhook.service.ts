import { ChannelType, type Client, RESTJSONErrorCodes, type TextChannel } from "discord.js";
import { decrypt, encrypt } from "@/utils/crypto";
import { Logger } from "@/utils/logging";
import { isFlagEnabled } from "../repository/flags.repository";
import {
    claimWebhookRegeneration,
    getMacroChannelByUserId,
    getUserByDiscordId,
    getUserById,
    registerChannel,
    replaceMacroWebhook,
    setWebhookRegeneratedAt,
} from "../repository/users.repository";
import { settings } from "../settings";
import { BiomeHuntError, type UserRow } from "../types";
import { ensureFlower } from "./flower.service";

const logger = new Logger("biomehunt.services.webhook");

export interface MemberWebhook {
    userId: number;
    guildId: string;
    channelId: string;
    /** `null` when another bot made the webhook: Discord doesn't show its URL. */
    url: string | null;
    /** Someone deleted it in Discord, so the member needs a new one. */
    gone: boolean;
    /** When it can be regenerated again - `null` when it can right now. */
    nextRegenerationAt: Date | null;
}

export interface WebhookDeps {
    getUserByDiscordId: typeof getUserByDiscordId;
    getUserById: typeof getUserById;
    getMacroChannelByUserId: typeof getMacroChannelByUserId;
    claimWebhookRegeneration: typeof claimWebhookRegeneration;
    setWebhookRegeneratedAt: typeof setWebhookRegeneratedAt;
    replaceMacroWebhook: typeof replaceMacroWebhook;
    registerChannel: typeof registerChannel;
    /** Asks Discord, not the cache: the button stays in the DMs of members who left. */
    isMember(guildId: string, discordUserId: string): Promise<boolean>;
    /** Creates the new webhook in the macro channel, dressed like the member's Flower where the server uses them. */
    createWebhook(channelId: string, user: UserRow): Promise<{ id: string; url: string }>;
    /** `false` only when Discord says it was deleted. */
    webhookExists(webhookId: string): Promise<boolean>;
    /** Resolves `false` when the webhook is still there. */
    deleteWebhook(webhookId: string): Promise<boolean>;
    encrypt(text: string): string;
    decrypt(text: string): string;
}

const UNKNOWN_WEBHOOK = 10015;

export function defaultWebhookDeps(client: Client): WebhookDeps {
    return {
        getUserByDiscordId,
        getUserById,
        getMacroChannelByUserId,
        claimWebhookRegeneration,
        setWebhookRegeneratedAt,
        replaceMacroWebhook,
        registerChannel,
        isMember: async (guildId, discordUserId) => {
            const guild = client.guilds.cache.get(guildId);
            if (!guild) return false;
            return guild.members.fetch({ user: discordUserId, force: true }).then(
                () => true,
                (err: { code?: unknown }) => {
                    if (err?.code === RESTJSONErrorCodes.UnknownMember) return false;
                    throw err;
                },
            );
        },
        createWebhook: async (channelId, user) => {
            const channel = await client.channels.fetch(channelId).catch(() => null);
            if (!channel || channel.type !== ChannelType.GuildText) throw new BiomeHuntError("I can't access your macro channel.");
            const webhook = await (channel as TextChannel).createWebhook({ name: "Biome Hunt Tracker" }).catch((err) => {
                logger.error(err instanceof Error ? err : new Error(String(err)));
                throw new BiomeHuntError("I couldn't create a webhook in your channel. Ask the staff to check my permissions.");
            });
            if (user.flower && (await isFlagEnabled(user.guild_id, "EXPERIMENT_WEBHOOK_FLOWERS"))) {
                await ensureFlower(webhook, user.flower, logger);
            }
            return { id: webhook.id, url: webhook.url };
        },
        webhookExists: (webhookId) =>
            client.fetchWebhook(webhookId).then(
                () => true,
                (err: { code?: unknown }) => err?.code !== UNKNOWN_WEBHOOK,
            ),
        deleteWebhook: async (webhookId) => {
            try {
                await (await client.fetchWebhook(webhookId)).delete();
                return true;
            } catch (err) {
                if ((err as { code?: number }).code === UNKNOWN_WEBHOOK) return true;
                logger.error(err instanceof Error ? err : new Error(String(err)), { webhookId });
                return false;
            }
        },
        encrypt,
        decrypt,
    };
}

function nextRegeneration(last: Date | null, now = Date.now()): Date | null {
    if (!last) return null;
    const next = last.getTime() + settings.webhook.regenerationCooldownS * 1000;
    return next > now ? new Date(next) : null;
}

/** The webhook of a member's own macro channel in this server. */
export async function getMemberWebhook(guildId: string, discordUserId: string, deps: WebhookDeps): Promise<MemberWebhook> {
    const user = await deps.getUserByDiscordId(guildId, discordUserId);
    const channel = user ? await deps.getMacroChannelByUserId(user.id) : null;
    if (!user || !channel) throw new BiomeHuntError("You don't have a macro channel yet. Run `/bh setup` to get one.");
    const gone = !(await deps.webhookExists(channel.webhook_id));
    return {
        userId: user.id,
        guildId,
        channelId: channel.channel_id,
        url: channel.webhook_url === null ? null : deps.decrypt(channel.webhook_url),
        gone,
        nextRegenerationAt: gone ? null : nextRegeneration(user.webhook_regenerated_at),
    };
}

/**
 * Replaces a member's webhook with a new one, once per cooldown (a deleted one is replaced at any time). Only the channel's owner may. The
 * old URL stops counting as soon as the new webhook is saved; `oldRemoved` is `false` when Discord
 * refused to delete it, so it can still post in the channel.
 */
export async function regenerateWebhook(
    userId: number,
    requesterDiscordId: string,
    deps: WebhookDeps,
): Promise<MemberWebhook & { oldRemoved: boolean }> {
    const user = await deps.getUserById(userId);
    if (!user || user.discord_user_id !== requesterDiscordId) throw new BiomeHuntError("This webhook isn't yours.");
    const channel = await deps.getMacroChannelByUserId(userId);
    if (!channel) throw new BiomeHuntError("You don't have a macro channel anymore. Run `/bh setup` to get one.");

    if (!(await deps.isMember(user.guild_id, requesterDiscordId))) throw new BiomeHuntError("You're no longer in that server.");

    const gone = !(await deps.webhookExists(channel.webhook_id));
    const claim = gone ? null : await deps.claimWebhookRegeneration(userId, settings.webhook.regenerationCooldownS);
    if (!gone && !claim) throw new BiomeHuntError("You already regenerated your webhook in the last 24 hours.");

    let webhook: { id: string; url: string } | null = null;
    try {
        webhook = await deps.createWebhook(channel.channel_id, user);
        const old = { channelId: channel.channel_id, webhookId: channel.webhook_id };
        if (!(await deps.replaceMacroWebhook(userId, old, webhook.id, deps.encrypt(webhook.url)))) {
            throw new BiomeHuntError("Your macro channel just changed. Run `/webhook` to see its webhook.");
        }
    } catch (err) {
        // Nothing changed for the member, so the attempt doesn't count.
        if (webhook) await deps.deleteWebhook(webhook.id);
        if (claim) await deps.setWebhookRegeneratedAt(userId, claim.previous);
        throw err;
    }

    deps.registerChannel(channel.channel_id, { userId, guildId: user.guild_id, webhookId: webhook.id });
    // Another bot's webhook stays: it isn't ours to delete, and its posts no longer count.
    const oldRemoved = channel.webhook_url === null || (await deps.deleteWebhook(channel.webhook_id));
    logger.info(`Regenerated the webhook of user ${userId} (guild ${user.guild_id}), old one removed: ${oldRemoved}`);

    return {
        userId,
        guildId: user.guild_id,
        channelId: channel.channel_id,
        url: webhook.url,
        gone: false,
        nextRegenerationAt: nextRegeneration(gone ? user.webhook_regenerated_at : new Date()),
        oldRemoved,
    };
}
