import { RESTJSONErrorCodes } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { defineWorker } from "@/define";
import { createFairRunner } from "@/utils/fair-runner";
import { Logger } from "@/utils/logging";
import { getPendingJobs, isSuperseded, markJobProcessed, purgeFinishedJobs, rescheduleJob } from "../repository/role-jobs.repository";
import { clearLogDedup, describeDiscordError, guildLog } from "../services/guild-log.service";
import { createRoleGate, type mayGiveRole, reportHeldRoleIn } from "../services/role-approval.service";
import { settings } from "../settings";
import type { RoleJobRow } from "../types";

const logger = new Logger("biomehunt.workers.role");

const runner = createFairRunner(settings.queues.roleJobs);

const MAX_RETRIES = 5;
const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 300_000;

/**
 * Backs off (or gives up past MAX_RETRIES) the same way for any failure. `expected` distinguishes
 * a known, recoverable-if-the-bot-rejoins condition (guild not cached) from a genuine bug -
 * only the latter gets logged at `error` level; the guild-gone case is just `debug` noise so it
 * doesn't spam the console/error log forever for a guild the bot was removed from.
 */
async function handleJobFailure(client: BotClient, job: RoleJobRow, message: string, expected: boolean, err?: unknown): Promise<void> {
    if (job.retry_count + 1 >= MAX_RETRIES) {
        if (expected) logger.debug(`Role job ${job.id} permanently failed (expected): ${message}`);
        else {
            logger.error(new Error(`Role job ${job.id} permanently failed: ${message}`));
            await logRoleFailure(client, job, err ?? message);
        }
        await markJobProcessed(job.id);
    } else {
        const backoffMs = Math.min(BASE_BACKOFF_MS * 2 ** job.retry_count, MAX_BACKOFF_MS);
        await rescheduleJob(job.id, job.retry_count + 1, new Date(Date.now() + backoffMs));
    }
}

/** The log post for a role the worker gave up on. */
async function logRoleFailure(client: BotClient, job: RoleJobRow, err: unknown): Promise<void> {
    const member = job.discord_user_id ? ` for <@${job.discord_user_id}>` : "";
    const reason = describeDiscordError(err, { 50013: "it's above the bot's highest role", 10011: "the role no longer exists" });
    await guildLog(client, job.guild_id, {
        kind: "warning",
        title: job.action === "add" ? "⚠️ Couldn't give a role" : "⚠️ Couldn't remove a role",
        body: `<@&${job.role_id}>${member}: ${reason}.`,
        dedupKey: `role:${job.role_id}`,
    });
}

let nextPurgeAt = 0;

/** Deletes old finished jobs now and then. A failure waits for the next time, and never stops the jobs. */
async function purge(now: number): Promise<void> {
    if (now < nextPurgeAt) return;
    nextPurgeAt = now + settings.roleJobs.purgeEveryMs;
    await purgeFinishedJobs(new Date(now - settings.roleJobs.keepFinishedMs), settings.roleJobs.purgeBatch).catch((err) =>
        logger.error(err instanceof Error ? err : new Error(String(err))),
    );
}

async function tick(client: BotClient): Promise<void> {
    await purge(Date.now());
    const { perGuild, total } = settings.queues.roleJobs;
    const mayGive = createRoleGate();
    const jobs = await getPendingJobs({ now: new Date(), perGuild, total, skip: runner.skip() });
    await runner.run(
        jobs,
        (job) => ({ guildId: job.guild_id, key: String(job.id) }),
        (job) => runJob(client, job, mayGive),
    );
}

/** A job Discord refuses is put off in the database; only a database failure is left to the runner. */
async function runJob(client: BotClient, job: RoleJobRow, mayGive: typeof mayGiveRole): Promise<void> {
    if (!job.discord_user_id || (await isSuperseded(job.id))) {
        await markJobProcessed(job.id);
        return;
    }
    const guild = client.guilds.cache.get(job.guild_id);
    if (!guild) {
        // Not cached - the bot isn't (or isn't yet) in this guild. Not a bug: back off quietly
        // instead of screaming about it, since it resolves itself if the bot rejoins.
        await handleJobFailure(client, job, `Guild ${job.guild_id} is not cached`, true);
        return;
    }

    // Held, not dropped: an approval runs it at once (`releaseRoleJobs`), and a look now and then sees a role that isn't staff any more.
    const use = job.role_use ?? "status";
    if (job.action === "add" && !(await mayGive(job.guild_id, job.role_id, use))) {
        await rescheduleJob(job.id, job.retry_count, new Date(Date.now() + settings.roleJobs.heldRetryMs));
        await reportHeldRoleIn(client, job.guild_id, job.role_id, use);
        return;
    }

    try {
        const member = await guild.members.fetch(job.discord_user_id);
        if (job.action === "add") await member.roles.add(job.role_id);
        else await member.roles.remove(job.role_id);

        await markJobProcessed(job.id);
        clearLogDedup(job.guild_id, `role:${job.role_id}`);
    } catch (err) {
        // The member left (Unknown Member): their roles went with them, so there is nothing to retry.
        if ((err as { code?: unknown } | null)?.code === RESTJSONErrorCodes.UnknownMember) {
            await markJobProcessed(job.id);
            return;
        }
        const message = err instanceof Error ? err.message : String(err);
        await handleJobFailure(client, job, message, false, err);
    }
}

export const roleWorker = defineWorker({
    name: "role",
    intervalMs: settings.workers.roleTickMs,
    run: tick,
});
