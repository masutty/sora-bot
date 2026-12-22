import { expect, test } from "bun:test";
import { ShortLivedTracker } from "./antispam";

const MIN = 60_000;

test("the 5th short-lived channel in 10 minutes trips, then the count restarts", () => {
    const t = new ShortLivedTracker();
    const results = [0, 1, 2, 3, 4, 5].map((i) => t.record("g", "u", i * MIN, i * MIN + 1000));
    expect(results).toEqual([false, false, false, false, true, false]);
});

test("a channel used for over a minute does not count", () => {
    const t = new ShortLivedTracker();
    for (let i = 0; i < 4; i++) t.record("g", "u", 0, 1000);
    expect(t.record("g", "u", 0, 60_001)).toBe(false);
    expect(t.record("g", "u", 0, 1000)).toBe(true);
});

test("entries older than 10 minutes are forgotten", () => {
    const t = new ShortLivedTracker();
    for (let i = 0; i < 4; i++) t.record("g", "u", 0, 1000);
    expect(t.record("g", "u", 11 * MIN, 11 * MIN + 1000)).toBe(false);
});

test("members and servers are counted apart, and reset clears one", () => {
    const t = new ShortLivedTracker();
    for (let i = 0; i < 4; i++) t.record("g", "u", 0, 1000);
    expect(t.record("g", "other", 0, 1000)).toBe(false);
    expect(t.record("g2", "u", 0, 1000)).toBe(false);
    t.reset("g", "u");
    expect(t.record("g", "u", 0, 1000)).toBe(false);
});
