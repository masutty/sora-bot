import { expect, test } from "bun:test";
import { createFairRunner } from "@/utils/fair-runner";
import type { WeekActivityRow } from "../repository/weekly-minimum.repository";
import { settings } from "../settings";
import type { WeeklyMinimum } from "../types";
import type { GuildLogEntry } from "./guild-log.service";
import {
    buildCloseEntry,
    formatLeft,
    groupWeek,
    runWeeklyMinimums,
    schedule,
    type WeeklySweepDeps,
    type WeekReport,
    weekWindow,
} from "./weekly-minimum.service";

const H = 3600;
const START = new Date("2026-12-19T22:00:00Z");
const END = new Date("2026-12-26T22:00:00Z");
/** Closes on Saturday, 22:00 UTC. */
const minimum = (over: Partial<WeeklyMinimum> = {}): WeeklyMinimum => ({
    guild_id: "g",
    target_seconds: 20 * H,
    close_day_utc: 6,
    close_hour_utc: 22,
    exempt_role_ids: ["vip"],
    exempt_user_ids: ["u-exempt"],
    remind: true,
    next_close_at: END,
    reminded: false,
    ...over,
});

test("a week runs from one closing time to the next, and the closing moment starts the next one", () => {
    const window = (iso: string, back = 0) => weekWindow(6, 22, new Date(iso), back);
    expect(window("2026-12-24T10:00:00Z")).toEqual({ start: START, end: END });
    expect(window("2026-12-26T21:59:59Z").end).toEqual(END);
    expect(window("2026-12-26T22:00:00Z").start).toEqual(END);
    expect(window("2026-12-26T23:00:00Z", 1)).toEqual({ start: START, end: END });
    expect(weekWindow(0, 0, new Date("2026-12-31T12:00:00Z")).end).toEqual(new Date("2027-01-03T00:00:00Z"));
});

test("setting it up in the last 24h skips that week's reminder", () => {
    expect(schedule(minimum(), new Date("2026-12-24T10:00:00Z")).reminded).toBe(false);
    expect(schedule(minimum(), new Date("2026-12-26T10:00:00Z")).reminded).toBe(true);
});

test("time left rounds up", () => {
    expect(formatLeft(H, H - 1)).toBe("1m");
    expect(formatLeft(20 * H, 3 * H)).toBe("17h");
});

const activity = (discordUserId: string, hours: number, over: Partial<WeekActivityRow> = {}): WeekActivityRow => ({
    discordUserId,
    channelId: `c-${discordUserId}`,
    joinedAt: new Date(0),
    paused: false,
    activeSeconds: hours * H,
    ...over,
});

test("groups: exempt first, then reached, paused, new and below; whoever left is dropped", () => {
    const roles: Record<string, string[]> = { "u-vip": ["vip"] };
    const rows = [
        activity("u-hit", 20),
        activity("u-close", 19),
        activity("u-zero", 0),
        activity("u-exempt", 0),
        activity("u-vip", 30),
        activity("u-paused", 1, { paused: true }),
        activity("u-paused-hit", 25, { paused: true }),
        activity("u-new", 2, { joinedAt: new Date("2026-12-22T00:00:00Z") }),
        activity("gone", 0),
    ];
    const grouped = groupWeek(minimum(), rows, START, (id) => (id === "gone" ? null : (roles[id] ?? [])));
    expect(grouped.map((m) => `${m.group} ${m.discordUserId}`)).toEqual([
        "below u-zero",
        "below u-close",
        "hit u-paused-hit",
        "hit u-hit",
        "new u-new",
        "paused u-paused",
        "exempt u-vip",
        "exempt u-exempt",
    ]);
});

const report = (over: Partial<WeekReport> = {}): WeekReport => ({
    start: START,
    end: END,
    inProgress: true,
    targetS: 20 * H,
    members: groupWeek(minimum(), [activity("a", 3), activity("b", 25)], START, () => []),
    ...over,
});

