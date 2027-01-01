/**
 * The uses counted by every cooldown, in memory. This file is in the hot-reload keep-alive list
 * (cog-loader.ts), so a `/bot reload` doesn't reset them. Keep it import-free.
 */

export interface WindowLimit {
    key: string;
    uses: number;
    windowMs: number;
}

export type WindowVerdict =
    | { ok: true }
    /** `first`: nobody was told about this window yet. */
    | { ok: false; waitMs: number; first: boolean };

interface Bucket {
    /** When each counted use happened, oldest first. Never longer than the limit's `uses`. */
    hits: number[];
    expiresAt: number;
    told: boolean;
}

/** A flood of different users can't grow it past this: the ones idle the longest are forgotten first. */
export const MAX_BUCKETS = 20_000;
const SWEEP_MS = 60_000;

export class CooldownStore {
    /** In order of last use. */
    private readonly buckets = new Map<string, Bucket>();
    private sweptAt = 0;

    constructor(private readonly maxBuckets = MAX_BUCKETS) {}

    get size(): number {
        return this.buckets.size;
    }

    /** Counts one use in every window, or in none when one of them is full. Synchronous, so two uses can't share the last place. */
    take(limits: readonly WindowLimit[], now: number): WindowVerdict {
        const refusal = this.check(limits, now);
        if (!refusal.ok) {
            for (const { key, uses } of limits) {
                const bucket = this.buckets.get(key);
                if (bucket && bucket.hits.length >= uses) bucket.told = true;
            }
            return refusal;
        }
        for (const { key, windowMs } of limits) {
            const hits = [...(this.buckets.get(key)?.hits ?? []), now];
            this.buckets.delete(key);
            this.buckets.set(key, { hits, expiresAt: now + windowMs, told: false });
        }
        this.trim(now);
        return refusal;
    }

    /** The same answer without counting a use. */
    check(limits: readonly WindowLimit[], now: number): WindowVerdict {
        let waitMs = 0;
        let first = false;
        for (const { key, uses, windowMs } of limits) {
            const bucket = this.buckets.get(key);
            if (!bucket) continue;
            bucket.hits = bucket.hits.filter((at) => at > now - windowMs);
            const over = bucket.hits.length - uses;
            if (over < 0) continue;
            waitMs = Math.max(waitMs, (bucket.hits[over] as number) + windowMs - now);
            first ||= !bucket.told;
        }
        return waitMs > 0 ? { ok: false, waitMs, first } : { ok: true };
    }

    clear(): void {
        this.buckets.clear();
    }

    private trim(now: number): void {
        if (now - this.sweptAt >= SWEEP_MS || this.buckets.size > this.maxBuckets) {
            this.sweptAt = now;
            for (const [key, bucket] of this.buckets) if (bucket.expiresAt <= now) this.buckets.delete(key);
        }
        for (const key of this.buckets.keys()) {
            if (this.buckets.size <= this.maxBuckets) return;
            this.buckets.delete(key);
        }
    }
}

export const cooldownStore = new CooldownStore();

/** What was decided about a click, for whoever sees the same one second. Here because a live View and a reloaded router must share it. */
export const clickVerdicts = new WeakMap<object, WindowVerdict>();
