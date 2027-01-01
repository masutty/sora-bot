import type { BotClient } from "@/core/bot-client";
import { DEFAULT_BADGES } from "../constants/default-badges";
import * as guilds from "../repository/guilds.repository";
import * as settingsRepo from "../repository/settings.repository";
import * as subscriptions from "../repository/subscriptions.repository";
import { settings } from "../settings";
import { BadgeTrackerError, type GuildBadgeRow, type RobloxBadge } from "../types";
import { parseBadgeInput } from "./badge-input";
import { parseHexColor } from "./color";
import { createRobloxClient, type RobloxClient } from "./roblox.client";

export interface BadgePreview {
    badge: RobloxBadge;
    iconUrl: string | null;
}

export interface TrackerOverview {
    channelId: string | null;
    posting: boolean;
    intervalMinutes: number;
    badges: GuildBadgeRow[];
}

export interface TrackerConfigDeps {
    roblox: RobloxClient;
    now(): Date;
    maxBadges: number;
    /** The servers the bot is in, which are the ones that count for `maxBadges`. */
    guildIds(): string[];
    repo: {
        isBotFull: typeof subscriptions.isBotFull;
        addDefaultBadges: typeof subscriptions.addDefaultBadges;
        getGuildBadges: typeof subscriptions.getGuildBadges;
        countGuildSubscriptions: typeof subscriptions.countGuildSubscriptions;
        addSubscription: typeof subscriptions.addSubscription;
        removeSubscription: typeof subscriptions.removeSubscription;
        setPingRole: typeof subscriptions.setPingRole;
        setCustomDescription: typeof subscriptions.setCustomDescription;
        setAccentColor: typeof subscriptions.setAccentColor;
        getTrackerGuild: typeof guilds.getTrackerGuild;
        setPosting: typeof guilds.setPosting;
        setTrackerChannel: typeof guilds.setTrackerChannel;
        getTrackerSettings: typeof settingsRepo.getTrackerSettings;
        setIntervalMinutes: typeof settingsRepo.setIntervalMinutes;
    };
}

export interface TrackerConfig {
    /** Gives a server its starting badges the first time it uses the tracker. */
    ensureDefaults(guildId: string): Promise<void>;
    previewBadge(guildId: string, rawInput: string): Promise<BadgePreview>;
    trackBadge(guildId: string, preview: BadgePreview, roleId: string | null): Promise<void>;
    removeBadge(guildId: string, rawInput: string): Promise<string>;
    setChannel(guildId: string, channelId: string | null): Promise<void>;
    setPosting(guildId: string, posting: boolean): Promise<void>;
    setPingRole(guildId: string, rawInput: string, roleId: string | null): Promise<string>;
    setDescription(guildId: string, rawInput: string, text: string | null): Promise<string>;
    /** `hex` empty or null resets to the default color. */
    setColor(guildId: string, rawInput: string, hex: string | null): Promise<string>;
    /** For every server, so only bot owners may reach it. */
    setIntervalMinutes(minutes: number): Promise<void>;
    getOverview(guildId: string): Promise<TrackerOverview>;
}

function parseOrThrow(rawInput: string): string {
    const id = parseBadgeInput(rawInput);
    if (id === null) throw new BadgeTrackerError("That isn't a badge ID or a roblox.com/badges link.");
    return id;
}

const alreadyTracked = (name: string) => new BadgeTrackerError(`This server already tracks **${name}**.`);
const guildFull = () => new BadgeTrackerError(`A server can track up to ${settings.limits.perGuild} badges. Remove one to add another.`);
const botFull = () => new BadgeTrackerError("I can't track more new badges right now: all servers together reached my limit.");

