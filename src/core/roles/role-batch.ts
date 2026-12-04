/**
 * Role batches - giving or taking a role from many members without tripping Discord's rate limits.
 * Every module that changes roles in bulk goes through `runRoleBatch` instead of its own loop:
 * changes in one server run one at a time, spaced out, and two batches in the same server queue
 * behind each other. In memory only: a restart drops what was left.
 */
import type { Client } from "discord.js";
import { Logger } from "@/utils/logging";

const logger = new Logger("core.roles.batch");

/** Pause between two role calls in one server. */
export const ROLE_BATCH_SPACING_MS = 1200;
/** `onProgress` fires at most this often (plus once at the end). */
const PROGRESS_EVERY_MS = 3000;

export interface RoleChange {
    userId: string;
    roleId: string;
    action: "add" | "remove";
}

export interface RoleBatchResult {
    done: number;
    failed: { change: RoleChange; error: unknown }[];
}

export interface RoleBatchOptions {
    /** Audit log reason for every change. */
    reason?: string;
    /** Called with how many changes are finished (done or failed) out of `total`. */
    onProgress?: (finished: number, total: number) => void | Promise<void>;
}

/** Thrown by `apply` when no change can work anymore (the server is gone): the rest fail at once. */
export class RoleBatchAbort extends Error {}

interface BatcherDeps {
    apply(guildId: string, change: RoleChange, reason: string | undefined): Promise<void>;
    sleep(ms: number): Promise<void>;
    now(): number;
}

/** "about 12 seconds" / "about 3 minutes": how long `count` changes take. */
export function batchEta(count: number): string {
    const seconds = Math.ceil((count * ROLE_BATCH_SPACING_MS) / 1000);
    return seconds < 60 ? `about ${seconds} seconds` : `about ${Math.ceil(seconds / 60)} minutes`;
}

async function report(onProgress: NonNullable<RoleBatchOptions["onProgress"]>, finished: number, total: number): Promise<void> {
    try {
        await onProgress(finished, total);
    } catch (err) {
        logger.warn(`Role batch progress failed: ${err}`);
    }
}

export function createRoleBatcher(deps: BatcherDeps) {
    const tails = new Map<string, Promise<unknown>>();
    /** Changes queued in each server that haven't been tried yet. */
    const waiting = new Map<string, number>();
    const settle = (guildId: string) => {
        const left = (waiting.get(guildId) ?? 0) - 1;
        if (left > 0) waiting.set(guildId, left);
        else waiting.delete(guildId);
    };

    async function work(guildId: string, changes: RoleChange[], opts: RoleBatchOptions): Promise<RoleBatchResult> {
        const result: RoleBatchResult = { done: 0, failed: [] };
        let lastReport = deps.now();
        let aborted: RoleBatchAbort | null = null;
        for (const [i, change] of changes.entries()) {
            settle(guildId);
            if (aborted) {
                result.failed.push({ change, error: aborted });
                continue;
            }
            if (i > 0) await deps.sleep(ROLE_BATCH_SPACING_MS);
            try {
                await deps.apply(guildId, change, opts.reason);
                result.done++;
            } catch (error) {
                result.failed.push({ change, error });
                if (error instanceof RoleBatchAbort) aborted = error;
            }
            const finished = i + 1;
            if (opts.onProgress && !aborted && (finished === changes.length || deps.now() - lastReport >= PROGRESS_EVERY_MS)) {
                lastReport = deps.now();
                await report(opts.onProgress, finished, changes.length);
            }
        }
        if (aborted && opts.onProgress) await report(opts.onProgress, changes.length, changes.length);
        if (result.failed.length)
            logger.warn(`Role batch in guild ${guildId}: ${result.failed.length} of ${changes.length} changes failed`);
        return result;
    }

    return {
        /** Changes in this server not tried yet, in every queued batch: what a new batch waits behind. */
        backlog: (guildId: string) => waiting.get(guildId) ?? 0,
        /** Queues `changes` behind any batch already running in this server; resolves when they're all tried. */
        run(guildId: string, changes: RoleChange[], opts: RoleBatchOptions = {}): Promise<RoleBatchResult> {
            waiting.set(guildId, (waiting.get(guildId) ?? 0) + changes.length);
            const previous = tails.get(guildId) ?? Promise.resolve();
            const mine = previous.catch(() => {}).then(() => work(guildId, changes, opts));
            tails.set(guildId, mine);
            void mine
                .catch(() => {})
                .finally(() => {
                    if (tails.get(guildId) === mine) tails.delete(guildId);
                });
            return mine;
        },
    };
}

let shared: ReturnType<typeof createRoleBatcher> | null = null;

/** Changes already queued in this server: add it to `batchEta` so the estimate counts the wait. */
export function roleBatchBacklog(guildId: string): number {
    return shared?.backlog(guildId) ?? 0;
}

/** The bot's role batcher, shared by every module so batches in one server never overlap. */
export function runRoleBatch(client: Client, guildId: string, changes: RoleChange[], opts?: RoleBatchOptions): Promise<RoleBatchResult> {
    shared ??= createRoleBatcher({
        apply: async (gId, c, reason) => {
            const guild = client.guilds.cache.get(gId);
            if (!guild) throw new RoleBatchAbort(`Guild ${gId} is not cached`);
            if (c.action === "add") await guild.members.addRole({ user: c.userId, role: c.roleId, reason });
            else await guild.members.removeRole({ user: c.userId, role: c.roleId, reason });
        },
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        now: () => Date.now(),
    });
    return shared.run(guildId, changes, opts);
}
