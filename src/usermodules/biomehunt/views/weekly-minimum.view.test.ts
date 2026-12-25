import { expect, test } from "bun:test";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import type { WeeklyMinimum } from "../types";
import type { QuotaStatsInput } from "./quota-report.view";
import { type WeeklyMinimumDeps, weeklyMinimumView } from "./weekly-minimum.view";

const OWNER = "owner";
const NOW = new Date("2026-12-24T10:00:00Z");
const text = (p: ViewPayload) => JSON.stringify(p.components);

const minimum: WeeklyMinimum = {
    guild_id: "g",
    target_seconds: 20 * 3600,
    close_day_utc: 6,
    close_hour_utc: 22,
    exempt_role_ids: [],
    exempt_user_ids: [],
    remind: true,
    next_close_at: new Date("2026-12-26T22:00:00Z"),
    reminded: false,
};

async function open(start: WeeklyMinimum | null, logChannelId: string | null = "log") {
    const saved: WeeklyMinimum[] = [];
    /** The stored row, like the table: a save keeps its close unless it reschedules. */
    let stored = start;
    let removed = 0;
    const day = { start: NOW, end: NOW, inProgress: true, roles: [], members: [] };
    const week = { start: NOW, end: NOW, inProgress: true, targetS: 72_000, members: [] };
    const deps: WeeklyMinimumDeps = {
        load: async () => ({ minimum: start, logChannelId }),
        save: async (m, reschedule) => {
            const keep = stored && !reschedule ? { next_close_at: stored.next_close_at, reminded: stored.reminded } : {};
            stored = { ...m, ...keep };
            saved.push(stored);
            return stored;
        },
        remove: async () => void removed++,
        loadStats: async (): Promise<QuotaStatsInput> => ({
            reports: { today: day, yesterday: day },
            weeks: { week, lastWeek: week },
            roleNames: {},
        }),
        now: () => NOW,
    };
    const fake = createFakeViewTransport();
    const done = fake.run(weeklyMinimumView("g", deps), undefined, OWNER);
    await fake.flush();
    const click = (key: string, values?: string[]) => fake.emit(fake.click(key, OWNER, values));
    const form = async (values: Record<string, string>) => {
        const ack = fake.modalSubmit(OWNER);
        fake.modalResult = async () => ({ values, ack });
        await click("edit");
    };
    const closeWeek = (next: Date) => {
        if (stored) stored = { ...stored, next_close_at: next, reminded: false };
    };
    return { closeWeek, fake, saved, removed: () => removed, click, form, done };
}

test("setting it up saves a Sunday close with the reminder on", async () => {
    const { fake, saved, form } = await open(null);
    expect(text(fake.lastPayload())).toContain("Set up");
    await form({ target: "15h", hour: "3" });
    expect(saved).toEqual([
        {
            guild_id: "g",
            target_seconds: 15 * 3600,
            close_day_utc: 0,
            close_hour_utc: 3,
            exempt_role_ids: [],
            exempt_user_ids: [],
            remind: true,
            next_close_at: new Date("2026-12-27T03:00:00Z"),
            reminded: false,
        },
    ]);
    expect(text(fake.lastPayload())).toContain("`15h` every week");
});

test("bad numbers save nothing", async () => {
    const { saved, form, fake } = await open(null);
    for (const values of [
        { target: "abc", hour: "0" },
        { target: "200h", hour: "0" },
        { target: "20h", hour: "24" },
    ])
        await form(values);
    expect(saved).toEqual([]);
    expect(fake.notifies).toHaveLength(3);
});

test("day, exemptions and reminder save at once; changing only the hours keeps the reminder state", async () => {
    const { saved, click, form } = await open({ ...minimum, reminded: true });
    await form({ target: "10h", hour: "22" });
    expect(saved.at(-1)).toMatchObject({ target_seconds: 36_000, reminded: true });
    await click("day", ["1"]);
    expect(saved.at(-1)).toMatchObject({ close_day_utc: 1, next_close_at: new Date("2026-12-28T22:00:00Z"), reminded: false });
    await click("exemptRoles", ["r1", "r2"]);
    await click("exemptUsers", ["u1"]);
    await click("remind");
    expect(saved.at(-1)).toMatchObject({ exempt_role_ids: ["r1", "r2"], exempt_user_ids: ["u1"], remind: false });
});

test("without a log channel it says the report isn't posted", async () => {
    expect(text((await open(minimum, null)).fake.lastPayload())).toContain("pick a log channel");
    expect(text((await open(minimum)).fake.lastPayload())).toContain("Posted in <#log>");
});

test("Who is below opens this week and comes back; Remove asks first", async () => {
    const { fake, click, removed } = await open(minimum);
    await click("report");
    expect(text(fake.lastPayload())).toContain("Weekly minimum, this week");
    await click("back");
    expect(text(fake.lastPayload())).toContain("Exempt");
    await click("remove");
    expect(removed()).toBe(0);
    expect(text(fake.lastPayload())).toContain("Remove the weekly minimum?");
});

test("a week that closes while the menu is open stays closed after a change", async () => {
    const { saved, click, form, closeWeek } = await open(minimum);
    const next = new Date("2027-01-02T22:00:00Z");
    closeWeek(next);
    await click("exemptRoles", ["r1"]);
    await form({ target: "10h", hour: "22" });
    await click("remind");
    expect(saved.map((m) => m.next_close_at)).toEqual([next, next, next]);
});
