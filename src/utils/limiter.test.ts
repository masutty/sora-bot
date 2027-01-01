import { expect, test } from "bun:test";
import { createLimiter, QueueFullError } from "./limiter";

test("runs so many at once, in order, and refuses past the queue", async () => {
    const limiter = createLimiter({ concurrent: 2, queue: 2 });
    const started: number[] = [];
    const ends: (() => void)[] = [];
    const job = (n: number) => () => {
        started.push(n);
        return new Promise<void>((resolve) => ends.push(resolve));
    };
    const jobs = [1, 2, 3, 4].map((n) => limiter.run(job(n)));
    expect(limiter.isFull).toBe(true);
    await expect(limiter.run(job(5))).rejects.toBeInstanceOf(QueueFullError);
    expect(started).toEqual([1, 2]);
    ends[0]?.();
    await jobs[0];
    await Bun.sleep(1);
    expect(started).toEqual([1, 2, 3]);
    expect(limiter.isFull).toBe(false);
    for (let i = 1; i < 4; i++) {
        ends[i]?.();
        await Bun.sleep(1);
    }
    await Promise.all(jobs);
});

test("a job that fails gives its place back", async () => {
    const limiter = createLimiter({ concurrent: 1, queue: 0 });
    await expect(limiter.run(async () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(await limiter.run(async () => 1)).toBe(1);
});
