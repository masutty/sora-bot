import type { Guild, GuildMember } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { transaction } from "@/database/connection";
import { formatBiomeName, getBiomeMeta } from "../constants/biomes.constants";
import {
    deleteEvents,
    deleteSessionsByIds,
    getBiomeCountForUser,
    insertManualBiomeEvents,
    lockNewestFinds,
} from "../repository/activity.repository";
import { getGuildBadgeRoles } from "../repository/badges.repository";
import { lockRewards } from "../repository/rewards.repository";
import { enqueueRoleJob } from "../repository/role-jobs.repository";
import {
    deleteMacroChannelOnly,
    deleteUserCascade,
    getMacroChannelByUserId,
    getUserByDiscordId,
    getUserById,
    wipeUserProgress,
} from "../repository/users.repository";
import { BiomeHuntError } from "../types";
import { revertBiomeRewards } from "./biome-reward.service";
import { deleteDiscordChannel, describeDeleteFailure, provisionMacroChannel } from "./macro-channel.service";

/** Upper bound for `incrementMemberBiome` - guards against a typo'd amount flooding the events table. */
const MAX_MANUAL_FINDS = 1000;

/** Before the data, so that when Discord refuses the link is still there to try again. */
async function deleteChannelFirst(client: BotClient, userId: number): Promise<boolean> {
    const link = await getMacroChannelByUserId(userId);
    if (!link) return false;
    try {
        await deleteDiscordChannel(client, link.channel_id);
    } catch (err) {
        throw new BiomeHuntError(
            `I couldn't delete <#${link.channel_id}>: ${describeDeleteFailure(err)}. Nothing was changed. Delete the channel yourself or fix my permissions, then try again.`,
        );
    }
    return true;
}

/**
 * Starts clean: creates a new channel+webhook, then deletes the macro channel the member already had
 * (history/badges/quota status are untouched). When creating it fails they keep the old one. Same as the member
 * running `/bh setup` themselves, with an optional DM. `linkChannel` is for a channel that already exists.
 */
export async function forceSetupMember(client: BotClient, guild: Guild, member: GuildMember, dmUser: boolean): Promise<string> {
    const result = await provisionMacroChannel(guild, member, { dmUser, byStaff: true });
    const old = result.replacedChannelId;
    const kept = old
        ? await deleteDiscordChannel(client, old).then(
              () => "",
              () => `\n⚠️ I couldn't delete <#${old}>.`,
          )
        : "";
    const done = `Setup complete for <@${member.id}>. Channel: <#${result.channelId}>`;
    if (dmUser && !result.dmFailed) return `${done}\nTheir webhook URL was sent to their DMs.${kept}`;
    const why = result.dmFailed ? "I couldn't DM them. " : "";
    return `${done}\n${why}They can get their webhook with \`/webhook\`, or you can send it to them:\n${result.webhookUrl}${kept}`;
}

/** Full wipe: channel, webhook, sessions, badges, quota status - everything. The user can /bh setup again as if brand new. */
export async function deleteMemberEverything(client: BotClient, guildId: string, discordUserId: string): Promise<string> {
    const user = await getUserByDiscordId(guildId, discordUserId);
    if (!user) throw new BiomeHuntError("That user has no data to delete.");

    await deleteChannelFirst(client, user.id);
    await deleteUserCascade(user.id);
    return `<@${discordUserId}>'s data has been fully wiped. They can run \`/bh setup\` again.`;
}

/** Like `unlinkMember`, but the channel and its webhook stay in Discord: for a channel linked to the wrong person. */
export async function unlinkChannel(guildId: string, discordUserId: string): Promise<void> {
    const user = await getUserByDiscordId(guildId, discordUserId);
    if (!user || !(await deleteMacroChannelOnly(user.id))) throw new BiomeHuntError("That user doesn't have a macro channel.");
}

