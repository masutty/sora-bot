import { Logger } from "@/utils/logging";

const logger = new Logger("utils.fair-runner");

/** Work that never ends stops holding its server back after this. */
const STUCK_MS = 10 * 60_000;

export interface FairRunnerOptions {
    /** How long one item may keep its server's line waiting. */
    timeoutMs: number;
    /** Servers worked on side by side. */
    guildsAtOnce: number;
    /** Wait after a first failure; it doubles with each one in a row, up to `retryMaxMs`. */
    retryFirstMs: number;
    retryMaxMs: number;
    now?: () => number;
}

/** What the query must leave out, so it doesn't take a place in the batch. */
export interface DueSkip {
    /** Items waiting after a failure. */
    keys: string[];
    /** Servers with an item still running past its time. */
    guilds: string[];
}

/** `"later"` is a quiet failure: nothing could be done now, try again after the wait. */
export type FairResult = unknown | "later";

export interface FairRunner {
    skip(): DueSkip;
    run<T>(items: T[], of: (item: T) => { guildId: string; key: string }, handle: (item: T) => Promise<FairResult>): Promise<void>;
}

/**
 * Runs due items so that one server can't hold up the others: in order within a server, several servers side by
 * side. An item past its time is not stopped, only no longer waited for, and its server is left alone until it ends:
 * nothing runs twice, and nothing newer overtakes it. Waits live in memory, so a restart tries everything once more.
 */
export function createFairRunner(opts: FairRunnerOptions): FairRunner {
    const clock = opts.now ?? Date.now;
    const waiting = new Map<string, { failures: number; until: number }>();
    const busy = new Map<string, { since: number }>();

    function skip(): DueSkip {
        const now = clock();
        for (const [key, w] of waiting) if (now - w.until > opts.retryMaxMs) waiting.delete(key);
        for (const [guildId, b] of busy) if (now - b.since > STUCK_MS) busy.delete(guildId);
        return { keys: [...waiting].filter(([, w]) => w.until > now).map(([key]) => key), guilds: [...busy.keys()] };
    }

    function postpone(key: string): void {
        const failures = (waiting.get(key)?.failures ?? 0) + 1;
        waiting.set(key, { failures, until: clock() + Math.min(opts.retryFirstMs * 2 ** (failures - 1), opts.retryMaxMs) });
    }

    /** False when the item ran out of time. */
    async function attempt(guildId: string, key: string, work: () => Promise<FairResult>): Promise<boolean> {
        const running = Promise.resolve()
            .then(work)
            .then(
                (result) => result !== "later",
                (err) => {
                    logger.error(err instanceof Error ? err : new Error(String(err)), { guildId, item: key });
                    return false;
                },
            );
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeUp = new Promise<"timeout">((resolve) => {
            timer = setTimeout(() => resolve("timeout"), opts.timeoutMs);
        });
        const result = await Promise.race([running, timeUp]);
        clearTimeout(timer);
        if (result === true) waiting.delete(key);
        else postpone(key);
        if (result !== "timeout") return true;

        logger.warn(`Item ${key} is taking too long, going on without it`, { guildId });
        const mark = { since: clock() };
        busy.set(guildId, mark);
        void running.then((done) => {
            if (busy.get(guildId) === mark) busy.delete(guildId);
            if (done) waiting.delete(key);
        });
        return false;
    }

    return {
        skip,
        async run(items, of, handle) {
            const left = skip();
            const keys = new Set(left.keys);
            const guilds = new Set(left.guilds);
            const lines = new Map<string, Array<{ key: string; item: (typeof items)[number] }>>();
            for (const item of items) {
                const { guildId, key } = of(item);
                if (keys.has(key) || guilds.has(guildId)) continue;
                const line = lines.get(guildId);
                if (line) line.push({ key, item });
                else lines.set(guildId, [{ key, item }]);
            }
            const queue = [...lines];
            const worker = async () => {
                for (let next = queue.shift(); next; next = queue.shift()) {
                    const [guildId, line] = next;
                    for (const { key, item } of line) if (!(await attempt(guildId, key, () => handle(item)))) break;
                }
            };
            await Promise.all(Array.from({ length: Math.min(opts.guildsAtOnce, queue.length) }, worker));
        },
    };
}

/** Waits for `work`, but at most `ms`. The work itself goes on. */
export async function waitAtMost(ms: number, work: Promise<unknown>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
        work,
        new Promise((resolve) => {
            timer = setTimeout(resolve, ms);
        }),
    ]).finally(() => clearTimeout(timer));
}
