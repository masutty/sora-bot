import { ContainerBuilder, escapeMarkdown, type Guild, MessageFlags, RESTJSONErrorCodes } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import { getMacroChannelByUserId, getUserByDiscordId, getUserById } from "../repository/users.repository";
import { guildLog } from "./guild-log.service";

const logger = new Logger("biomehunt.services.member-left");

/** Members known to be gone and already reported: `guildId:discordUserId`. Lost on restart, which at worst repeats a report once. */
const left = new Set<string>();
const key = (guildId: string, discordUserId: string) => `${guildId}:${discordUserId}`;

/** Their finds count again, and leaving again is reported again. */
export function memberCameBack(guildId: string, discordUserId: string): void {
    left.delete(key(guildId, discordUserId));
}

/** Tells the staff once, in the log channel and in the macro channel itself. Never throws. */
async function report(client: BotClient, guild: Guild, discordUserId: string, channelId: string): Promise<void> {
    if (left.has(key(guild.id, discordUserId))) return;
    left.add(key(guild.id, discordUserId));
    // Discord often can't show a mention of someone who left.
    const name = await client.users.fetch(discordUserId).then(
        (user) => ` (${escapeMarkdown(user.username)})`,
        () => "",
    );
    const who = `<@${discordUserId}>${name}`;
    const next = "Finds posted there don't count unless they come back. Delete the channel if you no longer need it.";
    await guildLog(client, guild.id, {
        kind: "warning",
        title: "👋 A member with a macro channel left",
        body: `${who} left the server. Their channel is <#${channelId}>. ${next}`,
    });
    try {
        const channel = await guild.channels.fetch(channelId);
        if (!channel?.isSendable()) return;
        const text = `${who} left the server. ${next.replace("posted there", "posted here")}`;
        await channel.send({
            flags: MessageFlags.IsComponentsV2,
            components: [new ContainerBuilder().setAccentColor(0xf0b232).addTextDisplayComponents((td) => td.setContent(text))],
            allowedMentions: NO_PINGS,
        });
    } catch (err) {
        logger.warn(`Could not post in the macro channel ${channelId} of a member who left`, { error: String(err) });
    }
}

/** Discord said a member left, was kicked or was banned. */
export async function memberLeft(client: BotClient, guild: Guild, discordUserId: string): Promise<void> {
    const user = await getUserByDiscordId(guild.id, discordUserId);
    const channel = user ? await getMacroChannelByUserId(user.id) : null;
    if (channel) await report(client, guild, discordUserId, channel.channel_id);
}

/**
 * Whether a find must be ignored because its member is no longer in the server. Also reports it: Discord's
 * event doesn't come while the bot is off, nor for a member it hadn't seen.
 */
export async function ignoreIfLeft(client: BotClient, guild: Guild, userId: number, channelId: string): Promise<boolean> {
    const discordUserId = (await getUserById(userId))?.discord_user_id;
    if (!discordUserId || guild.members.cache.has(discordUserId)) return false;
    if (left.has(key(guild.id, discordUserId))) return true;
    const gone = await guild.members.fetch(discordUserId).then(
        () => false,
        // Anything else, like an outage, must not cost a member their finds.
        (err: { code?: unknown }) => err?.code === RESTJSONErrorCodes.UnknownMember,
    );
    if (gone) await report(client, guild, discordUserId, channelId);
    return gone;
}