test("the closing post counts both sides and names who is below, up to 25", () => {
    const body = buildCloseEntry(report())?.body ?? "";
    expect(body).toContain("`✅ 1 reached 20h` `❌ 1 below`");
    expect(body).toContain("- <@a> <#c-a> did `3h`");
    const many = Array.from({ length: 30 }, (_, i) => activity(`111111111111111${i}`, 0));
    const long = buildCloseEntry(report({ members: groupWeek(minimum(), many, START, () => []) }))?.body ?? "";
    expect(long).toContain("- and 5 more");
    expect(long.length).toBeLessThan(3500);
    expect(buildCloseEntry(report({ members: [] }))).toBeNull();
});

function sweep(m: WeeklyMinimum, over: Partial<WeeklySweepDeps> = {}) {
    const calls: unknown[][] = [];
    const deps: WeeklySweepDeps = {
        due: async () => [m],
        claimClose: async (_g, _now, next) => {
            calls.push(["claimClose", next.toISOString()]);
            return true;
        },
        claimReminder: async () => {
            calls.push(["claimReminder"]);
            return true;
        },
        report: async (_m, weeksBack) => {
            calls.push(["report", weeksBack]);
            return report();
        },
        postReport: async (_g, entry: GuildLogEntry) => void calls.push(["post", entry.title]),
        remind: async (channelId, _id, content) => void calls.push(["remind", channelId, content]),
        ...over,
    };
    return { deps, calls };
}

test("24h before the close, only members below are reminded, and one failure doesn't stop the rest", async () => {
    const { deps, calls } = sweep(minimum());
    await runWeeklyMinimums(deps, new Date("2026-12-26T00:00:00Z"));
    expect(calls.map((c) => c[0])).toEqual(["report", "claimReminder", "remind"]);
    expect(calls[0]).toEqual(["report", 0]);
    expect(calls[2]?.[1]).toBe("c-a");
    expect(calls[2]?.[2]).toContain("<@a> you need `17h` more");

    const tried: string[] = [];
    const two = report({ members: groupWeek(minimum(), [activity("a", 1), activity("b", 2)], START, () => []) });
    const failing = sweep(minimum(), {
        report: async () => two,
        remind: async (channelId) => {
            tried.push(channelId);
            throw new Error("nope");
        },
    });
    await runWeeklyMinimums(failing.deps, new Date("2026-12-26T00:00:00Z"));
    expect(tried).toEqual(["c-a", "c-b"]);
});

test("after the close, last week is reported once and the next close is set", async () => {
    const { deps, calls } = sweep(minimum());
    await runWeeklyMinimums(deps, new Date("2026-12-26T22:00:30Z"));
    expect(calls).toEqual([
        ["report", 1],
        ["claimClose", "2027-01-02T22:00:00.000Z"],
        ["post", "Weekly minimum"],
    ]);

    const lost = sweep(minimum(), { claimClose: async () => false });
    await runWeeklyMinimums(lost.deps, new Date("2026-12-26T22:00:30Z"));
    expect(lost.calls).toEqual([["report", 1]]);
});

test("a server the bot isn't in waits, so it doesn't hold a place in every batch", async () => {
    const runner = createFairRunner(settings.queues.weeklyMinimum);
    const { deps } = sweep(minimum(), { report: async () => null });
    const skipped: string[][] = [];
    deps.due = async (_now, _before, skip) => {
        skipped.push(skip);
        return [minimum()];
    };
    for (let i = 0; i < 2; i++) await runWeeklyMinimums(deps, new Date("2026-12-26T22:00:30Z"), runner);
    expect(skipped).toEqual([[], [minimum().guild_id]]);
});

test("a report that fails to load claims nothing, so the next run tries again", async () => {
    const { deps, calls } = sweep(minimum(), {
        report: async () => {
            throw new Error("db down");
        },
    });
    await runWeeklyMinimums(deps, new Date("2026-12-26T22:00:30Z"));
    expect(calls).toEqual([]);
});