export function createTrackerConfig(deps: TrackerConfigDeps): TrackerConfig {
    const { repo } = deps;

    async function findSubscription(guildId: string, id: string): Promise<GuildBadgeRow | undefined> {
        return (await repo.getGuildBadges(guildId)).find((row) => row.badge_id === id);
    }

    async function requireSubscription(guildId: string, rawInput: string): Promise<GuildBadgeRow> {
        const id = parseOrThrow(rawInput);
        const row = await findSubscription(guildId, id);
        if (!row) throw new BadgeTrackerError(`This server doesn't track a badge with ID \`${id}\`.`);
        return row;
    }

    async function assertCanAdd(guildId: string, id: string): Promise<void> {
        const existing = await findSubscription(guildId, id);
        if (existing) throw alreadyTracked(existing.name);
        if ((await repo.countGuildSubscriptions(guildId)) >= settings.limits.perGuild) throw guildFull();
    }

    return {
        ensureDefaults: (guildId) => repo.addDefaultBadges(guildId, DEFAULT_BADGES, settings.limits.perGuild),

        async previewBadge(guildId, rawInput) {
            const id = parseOrThrow(rawInput);
            await assertCanAdd(guildId, id);
            if (await repo.isBotFull(id, deps.guildIds(), deps.maxBadges)) throw botFull();

            const result = await deps.roblox.fetchBadge(id);
            if (result.kind === "not_found") throw new BadgeTrackerError(`There's no badge with ID \`${id}\` on Roblox.`);
            if (result.kind !== "ok") throw new BadgeTrackerError("Roblox didn't answer. Try again in a minute.");

            const iconUrl = (await deps.roblox.fetchIcons([id])).get(id) ?? null;
            return { badge: result.badge, iconUrl };
        },

        async trackBadge(guildId, preview, roleId) {
            const result = await repo.addSubscription({
                guildId,
                badge: preview.badge,
                iconUrl: preview.iconUrl,
                roleId,
                now: deps.now(),
                maxPerGuild: settings.limits.perGuild,
                maxBadges: deps.maxBadges,
                guildIds: deps.guildIds(),
            });
            if (result === "duplicate") throw alreadyTracked(preview.badge.name);
            if (result === "guild_full") throw guildFull();
            if (result === "bot_full") throw botFull();
        },

        async removeBadge(guildId, rawInput) {
            const row = await requireSubscription(guildId, rawInput);
            await repo.removeSubscription(guildId, row.badge_id);
            return row.name;
        },

        async setChannel(guildId, channelId) {
            await repo.setTrackerChannel(guildId, channelId);
        },

        async setPosting(guildId, posting) {
            await repo.setPosting(guildId, posting);
        },

        async setPingRole(guildId, rawInput, roleId) {
            const row = await requireSubscription(guildId, rawInput);
            await repo.setPingRole(guildId, row.badge_id, roleId);
            return row.name;
        },

        async setDescription(guildId, rawInput, text) {
            const row = await requireSubscription(guildId, rawInput);
            const trimmed = text?.trim() ?? "";
            if (trimmed.length > settings.limits.descriptionMax) {
                throw new BadgeTrackerError(`Descriptions can be up to ${settings.limits.descriptionMax} characters.`);
            }
            await repo.setCustomDescription(guildId, row.badge_id, trimmed === "" ? null : trimmed);
            return row.name;
        },

        async setColor(guildId, rawInput, hex) {
            const row = await requireSubscription(guildId, rawInput);
            const trimmed = hex?.trim() ?? "";
            const color = trimmed === "" ? null : parseHexColor(trimmed);
            if (trimmed !== "" && color === null) throw new BadgeTrackerError("Colors are hex codes like `#7CF5FF`.");
            await repo.setAccentColor(guildId, row.badge_id, color);
            return row.name;
        },

        async setIntervalMinutes(minutes) {
            const { minMinutes, maxMinutes } = settings.interval;
            if (!Number.isInteger(minutes) || minutes < minMinutes || minutes > maxMinutes) {
                throw new BadgeTrackerError(`The interval must be between ${minMinutes} and ${maxMinutes} minutes.`);
            }
            await repo.setIntervalMinutes(minutes);
        },

        async getOverview(guildId) {
            const [guild, tracker, rows] = await Promise.all([
                repo.getTrackerGuild(guildId),
                repo.getTrackerSettings(),
                repo.getGuildBadges(guildId),
            ]);
            return { channelId: guild.channel_id, posting: guild.posting, intervalMinutes: tracker.interval_minutes, badges: rows };
        },
    };
}

export function defaultTrackerConfig(client: BotClient): TrackerConfig {
    return createTrackerConfig({
        roblox: createRobloxClient(),
        now: () => new Date(),
        maxBadges: settings.limits.global,
        guildIds: () => [...client.guilds.cache.keys()],
        repo: {
            isBotFull: subscriptions.isBotFull,
            addDefaultBadges: subscriptions.addDefaultBadges,
            getGuildBadges: subscriptions.getGuildBadges,
            countGuildSubscriptions: subscriptions.countGuildSubscriptions,
            addSubscription: subscriptions.addSubscription,
            removeSubscription: subscriptions.removeSubscription,
            setPingRole: subscriptions.setPingRole,
            setCustomDescription: subscriptions.setCustomDescription,
            setAccentColor: subscriptions.setAccentColor,
            getTrackerGuild: guilds.getTrackerGuild,
            setPosting: guilds.setPosting,
            setTrackerChannel: guilds.setTrackerChannel,
            getTrackerSettings: settingsRepo.getTrackerSettings,
            setIntervalMinutes: settingsRepo.setIntervalMinutes,
        },
    });
}