/** Removes only the macro channel/webhook - all history, badges, and quota status stay untouched. */
export async function unlinkMember(client: BotClient, guildId: string, discordUserId: string): Promise<void> {
    const user = await getUserByDiscordId(guildId, discordUserId);
    if (!user) throw new BiomeHuntError("That user has no data.");

    if (!(await deleteChannelFirst(client, user.id))) throw new BiomeHuntError("That user doesn't have a macro channel.");
    await deleteMacroChannelOnly(user.id);
}

export interface ResetTotals {
    sessions: number;
    finds: number;
    badges: number;
    seeds: number;
    xp: number;
}

/**
 * Erases a member's progress: biome finds (and their rewards), sessions, badges, quota status,
 * Seeds and XP. The macro channel and Flower stay, and it works for members with no channel.
 * Held badge and quota roles are queued for removal in the same transaction.
 */
export async function resetMemberProgress(
    guildId: string,
    discordUserId: string,
    run: typeof transaction = transaction,
): Promise<ResetTotals> {
    const user = await getUserByDiscordId(guildId, discordUserId);
    if (!user) throw new BiomeHuntError("That user has no data.");

    const badgeRoles = new Map((await getGuildBadgeRoles(guildId)).map((r) => [r.badge, r.role_id]));
    return run(async (db) => {
        const wiped = await wipeUserProgress(db, user.id);
        const roleIds = new Set<string>(wiped.quotaRoleIds);
        for (const badge of wiped.badges) {
            const roleId = badgeRoles.get(badge);
            if (roleId) roleIds.add(roleId);
        }
        for (const roleId of roleIds) await enqueueRoleJob(guildId, user.id, roleId, "remove", undefined, db);
        return { sessions: wiped.sessions, finds: wiped.finds, badges: wiped.badges.length, seeds: wiped.seeds, xp: wiped.xp };
    });
}

/** Deletes the given sessions of one member. Ids that belong to someone else are ignored. */
export async function deleteSessions(userId: number, ids: number[]): Promise<number> {
    return deleteSessionsByIds(userId, ids);
}

/** Sets a member's recorded finds of a biome to `count`, adding or removing the difference. */
export async function setBiomeCount(userId: number, biome: string, count: number): Promise<void> {
    if (!Number.isInteger(count) || count < 0) throw new BiomeHuntError("Count must be a whole number, zero or more.");
    const user = await getUserById(userId);
    if (!user) throw new BiomeHuntError("That user has no profile yet.");
    const current = await getBiomeCountForUser(userId, biome);
    if (count > current) await incrementMemberBiome(user.guild_id, user.discord_user_id, biome, count - current);
    else if (count < current) await removeNewestFinds(userId, biome, current - count);
}

/** Removes a member's newest finds of a biome with the Seeds and XP they gave. Badges stay: an admin takes those on the Badges tab. */
async function removeNewestFinds(userId: number, biome: string, amount: number, run: typeof transaction = transaction): Promise<void> {
    await run(async (db) => {
        await lockRewards(db, userId);
        const ids = await lockNewestFinds(db, userId, biome, amount);
        await revertBiomeRewards(userId, ids, db);
        await deleteEvents(db, ids);
    });
}

/** Records `amount` finds of a biome on a user's profile. A plain record only - no Seeds/XP/badge is granted. */
async function incrementMemberBiome(guildId: string, discordUserId: string, biome: string, amount: number): Promise<string> {
    if (amount <= 0) throw new BiomeHuntError("Amount must be greater than zero.");
    if (amount > MAX_MANUAL_FINDS) throw new BiomeHuntError(`Amount can't be more than ${MAX_MANUAL_FINDS}.`);
    if (!getBiomeMeta(biome)) throw new BiomeHuntError(`Unknown biome: ${biome}`);
    const user = await getUserByDiscordId(guildId, discordUserId);
    if (!user) throw new BiomeHuntError("That user has no profile yet.");

    const addedIds = await insertManualBiomeEvents(user.id, biome, amount);
    return `Added ${addedIds.length} recorded find(s) of ${formatBiomeName(biome)} for <@${discordUserId}>.`;
}
