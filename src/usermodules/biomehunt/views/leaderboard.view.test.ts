import { expect, test } from "bun:test";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { NO_PINGS } from "@/utils/format";
import type { LeaderboardMetric, LeaderboardPeriod, LeaderboardRow } from "../repository/leaderboard.repository";
import { formatHoursMinutes, type LeaderboardDeps, leaderboardView, sortBiomeFilters } from "./leaderboard.view";

const VIEWER = "u7";

type Json = {
    custom_id?: string;
    type?: number;
    label?: string;
    content?: string;
    options?: Array<{ label: string; value: string; default?: boolean }>;
    components?: Json[];
    accessory?: Json;
};

/** Every component on the message, as plain JSON, depth-first - same local test glue as flags.view.test.ts. */
function flatten(payload: ViewPayload): Json[] {
    const out: Json[] = [];
    const walk = (node: unknown) => {
        if (node === null || typeof node !== "object") return;
        const json = typeof (node as { toJSON?: unknown }).toJSON === "function" ? (node as { toJSON(): unknown }).toJSON() : node;
        if (Array.isArray(json)) {
            for (const child of json) walk(child);
            return;
        }
        const obj = json as Json;
        out.push(obj);
        walk(obj.components);
        walk(obj.accessory);
    };
    walk(payload.components);
    return out;
}

const text = (payload: ViewPayload) =>
    flatten(payload)
        .map((c) => c.content ?? "")
        .filter(Boolean)
        .join("\n");

const find = (payload: ViewPayload, key: string) => flatten(payload).find((c) => c.custom_id?.endsWith(`:${key}`));

const members = (count: number, value = (i: number) => 100 - i): LeaderboardRow[] =>
    Array.from({ length: count }, (_, i) => ({ discordUserId: `u${i + 1}`, value: value(i) }));

type Data = Partial<Record<LeaderboardMetric, LeaderboardRow[]>>;
type Filters = Partial<Record<"biomes" | "merchants", string[]>>;

/** Deps that never touch the DB - they answer from `data` and record what was loaded. */
function fakeDeps(data: Data = {}, filters: Filters = {}) {
    const loads: Array<[LeaderboardMetric, LeaderboardPeriod, string | null]> = [];
    const deps: LeaderboardDeps = {
        load: async (metric, period, filter) => {
            loads.push([metric, period, filter]);
            return data[metric] ?? [];
        },
        loadFilters: async (metric) => filters[metric] ?? [],
    };
    return { deps, loads };
}

async function open(rows: LeaderboardRow[], opts: { economy?: boolean; data?: Data; filters?: Filters } = {}) {
    const { deps, loads } = fakeDeps(opts.data, opts.filters);
    const fake = createFakeViewTransport();
    void fake.run(leaderboardView(deps), { viewerId: VIEWER, economy: opts.economy ?? true, rows }, VIEWER);
    await fake.flush();
    const pick = (key: string, value: string) => fake.emit(fake.click(key, VIEWER, [value]));
    const options = (key: string) => find(fake.lastPayload(), key)?.options?.map((o) => o.value);
    const selected = (key: string) => find(fake.lastPayload(), key)?.options?.find((o) => o.default)?.value;
    return { fake, loads, pick, options, selected, text: () => text(fake.lastPayload()) };
}

test("leaderboard: opens on Hours, last 7 days, with medals then numbers", async () => {
    const view = await open(members(5, (i) => 36_000 - i * 60));
    const t = view.text();
    expect(t).toStartWith("## Leaderboard\n");
    expect(t).not.toContain("Last 7 days");
    expect(t).toContain("🥇 <@u1> `10h 0m`");
    expect(t).toContain("🥈 <@u2> `9h 59m`");
    expect(t).toContain("🥉 <@u3> `9h 58m`");
    expect(t).toContain("`#4` <@u4> `9h 57m`");
    expect(view.selected("metric")).toBe("hours");
    expect(view.selected("period")).toBe("week");
    expect(view.options("metric")).toEqual(["hours", "rares", "session", "biomes", "merchants", "seeds"]);
});

