import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import * as realConnection from "@/database/connection";

let categoryRows: unknown[] = [];
const sqls: string[] = [];
let times = { session_gap_threshold_s: 1200, idle_threshold_s: 1800, inactive_threshold_s: 86400 };

mock.module("@/database/connection", () => ({
    ...realConnection,
    query: async (sql: string) => {
        sqls.push(sql);
        if (sql.includes("bh_guild_categories")) return { rows: categoryRows, rowCount: categoryRows.length };
        if (sql.includes("bh_guild_roles")) {
            return { rows: [{ active_role_id: null, idle_role_id: null, inactive_role_id: null }], rowCount: 1 };
        }
        return { rows: [{ guild_id: "g", ...times }], rowCount: 1 };
    },
}));

import type * as Repo from "./guilds.repository";

let repo: typeof Repo;
beforeAll(async () => {
    repo = await import("./guilds.repository");
});

afterAll(() => mock.module("@/database/connection", () => realConnection));
beforeEach(() => repo.invalidateGuildConfigCache("g"));

test("isGuildReady: a category with no status roles is ready", async () => {
    categoryRows = [{ discord_category_id: "c1" }];
    expect(await repo.isGuildReady("g")).toEqual({ ready: true, hasCategory: true });
});

test("resetGuildConfig clears the log channel", async () => {
    sqls.length = 0;
    await repo.resetGuildConfig("g");
    expect(sqls.some((s) => s.includes("UPDATE bh_guilds") && s.includes("log_channel_id = NULL"))).toBe(true);
});

test("isGuildReady: no category is not ready", async () => {
    categoryRows = [];
    expect(await repo.isGuildReady("g")).toEqual({ ready: false, hasCategory: false });
});

test("activity times stored under the minimum count as the minimum, others stay", async () => {
    times = { session_gap_threshold_s: 1, idle_threshold_s: 60, inactive_threshold_s: 120 };
    expect(await repo.getOrCreateGuildConfig("g")).toMatchObject({
        session_gap_threshold_s: 300,
        idle_threshold_s: 300,
        inactive_threshold_s: 3600,
    });
    times = { session_gap_threshold_s: 900, idle_threshold_s: 301, inactive_threshold_s: 7200 };
    repo.invalidateGuildConfigCache("g");
    expect(await repo.getOrCreateGuildConfig("g")).toMatchObject(times);
});
