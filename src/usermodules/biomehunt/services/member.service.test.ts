import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import * as realConnection from "@/database/connection";

interface Call {
    sql: string;
    params: unknown[];
}

let calls: Call[] = [];
let biomeCount = 0;
let sessionRowsDeleted = 0;
let holdsRoles = true;

function respond(sql: string, params: unknown[] = []) {
    calls.push({ sql, params });
    if (sql.includes("CROSS JOIN LATERAL")) return { rows: [{ guild_id: "g", discord_user_id: "u", role_id: "timed" }], rowCount: 1 };
    if (sql.includes("FOR UPDATE OF e")) return { rows: [{ id: 1 }, { id: 2 }], rowCount: 2 };
    if (sql.includes("DELETE FROM bh_biome_rewards")) {
        return {
            rows: [
                { seeds_awarded: 10, xp_awarded: 20, badge_awarded: "GLITCHED" },
                { seeds_awarded: 20, xp_awarded: 30, badge_awarded: null },
            ],
            rowCount: 2,
        };
    }
    if (sql.includes("FROM bh_user_macro_channels WHERE")) return { rows: [{ channel_id: "chan", webhook_id: "w" }], rowCount: 1 };
    if (sql.includes("FROM bh_users WHERE guild_id")) return { rows: [{ id: 7, guild_id: "g", discord_user_id: "u" }], rowCount: 1 };
    if (sql.includes("FROM bh_users WHERE id")) {
        if (sql.includes("FOR UPDATE")) return { rows: [{ seeds: 120, xp: 340 }], rowCount: 1 };
        return { rows: [{ id: 7, guild_id: "g", discord_user_id: "u" }], rowCount: 1 };
    }
    if (sql.includes("FROM bh_guild_badge_roles")) return { rows: [{ badge: "GLITCHED", role_id: "role-badge" }], rowCount: 1 };
    if (sql.includes("DELETE FROM bh_user_badges") && !holdsRoles) return { rows: [], rowCount: 0 };
    if (sql.includes("DELETE FROM bh_user_quota_roles") && !holdsRoles) return { rows: [], rowCount: 0 };
    if (sql.includes("DELETE FROM bh_user_badges")) return { rows: [{ badge: "GLITCHED" }, { badge: "other" }], rowCount: 2 };
    if (sql.includes("DELETE FROM bh_user_quota_roles")) return { rows: [{ role_id: "role-quota" }], rowCount: 1 };
    if (sql.includes("DELETE FROM bh_activity_events") && sql.includes("RETURNING event_type")) {
        return { rows: [{ event_type: "started" }, { event_type: "ended" }, { event_type: "started" }], rowCount: 3 };
    }
    if (sql.includes("DELETE FROM bh_activity_sessions")) return { rows: [], rowCount: sessionRowsDeleted };
    if (sql.includes("COUNT(*) AS count FROM bh_activity_events")) return { rows: [{ count: String(biomeCount) }], rowCount: 1 };
    if (sql.includes("INSERT INTO bh_activity_events")) return { rows: [{ id: 1 }, { id: 2 }], rowCount: 2 };
    if (sql.includes("DELETE FROM bh_activity_events")) return { rows: [{ id: 1 }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
}

mock.module("@/database/connection", () => ({
    ...realConnection,
    query: async (sql: string, params?: unknown[]) => respond(sql, params),
    transaction: (fn: (c: unknown) => Promise<unknown>) => fakeTransaction(fn as never),
}));

const fakeTransaction = (async (fn: (c: unknown) => Promise<unknown>) =>
    fn({ query: async (sql: string, params?: unknown[]) => respond(sql, params) })) as unknown as typeof realConnection.transaction;

import { ROLE_JOBS_OUTLIVE_PROFILE } from "../migrations";
import { deleteMemberEverything, deleteSessions, resetMemberProgress, setBiomeCount, unlinkMember } from "./member.service";

afterAll(() => mock.module("@/database/connection", () => realConnection));
beforeEach(() => {
    calls = [];
    biomeCount = 0;
    sessionRowsDeleted = 0;
    holdsRoles = true;
});

const sqlOf = () => calls.map((c) => c.sql).join("\n");

test("resetMemberProgress: returns totals counted before deleting", async () => {
    sessionRowsDeleted = 4;
    expect(await resetMemberProgress("g", "u", fakeTransaction)).toEqual({ sessions: 4, finds: 2, badges: 2, seeds: 120, xp: 340 });
});

test("resetMemberProgress: zeroes seeds and xp, never touches the macro channel or flower", async () => {
    await resetMemberProgress("g", "u", fakeTransaction);
    const sql = sqlOf();
    expect(sql).toContain("SET seeds = 0, xp = 0");
    expect(sql).not.toContain("bh_user_macro_channels");
    expect(sql).not.toContain("flower");
    expect(sql).not.toContain("DELETE FROM bh_users");
});

test("resetMemberProgress: queues removal of held badge and quota roles", async () => {
    await resetMemberProgress("g", "u", fakeTransaction);
    const jobs = calls.filter((c) => c.sql.includes("INSERT INTO bh_role_jobs")).map((c) => c.params.slice(0, 4));
    expect(jobs).toEqual([
        ["g", 7, "role-quota", "remove"],
        ["g", 7, "role-badge", "remove"],
    ]);
});

test("deleteSessions: scopes the delete to the user and skips an empty list", async () => {
    sessionRowsDeleted = 1;
    expect(await deleteSessions(7, [1, 2])).toBe(1);
    expect(calls[0].params).toEqual([7, [1, 2]]);
    calls = [];
    expect(await deleteSessions(7, [])).toBe(0);
    expect(calls).toHaveLength(0);
});

test("setBiomeCount: adds the difference when going up", async () => {
    biomeCount = 3;
    await setBiomeCount(7, "GLITCHED", 5);
    const insert = calls.find((c) => c.sql.includes("INSERT INTO bh_activity_events"));
    expect((insert?.params[2] as string[]).length).toBe(2);
});

test("setBiomeCount: going down takes back the Seeds and XP before the finds go", async () => {
    biomeCount = 5;
    await setBiomeCount(7, "GLITCHED", 2);
    expect(calls.find((c) => c.sql.includes("FOR UPDATE OF e"))?.params).toEqual([7, "GLITCHED", 3]);
    const at = (part: string) => calls.findIndex((c) => c.sql.includes(part));
    expect(calls.find((c) => c.sql.includes("seeds + $2"))?.params).toEqual([7, -30, -50]);
    // Deleting a find deletes its reward with it, and then nothing says what to take back.
    expect(at("DELETE FROM bh_biome_rewards")).toBeLessThan(at("DELETE FROM bh_activity_events"));
    expect(at("bh_user_badges")).toBe(-1);
});

/** A bot whose channel delete fails with `code`, or works when null. */
const bot = (code: number | null) =>
    ({
        channels: {
            fetch: async () => ({
                delete: async () => {
                    calls.push({ sql: "discord delete", params: [] });
                    if (code) throw Object.assign(new Error("no"), { code });
                },
            }),
        },
    }) as never;

for (const [name, run] of [
    ["unlink", unlinkMember],
    ["delete everything", deleteMemberEverything],
] as const) {
    test(`${name}: when Discord refuses, the channel is named and nothing is lost`, async () => {
        await expect(run(bot(50013), "g", "u")).rejects.toThrow("I couldn't delete <#chan>: I'm missing **Manage Channels** there.");
        expect(sqlOf()).not.toMatch(/DELETE FROM bh_(users|user_macro_channels)/);
    });

    test(`${name}: a channel already gone is no failure, and the channel goes before the data`, async () => {
        for (const code of [10003, null]) {
            calls = [];
            await run(bot(code), "g", "u");
            const order = calls
                .map((c) => c.sql)
                .filter((s) => s === "discord delete" || /DELETE FROM bh_(users|user_macro_channels)/.test(s));
            expect(order).toHaveLength(2);
            expect(order[0]).toBe("discord delete");
        }
    });
}

test("setBiomeCount: does nothing when the count already matches", async () => {
    biomeCount = 4;
    await setBiomeCount(7, "GLITCHED", 4);
    expect(calls.some((c) => c.sql.includes("INSERT") || c.sql.includes("DELETE"))).toBe(false);
});

test("resetMemberProgress: queues no role jobs when the member holds no badges or quota roles", async () => {
    holdsRoles = false;
    const totals = await resetMemberProgress("g", "u", fakeTransaction);
    expect(totals.badges).toBe(0);
    expect(calls.some((c) => c.sql.includes("INSERT INTO bh_role_jobs"))).toBe(false);
});

test("delete everything: the roles they hold are queued for removal before the profile goes, and the jobs outlive it", async () => {
    await deleteMemberEverything(bot(null), "g", "u");
    const at = (part: string) => calls.findIndex((c) => c.sql.includes(part));
    expect(calls[at("INSERT INTO bh_role_jobs")]?.params.slice(0, 4)).toEqual(["g", 7, "timed", "remove"]);
    expect(at("INSERT INTO bh_role_jobs")).toBeLessThan(at("DELETE FROM bh_users"));
    expect(ROLE_JOBS_OUTLIVE_PROFILE).toMatch(/REFERENCES bh_users\(id\) ON DELETE SET NULL/);
});