test("leaderboard: everything but the page row is inside the container", async () => {
    const view = await open(members(11), { filters: { biomes: ["GLITCHED"] }, data: { biomes: members(11) } });
    await view.pick("metric", "biomes");
    const [container, pager, ...rest] = view.fake.lastPayload().components?.map((c) => (c as { toJSON(): Json }).toJSON()) as Json[];
    expect(rest).toEqual([]);
    const inside = (container.components ?? []).map(
        (c) => c.components?.[0]?.custom_id?.split(":").at(-1) ?? c.content?.slice(0, 2) ?? "-",
    );
    expect(inside).toEqual(["##", "metric", "filter", "period", "-", "🥇", "-", "**"]);
    expect(pager.components?.some((c) => c.custom_id?.endsWith(":next"))).toBe(true);
});

test("leaderboard: every payload pings nobody and no screen uses a middle dot", async () => {
    const view = await open(members(12), { data: { rares: members(12), seeds: members(12) } });
    for (const metric of ["rares", "seeds", "session", "biomes", "merchants", "hours"]) {
        await view.pick("metric", metric);
        expect(view.fake.lastPayload().allowedMentions).toEqual(NO_PINGS);
        expect(JSON.stringify(view.fake.lastPayload().components)).not.toContain("·");
    }
});

test("leaderboard: each ranking formats its value", async () => {
    const one = (value: number) => [{ discordUserId: "u1", value }];
    const view = await open(one(52_200), { data: { session: one(11_520), seeds: one(1234), rares: one(1500) } });
    expect(view.text()).toContain("<@u1> `14h 30m`");
    await view.pick("metric", "session");
    expect(view.text()).toContain("<@u1> `3h 12m`");
    await view.pick("metric", "seeds");
    expect(view.text()).toContain("<@u1> `1,234 🌱`");
    await view.pick("metric", "rares");
    expect(view.text()).toContain("<@u1> `1,500`");
});

test("leaderboard: formats macro time", () => {
    expect(formatHoursMinutes(52_200)).toBe("14h 30m");
    expect(formatHoursMinutes(2_700)).toBe("45m");
    expect(formatHoursMinutes(3_600)).toBe("1h 0m");
});

test("leaderboard: the viewer block shows the gap to the member above", async () => {
    const view = await open([], { data: { rares: members(8) } });
    await view.pick("metric", "rares");
    expect(view.text()).toContain("**You're #7** `94`\n1 behind <@u6>");
});

test("leaderboard: the gap is between the displayed durations", async () => {
    const above = (mine: number, theirs: number) => [
        { discordUserId: "u1", value: theirs },
        { discordUserId: VIEWER, value: mine },
    ];
    expect((await open(above(3_599, 3_600))).text()).toContain("**You're #2** `59m`\n1m behind <@u1>");
    expect((await open(above(3_600, 3_659))).text()).toContain("**You're #2** `1h 0m`\nTied with <@u1>");
    expect((await open(above(117_360, 130_380))).text()).toContain("3h 37m behind <@u1>");
});

test("leaderboard: first place has no second line, unranked has no block", async () => {
    const first = await open([{ discordUserId: VIEWER, value: 600 }]);
    expect(first.text().endsWith("**You're #1** `10m`")).toBe(true);

    const unranked = await open(members(3));
    expect(unranked.text()).not.toContain("You're");
});

test("leaderboard: empty state", async () => {
    const view = await open([]);
    expect(view.text()).toContain("Nobody yet.");
    expect(view.text()).not.toContain("You're");
    expect(find(view.fake.lastPayload(), "jump")).toBeUndefined();
});

test("leaderboard: 10 members per page and a page row from 11 on, the viewer block on each", async () => {
    const view = await open(members(12));
    expect(view.text()).toContain("<@u10>");
    expect(view.text()).not.toContain("<@u11> `");
    expect(find(view.fake.lastPayload(), "jump")?.label).toBe("1 / 2");
    await view.fake.emit(view.fake.click("next", VIEWER));
    expect(view.text()).toContain("`#11` <@u11> `1m`");
    expect(view.text()).not.toContain("<@u1> `");
    expect(view.text()).toContain("You're #7");

    const small = await open(members(10));
    expect(find(small.fake.lastPayload(), "jump")).toBeUndefined();
});

