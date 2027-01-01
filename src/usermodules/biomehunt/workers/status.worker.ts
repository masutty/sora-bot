import { Status } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { getPoolStats } from "@/database/connection";
import { defineWorker } from "@/define";
import { createFairRunner } from "@/utils/fair-runner";
import { Logger } from "@/utils/logging";
import { grantUserBadge } from "../repository/badges.repository";
import { isFlagEnabled } from "../repository/flags.repository";
import { getOrCreateGuildConfig } from "../repository/guilds.repository";
import {
    beatStatusHeart,
    checkAutoDelete,
    deleteMacroChannelOnly,
    deleteUserCascade,
    getUsersForStatusSweep,
    resetActivityState,
} from "../repository/users.repository";
import { effectiveLastActivity, reportSessionEnd, transitionUser } from "../services/activity.service";
import { defaultAutoDeleteNoticeDeps, notifyAutoDelete } from "../services/auto-delete-notice.service";
import { clearLogDedup, guildLog } from "../services/guild-log.service";
import { deleteDiscordChannel, describeDeleteFailure } from "../services/macro-channel.service";
import { defaultPauseDeps, expireDueTimedPauses, onSessionEnded } from "../services/pause.service";
import { evaluateRollingRewards, runFixedRewardSweep } from "../services/quota.service";
import { settings } from "../settings";
import type { ActivityStatus, GuildConfigRow, UserRow } from "../types";

const logger = new Logger("biomehunt.workers.status");

const rewardRunner = createFairRunner(settings.queues.dailyRewards);
const pauseRunner = createFairRunner(settings.queues.pauses);
const memberRunner = createFairRunner(settings.queues.status);

/** True once a member has been inactive for the full delete delay, counted from the end of their last session. */
export function shouldAutoDelete(secondsSinceSessionEnd: number, inactiveS: number, deleteAfterS: number): boolean {
    return secondsSinceSessionEnd > inactiveS + deleteAfterS;
}

/** Caps the time since the session end at the time since the auto-delete clock restarted (end of a forced pause). */
export function secondsSinceAutoDeleteClock(secondsSinceSessionEnd: number, clockFrom: Date | null, now: number): number {
    if (!clockFrom) return secondsSinceSessionEnd;
    return Math.min(secondsSinceSessionEnd, (now - clockFrom.getTime()) / 1000);
}

/** Idle and inactive thresholds count from the end of the session: last activity plus the session gap. */
export function resolveStatus(
    secondsSinceLastActivity: number,
    sessionGapS: number,
    idleThresholdS: number,
    inactiveThresholdS: number,
): ActivityStatus {
    const secondsSinceSessionEnd = secondsSinceLastActivity - sessionGapS;
    if (secondsSinceSessionEnd < idleThresholdS) return "active";
    if (secondsSinceSessionEnd < inactiveThresholdS) return "idle";
    return "inactive";
}

/** Macro channel id -> when to try again after Discord refused to delete it. In memory: a restart tries once more. */
const retryAt = new Map<string, number>();

/**
 * Deletes an inactive member's macro channel, and their profile when the server wants that. The channel goes first:
 * while Discord refuses, the member stays linked, the staff are told once, and it is tried again later.
 */
export async function autoDelete(
    client: BotClient,
    user: Pick<UserRow, "id" | "guild_id" | "discord_user_id">,
    config: Pick<GuildConfigRow, "session_gap_threshold_s" | "inactive_threshold_s" | "delete_inactive_after_s">,
): Promise<void> {
    const now = Date.now();
    const clockBefore = new Date(now - (config.inactive_threshold_s + config.delete_inactive_after_s) * 1000);
    const activeBefore = new Date(clockBefore.getTime() - config.session_gap_threshold_s * 1000);
    const due = await checkAutoDelete(user.id, activeBefore, clockBefore);
    if (!due) return;

    const hardWipe = await isFlagEnabled(user.guild_id, "CLEAR_PROFILE_ON_AUTODELETE");
    const { channelId } = due;
    if (!channelId) {
        if (hardWipe) await deleteUserCascade(user.id);
        return;
    }
    if ((retryAt.get(channelId) ?? 0) > now) return;

    const dedupKey = `auto-delete:${channelId}`;
    try {
        await deleteDiscordChannel(client, channelId);
    } catch (err) {
        retryAt.set(channelId, now + settings.autoDelete.retryMs);
        logger.warn(`Could not auto-delete channel ${channelId}`, { guild: user.guild_id, error: String(err) });
        await guildLog(client, user.guild_id, {
            kind: "warning",
            title: "⚠️ Couldn't delete a macro channel",
            body: `<@${user.discord_user_id}> is inactive, but I couldn't delete <#${channelId}>: ${describeDeleteFailure(err)}. I'll keep trying, or you can delete it yourself.`,
            dedupKey,
        });
        return;
    }
    retryAt.delete(channelId);
    clearLogDedup(user.guild_id, dedupKey);
    logger.info(`Auto-deleted user ${user.id} (guild ${user.guild_id}) for inactivity (${hardWipe ? "full wipe" : "channel only"})`);

    // The channelDelete event may have removed the link already, so what these return says nothing.
    if (hardWipe) await deleteUserCascade(user.id);
    else {
        await deleteMacroChannelOnly(user.id, channelId);
        await grantUserBadge(user.id, "DELETED");
        await resetActivityState(user.id);
    }
    await notifyAutoDelete({ guildId: user.guild_id, discordUserId: user.discord_user_id, hardWipe }, defaultAutoDeleteNoticeDeps(client));
}

