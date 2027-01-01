import { ContainerBuilder, escapeMarkdown, type Guild, MessageFlags, RESTJSONErrorCodes } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import {
    getMacroChannelByUserId,
    getUserByDiscordId,
    getUserById,
    getUsersForGuild,
    LEFT_AT_UNKNOWN,
    markMembersLeft,
    markMembersPresent,
} from "../repository/users.repository";
import { guildLog } from "./guild-log.service";

const logger = new Logger("biomehunt.services.member-left");

/** Members known to be gone and already reported: `guildId:discordUserId`. Lost on restart, which at worst repeats a report once. */
const left = new Set<string>();
/** When Discord last said so. A return the bot wasn't told about is found by asking again after a while. */
const askedAt = new Map<string, number>();
const ASK_AGAIN_MS = 10 * 60_000;
const key = (guildId: string, discordUserId: string) => `${guildId}:${discordUserId}`;

/** Per server with a boot check running: who Discord spoke about since it began. The check's answer for them is old. */
const scans = new Map<string, Set<string>>();

/** Their finds count again, and leaving again is reported again. */
export function memberCameBack(guildId: string, discordUserId: string): void {
    scans.get(guildId)?.add(discordUserId);
    left.delete(key(guildId, discordUserId));
    askedAt.delete(key(guildId, discordUserId));
}

/** Tells the staff once, in the log channel and in the macro channel itself. Never throws. */
async function report(client: BotClient, guild: Guild, discordUserId: string, channelId: string): Promise<void> {
    if (left.has(key(guild.id, discordUserId))) return;
    left.add(key(guild.id, discordUserId));
    // Discord often can't show a mention of someone who left.
    const name = await client.users.fetch(discordUserId).then(
        (user) => escapeMarkdown(user.username),
        () => "A member",
    );
    const title = `👋 ${name} left the server`;
    await guildLog(client, guild.id, {
        kind: "warning",
        title,
        body: `Their macro in <#${channelId}> no longer counts. You can delete the channel, or keep it in case they come back.`,
    });
    try {
        const channel = await guild.channels.fetch(channelId);
        if (!channel?.isSendable()) return;
        const text = `**${title}**\nTheir macro no longer counts. You can delete this channel, or keep it in case they come back.`;
        await channel.send({
            flags: MessageFlags.IsComponentsV2,
            components: [new ContainerBuilder().setAccentColor(0xf0b232).addTextDisplayComponents((td) => td.setContent(text))],
            allowedMentions: NO_PINGS,
        });
    } catch (err) {
        logger.warn(`Could not post in the macro channel ${channelId} of a member who left`, { error: String(err) });
    }
}

/** A failed write is caught up at the next boot, so it never stops what comes after. */
async function markLeft(guildId: string, discordUserId: string, at: Date): Promise<void> {
    scans.get(guildId)?.add(discordUserId);
    await markMembersLeft(guildId, [discordUserId], at).catch((err) =>
        logger.warn("Could not mark a member as gone", { guild: guildId, error: String(err) }),
    );
}

/** The most user ids Discord takes in one member request. */
const FETCH_CHUNK = 100;

/**
 * Marks who left and who came back while the bot was off. The member cache is incomplete, so Discord is
 * asked for every profile, and each answer is written as it comes. A failed request stops the check there.
 */
export async function reconcileMembers(guild: Guild): Promise<void> {
    const heard = new Set<string>();
    scans.set(guild.id, heard);
    try {
        const ids = (await getUsersForGuild(guild.id)).map((u) => u.discord_user_id);
        for (let i = 0; i < ids.length; i += FETCH_CHUNK) {
            const chunk = ids.slice(i, i + FETCH_CHUNK);
            const found = await guild.members.fetch({ user: chunk });
            const unheard = chunk.filter((id) => !heard.has(id));
            await markMembersLeft(
                guild.id,
                unheard.filter((id) => !found.has(id)),
                LEFT_AT_UNKNOWN,
            );
            await markMembersPresent(
                guild.id,
                unheard.filter((id) => found.has(id)),
            );
        }
    } finally {
        if (scans.get(guild.id) === heard) scans.delete(guild.id);
    }
}

/** Discord said a member left, was kicked or was banned. */
export async function memberLeft(client: BotClient, guild: Guild, discordUserId: string): Promise<void> {
    await markLeft(guild.id, discordUserId, new Date());
    const user = await getUserByDiscordId(guild.id, discordUserId);
    const channel = user ? await getMacroChannelByUserId(user.id) : null;
    if (channel) await report(client, guild, discordUserId, channel.channel_id);
}

/**
 * Whether a find must be ignored because its member is no longer in the server. Also reports it: Discord's
 * event doesn't come while the bot is off, nor for a member it hadn't seen.
 */
export async function ignoreIfLeft(client: BotClient, guild: Guild, userId: number, channelId: string): Promise<boolean> {
    const user = await getUserById(userId);
    if (!user) return false;
    const discordUserId = user.discord_user_id;
    /** They are here, so a mark that says otherwise is wrong: it would hide them from counts and lists. */
    const present = async () => {
        memberCameBack(guild.id, discordUserId);
        if (!user.left_at) return;
        await markMembersPresent(guild.id, [discordUserId]).catch((err) =>
            logger.warn("Could not mark a member as present", { guild: guild.id, error: String(err) }),
        );
    };
    if (guild.members.cache.has(discordUserId)) {
        await present();
        return false;
    }
    const asked = askedAt.get(key(guild.id, discordUserId));
    if (asked !== undefined && Date.now() - asked < ASK_AGAIN_MS) return true;
    const gone = await guild.members.fetch(discordUserId).then(
        async () => {
            await present();
            return false;
        },
        // Anything else, like an outage, must not cost a member their finds.
        (err: { code?: unknown }) => err?.code === RESTJSONErrorCodes.UnknownMember,
    );
    if (gone) {
        askedAt.set(key(guild.id, discordUserId), Date.now());
        await markLeft(guild.id, discordUserId, LEFT_AT_UNKNOWN);
        await report(client, guild, discordUserId, channelId);
    }
    return gone;
}
