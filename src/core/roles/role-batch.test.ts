import { expect, test } from "bun:test";
import { batchEta, createRoleBatcher, RoleBatchAbort, type RoleChange } from "./role-batch";

function fakeClock() {
    let now = 0;
    const waits: number[] = [];
    return {
        now: () => now,
        waits,
        sleep: async (ms: number) => {
            waits.push(ms);
            now += ms;
        },
    };
}

const change = (userId: string, action: "add" | "remove" = "remove"): RoleChange => ({ userId, roleId: "r", action });

test("applies every change, spaced out, and keeps going past a failure", async () => {
    const clock = fakeClock();
    const done: string[] = [];
    const batcher = createRoleBatcher({
        apply: async (_g, c) => {
            if (c.userId === "bad") throw new Error("Unknown Member");
            done.push(c.userId);
        },
        sleep: clock.sleep,
        now: clock.now,
    });
    const result = await batcher.run("g", [change("a"), change("bad"), change("c")]);
    expect(done).toEqual(["a", "c"]);
    expect(result.done).toBe(2);
    expect(result.failed.map((f) => f.change.userId)).toEqual(["bad"]);
    expect(clock.waits).toEqual([1200, 1200]);
});

test("two batches in the same server run one after the other", async () => {
    const order: string[] = [];
    const batcher = createRoleBatcher({
        apply: async (_g, c) => void order.push(c.userId),
        sleep: async () => {},
        now: () => 0,
    });
    await Promise.all([batcher.run("g", [change("a1"), change("a2")]), batcher.run("g", [change("b1"), change("b2")])]);
    expect(order).toEqual(["a1", "a2", "b1", "b2"]);
});

test("progress is reported at most every few seconds, and always at the end", async () => {
    const clock = fakeClock();
    const seen: number[] = [];
    const batcher = createRoleBatcher({ apply: async () => {}, sleep: clock.sleep, now: clock.now });
    await batcher.run(
        "g",
        Array.from({ length: 10 }, (_, i) => change(`u${i}`)),
        { onProgress: (d) => void seen.push(d) },
    );
    expect(seen.at(-1)).toBe(10);
    expect(seen.length).toBeLessThan(10);
});

test("batchEta reads in seconds, then minutes", () => {
    expect(batchEta(10)).toBe("about 12 seconds");
    expect(batchEta(120)).toBe("about 3 minutes");
});

test("a progress callback that throws doesn't stop the batch", async () => {
    const clock = fakeClock();
    const batcher = createRoleBatcher({ apply: async () => {}, sleep: clock.sleep, now: clock.now });
    const result = await batcher.run("g", [change("a"), change("b")], {
        onProgress: () => {
            throw new Error("boom");
        },
    });
    expect(result.done).toBe(2);
});

test("an abort (the server is gone) fails the rest at once, without waiting", async () => {
    const clock = fakeClock();
    const batcher = createRoleBatcher({
        apply: async (_g, c) => {
            if (c.userId === "b") throw new RoleBatchAbort("Guild g is not cached");
        },
        sleep: clock.sleep,
        now: clock.now,
    });
    const result = await batcher.run("g", [change("a"), change("b"), change("c"), change("d")]);
    expect(result.done).toBe(1);
    expect(result.failed.map((f) => f.change.userId)).toEqual(["b", "c", "d"]);
    expect(clock.waits).toEqual([1200]);
});

test("backlog counts the changes still waiting in a server, across queued batches", async () => {
    const clock = fakeClock();
    const seen: number[] = [];
    const batcher = createRoleBatcher({
        apply: async () => void seen.push(batcher.backlog("g")),
        sleep: clock.sleep,
        now: clock.now,
    });
    await Promise.all([batcher.run("g", [change("a"), change("b")]), batcher.run("g", [change("c"), change("d"), change("e")])]);
    expect(seen).toEqual([4, 3, 2, 1, 0]);
    expect(batcher.backlog("g")).toBe(0);
});