/** Whether inactivity can be trusted this tick. Without a connection macro messages don't arrive, and that time must count as being off. */
async function noteRunning(client: BotClient): Promise<boolean> {
    if (client.ws.status !== Status.Ready) return false;
    try {
        if (await beatStatusHeart(settings.autoDelete.maxOfflineS)) logger.info("The bot was off: every auto-delete delay starts over");
        return true;
    } catch (err) {
        logger.error(err instanceof Error ? err : new Error(String(err)));
        return false;
    }
}

/** Brings one member up to date: status, session report, rolling rewards, auto-delete. */
async function sweepUser(client: BotClient, user: UserRow, now: number, countingOn: boolean): Promise<void> {
    // Never null here (`getUsersForStatusSweep` filters it out) - narrows the type.
    if (!user.last_activity_at) return;

    const guildConfig = await getOrCreateGuildConfig(user.guild_id);
    // A running timed biome keeps the user active; afterwards the idle threshold counts from its expected end.
    const lastActivity = effectiveLastActivity(user.last_activity_at, user.activity_grace_until) ?? user.last_activity_at;
    const secondsSinceLastActivity = (now - lastActivity.getTime()) / 1000;
    const secondsSinceSessionEnd = secondsSinceLastActivity - guildConfig.session_gap_threshold_s;
    const newStatus = resolveStatus(
        secondsSinceLastActivity,
        guildConfig.session_gap_threshold_s,
        guildConfig.idle_threshold_s,
        guildConfig.inactive_threshold_s,
    );
    const wasActive = user.current_status === "active";

    if (newStatus !== user.current_status) {
        await transitionUser(user.id, user.guild_id, newStatus);

        if (wasActive && newStatus !== "active") {
            await onSessionEnded(defaultPauseDeps(client), user.id).catch((err) =>
                logger.error(err instanceof Error ? err : new Error(String(err)), { userId: user.id }),
            );

            if (await isFlagEnabled(user.guild_id, "REPORT_SESSION_ON_END")) {
                await reportSessionEnd(client, user.id).catch((err) =>
                    logger.error(err instanceof Error ? err : new Error(String(err)), { userId: user.id }),
                );
            }
        }
    }

    await evaluateRollingRewards(client, user).catch((err) =>
        logger.error(err instanceof Error ? err : new Error(String(err)), { userId: user.id }),
    );

    const shouldDelete =
        countingOn &&
        newStatus === "inactive" &&
        user.paused_at === null &&
        shouldAutoDelete(
            secondsSinceAutoDeleteClock(secondsSinceSessionEnd, user.auto_delete_clock_from, now),
            guildConfig.inactive_threshold_s,
            guildConfig.delete_inactive_after_s,
        ) &&
        (await isFlagEnabled(user.guild_id, "AUTO_DELETE_ENABLED"));
    if (shouldDelete) {
        await autoDelete(client, user, guildConfig).catch((err) =>
            logger.error(err instanceof Error ? err : new Error(String(err)), { userId: user.id }),
        );
    }
}

async function tick(client: BotClient): Promise<void> {
    // Before the members are read, so they carry a clock that just started over.
    const countingOn = await noteRunning(client);
    await runFixedRewardSweep(client, rewardRunner).catch((err) => logger.error(err instanceof Error ? err : new Error(String(err))));

    const users = await getUsersForStatusSweep();
    const now = Date.now();

    await expireDueTimedPauses(defaultPauseDeps(client), new Date(now), pauseRunner).catch((err) =>
        logger.error(err instanceof Error ? err : new Error(String(err))),
    );

    // Bot isn't (or isn't yet) in some guilds - skip them entirely rather than doing pointless work
    // (status transitions, quota checks, role job enqueuing) for a guild it can't act in.
    await memberRunner.run(
        users.filter((u) => client.guilds.cache.has(u.guild_id)),
        (u) => ({ guildId: u.guild_id, key: String(u.id) }),
        (u) => sweepUser(client, u, now, countingOn),
    );

    const poolStats = getPoolStats();
    if (poolStats.waiting > 0) {
        logger.warn(`DB pool has ${poolStats.waiting} client(s) waiting for a connection - consider raising DB_POOL_MAX`, poolStats);
    }
}

export const statusWorker = defineWorker({
    name: "status",
    intervalMs: settings.workers.statusTickMs,
    run: tick,
});
