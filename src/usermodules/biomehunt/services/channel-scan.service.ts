import { ChannelType, type Collection, type Guild, OverwriteType, PermissionFlagsBits, type TextChannel, type Webhook } from "discord.js";
import { Logger } from "@/utils/logging";
import { inspectMessage } from "../macro-parsers";
import { getGuildMacroChannels, lookupChannel } from "../repository/users.repository";
import { BiomeHuntError } from "../types";

const logger = new Logger("biomehunt.services.channel-scan");

/** Messages read to tell which of a channel's webhooks the macro uses. */
const RECENT_MESSAGES = 50;
/** Discord's limit for one request of members by id. */
const MEMBERS_PER_REQUEST = 100;

export interface ScannedWebhook {
    id: string;
    name: string;
    createdAt: Date;
    /** Only for a webhook this bot or a person made: Discord hides the URL of another bot's. */
    url: string | null;
}

/** What linking needs to know about a channel. */
export interface ScannedChannel {
    channelId: string;
    /** Permissions the bot lacks there. Without them it reads no finds, so the channel can't be linked. */
    missing: string[];
    webhooks: ScannedWebhook[];
    /** The one the macro uses: the only one, or the last to post a macro message. `null` when that can't be told. */
    webhookId: string | null;
    /** The one member with permissions of their own there. `null` for nobody, or for more than one. */
    suggestedMemberId: string | null;
    linkedTo: string | null;
    /** It is linked with a webhook another bot made, which goes away with that bot. */
    linkedForeign: boolean;
}

/** Member -> their macro channel, without the ones that no longer exist. */
export async function macroChannelsByMember(guild: Guild): Promise<Map<string, string>> {
    const rows = await getGuildMacroChannels(guild.id);
    return new Map(rows.filter((r) => guild.channels.cache.has(r.channel_id)).map((r) => [r.discord_user_id, r.channel_id]));
}

/** The permissions the bot lacks to read a macro channel and to handle its webhook. */
export function missingPermissions(guild: Guild, channel: TextChannel): string[] {
    const mine = guild.members.me ? channel.permissionsFor(guild.members.me) : null;
    return [
        ...(mine?.has(PermissionFlagsBits.ViewChannel) ? [] : ["View Channel"]),
        ...(mine?.has(PermissionFlagsBits.ManageWebhooks) ? [] : ["Manage Webhooks"]),
    ];
}

function describeWebhook(webhook: Webhook): ScannedWebhook {
    // `webhook.url` is never empty: without the token it is a link that doesn't work.
    return { id: webhook.id, name: webhook.name ?? "Webhook", createdAt: webhook.createdAt, url: webhook.token ? webhook.url : null };
}

/** The webhook that sent the channel's last macro message, if the bot can read the messages. */
async function lastMacroWebhook(channel: TextChannel, ids: string[]): Promise<string | null> {
    try {
        const recent = await channel.messages.fetch({ limit: RECENT_MESSAGES });
        const found = recent.find((m) => {
            if (!m.webhookId || !ids.includes(m.webhookId)) return false;
            const { parserId } = inspectMessage(m);
            return parserId !== null && parserId !== "unknown";
        });
        return found?.webhookId ?? null;
    } catch {
        return null;
    }
}

async function webhooksOf(guild: Guild, channels: TextChannel[]): Promise<Map<string, ScannedWebhook[]>> {
    const byChannel = new Map<string, ScannedWebhook[]>();
    const add = (found: Collection<string, Webhook>) => {
        for (const webhook of found.values()) {
            if (!webhook.isIncoming()) continue;
            byChannel.set(webhook.channelId, [...(byChannel.get(webhook.channelId) ?? []), describeWebhook(webhook)]);
        }
    };
    // One request for the whole server beats one per channel, but needs the permission server-wide.
    if (channels.length > 1 && guild.members.me?.permissions.has(PermissionFlagsBits.ManageWebhooks)) {
        add(await guild.fetchWebhooks());
        return byChannel;
    }
    for (const channel of channels) add(await channel.fetchWebhooks());
    return byChannel;
}

