import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createFairRunner, waitAtMost } from "@/utils/fair-runner";
import { Logger } from "@/utils/logging";

let spies: Array<{ mockRestore(): void }>;
beforeEach(() => {
    spies = [spyOn(Logger.prototype, "error").mockImplementation(() => {}), spyOn(Logger.prototype, "warn").mockImplementation(() => {})];
});
afterEach(() => {
    for (const spy of spies) spy.mockRestore();
});

const OPTIONS = { timeoutMs: 20, guildsAtOnce: 2, retryFirstMs: 1000, retryMaxMs: 3000 };
const of = (item: string) => ({ guildId: item[0] ?? "", key: item });

test("a hanging item holds up its own server only, and nothing of it runs again until it ends", async () => {
    const runner = createFairRunner(OPTIONS);
    const ran: string[] = [];
    let end = () => {};
    const handle = async (item: string) => {
        ran.push(item);
        if (item === "a1") await new Promise<void>((resolve) => (end = resolve));
    };
    await runner.run(["a1", "a2", "b1", "b2"], of, handle);
    expect(ran.sort()).toEqual(["a1", "b1", "b2"]);
    expect(runner.skip()).toEqual({ keys: ["a1"], guilds: ["a"] });

    await runner.run(["a1", "a2"], of, handle);
    expect(ran).toHaveLength(3);
    end();
    await Bun.sleep(0);
    expect(runner.skip()).toEqual({ keys: [], guilds: [] });
    await runner.run(["a2"], of, handle);
    expect(ran).toContain("a2");
});

test("a failing item waits longer each time, the rest of its server goes on, and a success clears it", async () => {
    let now = 0;
    let works = false;
    const runner = createFairRunner({ ...OPTIONS, now: () => now });
    const ran: string[] = [];
    const tick = () =>
        runner.run(["a1", "a2"], of, async (item) => {
            ran.push(item);
            if (item === "a1" && !works) throw new Error("no");
        });
    await tick();
    expect(ran).toEqual(["a1", "a2"]);
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
        const from = now;
        while (runner.skip().keys.length > 0) now += 500;
        waits.push(now - from);
        await tick();
    }
    expect(waits).toEqual([1000, 2000, 3000]);
    works = true;
    now += 3000;
    await tick();
    expect(runner.skip().keys).toEqual([]);
    works = false;
    await tick();
    now += 1000;
    expect(runner.skip().keys).toEqual([]);
});

test("an item that can't be done now waits without an error", async () => {
    const runner = createFairRunner(OPTIONS);
    await runner.run(["a1"], of, async () => "later");
    expect(runner.skip().keys).toEqual(["a1"]);
    expect(Logger.prototype.error).not.toHaveBeenCalled();
});

test("work that never ends gives its server back in the end", async () => {
    let now = 0;
    const runner = createFairRunner({ ...OPTIONS, now: () => now });
    await runner.run(["a1"], of, () => new Promise(() => {}));
    expect(runner.skip().guilds).toEqual(["a"]);
    now += 11 * 60_000;
    expect(runner.skip().guilds).toEqual([]);
});

test("waitAtMost returns in time and lets the work go on", async () => {
    let done = false;
    await waitAtMost(
        5,
        Bun.sleep(40).then(() => {
            done = true;
        }),
    );
    expect(done).toBe(false);
    await Bun.sleep(60);
    expect(done).toBe(true);
});