test("leaderboard: changing the period keeps the ranking and filter and goes back to page 1", async () => {
    const view = await open([], { data: { biomes: members(13) }, filters: { biomes: ["GLITCHED", "WINDY"] } });
    await view.pick("metric", "biomes");
    await view.pick("filter", "WINDY");
    await view.fake.emit(view.fake.click("next", VIEWER));
    await view.pick("period", "month");
    expect(view.loads.at(-1)).toEqual(["biomes", "month", "WINDY"]);
    expect([view.selected("metric"), view.selected("filter"), view.selected("period")]).toEqual(["biomes", "WINDY", "month"]);
    expect(find(view.fake.lastPayload(), "jump")?.label).toBe("1 / 2");
});

test("leaderboard: the filter is offered for Biomes and Merchants only", async () => {
    const view = await open(members(3), { filters: { biomes: ["GLITCHED", "WINDY"], merchants: ["JESTER", "GONE"] } });
    expect(find(view.fake.lastPayload(), "filter")).toBeUndefined();

    await view.pick("metric", "biomes");
    expect(find(view.fake.lastPayload(), "filter")?.options).toMatchObject([
        { label: "All biomes", value: "all", default: true },
        { label: "Glitched", value: "GLITCHED" },
        { label: "Windy", value: "WINDY" },
    ]);

    await view.pick("metric", "merchants");
    expect(find(view.fake.lastPayload(), "filter")?.options?.map((o) => o.label)).toEqual(["All merchants", "Jester", "GONE"]);

    for (const metric of ["hours", "rares", "session", "seeds"]) {
        await view.pick("metric", metric);
        expect(find(view.fake.lastPayload(), "filter")).toBeUndefined();
    }
});

test("leaderboard: no filter select when there is nothing to list", async () => {
    const view = await open(members(3));
    await view.pick("metric", "biomes");
    expect(find(view.fake.lastPayload(), "filter")).toBeUndefined();
    expect(view.text()).toContain("Nobody yet.");
});

test("leaderboard: the filter narrows the ranking, and a new ranking resets it and the page", async () => {
    const view = await open([], { data: { biomes: members(11), merchants: members(11) }, filters: { biomes: ["GLITCHED"] } });
    await view.pick("metric", "biomes");
    await view.fake.emit(view.fake.click("next", VIEWER));
    await view.pick("filter", "GLITCHED");
    expect(view.loads.at(-1)).toEqual(["biomes", "week", "GLITCHED"]);
    expect(find(view.fake.lastPayload(), "jump")?.label).toBe("1 / 2");

    await view.fake.emit(view.fake.click("next", VIEWER));
    await view.pick("metric", "merchants");
    expect(view.loads.at(-1)).toEqual(["merchants", "week", null]);
    expect(find(view.fake.lastPayload(), "jump")?.label).toBe("1 / 2");
    await view.pick("metric", "biomes");
    expect(view.selected("filter")).toBe("all");

    await view.pick("filter", "GLITCHED");
    await view.pick("filter", "all");
    expect(view.loads.at(-1)).toEqual(["biomes", "week", null]);
});

test("leaderboard: values that are not offered are ignored", async () => {
    const view = await open(members(3), { filters: { biomes: ["GLITCHED"] } });
    await view.pick("metric", "nope");
    await view.pick("period", "toString");
    expect(view.loads).toEqual([]);
    await view.pick("metric", "biomes");
    await view.pick("filter", "JESTER");
    expect(view.loads).toEqual([["biomes", "week", null]]);
});

test("leaderboard: the filter holds 25 options including All", async () => {
    const keys = Array.from({ length: 30 }, (_, i) => `B${i}`);
    const view = await open([], { filters: { biomes: keys } });
    await view.pick("metric", "biomes");
    expect(view.options("filter")).toEqual(["all", ...keys.slice(0, 24)]);
    await view.pick("filter", "B24");
    expect(view.loads).toEqual([["biomes", "week", null]]);
});

test("leaderboard: biomes list rares first, then the registry order, then unknown keys", () => {
    expect(sortBiomeFilters(["GONE", "SNOWY", "DREAMSPACE", "WINDY", "GLITCHED"])).toEqual([
        "GLITCHED",
        "DREAMSPACE",
        "WINDY",
        "SNOWY",
        "GONE",
    ]);
});

test("leaderboard: the Seeds ranking is hidden with the economy off", async () => {
    const view = await open(members(3), { economy: false });
    expect(view.options("metric")).toEqual(["hours", "rares", "session", "biomes", "merchants"]);
    await view.pick("metric", "seeds");
    expect(view.loads).toEqual([]);
});