/** Channel -> members with permissions of their own there. Bots and people who left don't count. */
async function personalMembers(guild: Guild, channels: TextChannel[]): Promise<Map<string, string[]>> {
    const named = new Map(
        channels.map((c) => [
            c.id,
            [...c.permissionOverwrites.cache.values()]
                .filter((o) => o.type === OverwriteType.Member && o.allow.bitfield !== 0n)
                .map((o) => o.id),
        ]),
    );
    const ids = [...new Set([...named.values()].flat())];
    const people = new Set<string>();
    for (let i = 0; i < ids.length; i += MEMBERS_PER_REQUEST) {
        const members = await guild.members.fetch({ user: ids.slice(i, i + MEMBERS_PER_REQUEST) });
        for (const member of members.values()) if (!member.user.bot) people.add(member.id);
    }
    return new Map([...named].map(([channelId, members]) => [channelId, members.filter((id) => people.has(id))]));
}

export async function scanChannels(guild: Guild, channels: TextChannel[]): Promise<ScannedChannel[]> {
    if (!guild.members.me) await guild.members.fetchMe();
    const missing = new Map(channels.map((c) => [c.id, missingPermissions(guild, c)]));
    const usable = channels.filter((c) => missing.get(c.id)?.length === 0);
    const [webhooks, members, links] = await Promise.all([
        webhooksOf(guild, usable),
        personalMembers(guild, channels).catch((err) => {
            // Only the suggestions are lost: every member can still be picked by hand.
            logger.warn("Could not look up the members of the channels", { error: String(err) });
            return new Map<string, string[]>();
        }),
        getGuildMacroChannels(guild.id),
    ]);
    const linkedTo = new Map(links.map((l) => [l.channel_id, l]));

    const scanned: ScannedChannel[] = [];
    for (const channel of channels) {
        const own = webhooks.get(channel.id) ?? [];
        const people = members.get(channel.id) ?? [];
        const linked = linkedTo.get(channel.id) ?? null;
        scanned.push({
            channelId: channel.id,
            missing: missing.get(channel.id) ?? [],
            webhooks: own,
            webhookId:
                own.length > 1 && !linked
                    ? await lastMacroWebhook(
                          channel,
                          own.map((w) => w.id),
                      )
                    : (own[0]?.id ?? null),
            suggestedMemberId: people.length === 1 ? (people[0] ?? null) : null,
            linkedTo: linked?.discord_user_id ?? null,
            linkedForeign: linked?.foreign_webhook ?? false,
        });
    }
    return scanned;
}

/** A category's text channels, in the order Discord shows them. */
export async function scanCategory(guild: Guild, categoryId: string): Promise<ScannedChannel[]> {
    const channels = [...guild.channels.cache.values()]
        .filter((c): c is TextChannel => c.type === ChannelType.GuildText && c.parentId === categoryId)
        .sort((a, b) => a.rawPosition - b.rawPosition);
    return scanChannels(guild, channels);
}

export async function scanChannel(guild: Guild, channelId: string): Promise<ScannedChannel> {
    const channel = guild.channels.cache.get(channelId);
    if (channel?.type !== ChannelType.GuildText) throw new BiomeHuntError("Pick a text channel.");
    // Nothing else is needed to refuse it.
    if (lookupChannel(channelId)) {
        const link = (await getGuildMacroChannels(guild.id)).find((l) => l.channel_id === channelId);
        if (link) {
            return {
                channelId,
                missing: [],
                webhooks: [],
                webhookId: null,
                suggestedMemberId: null,
                linkedTo: link.discord_user_id,
                linkedForeign: link.foreign_webhook,
            };
        }
    }
    const [scanned] = await scanChannels(guild, [channel]);
    if (!scanned) throw new BiomeHuntError("Pick a text channel.");
    return scanned;
}
