import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import * as realConnection from "@/database/connection";

const sent: string[] = [];
let nextRows: unknown[] = [];
let sentParams: unknown[] = [];

mock.module("@/database/connection", () => ({
    ...realConnection,
    query: async (sql: string, params: unknown[] = []) => {
        sentParams = params;
        sent.push(sql);
        return { rows: nextRows, rowCount: nextRows.length };
    },
}));

import { VoteStatus } from "../types";
import type * as Repo from "./activity.repository";

let repo: typeof Repo;
beforeAll(async () => {
    repo = await import("./activity.repository");
});

afterAll(() => mock.module("@/database/connection", () => realConnection));
beforeEach(() => {
    sent.length = 0;
    nextRows = [];
});

test("every count query excludes fake finds", async () => {
    const calls: Array<() => Promise<unknown>> = [
        () => repo.getBiomeCounts(1),
        () => repo.getBiomeCountsInRange(1, new Date(), new Date()),
        () => repo.getBiomeCountForUser(1, "GLITCHED"),
        () => repo.getGuildBiomeCounts("g"),
        () => repo.getBiomeTopContributors("g"),
        () => repo.getGuildBiomeFindStats("g", "GLITCHED", null),
    ];
    for (const call of calls) {
        sent.length = 0;
        await call();
        expect(sent).toHaveLength(1);
        expect(sent[0]).toContain(repo.NOT_FAKE_SQL);
    }
});

test("getRareFinds includes denied votes whose event is gone", async () => {
    const created = new Date("2026-01-01T10:00:00Z");
    nextRows = [
        {
            event_id: null,
            biome: "GLITCHED",
            at: created,
            macro_message_id: null,
            macro_channel_id: null,
            vote_id: "abc",
            status: "admin_denied",
            decided_by: "9",
            vote_channel_id: "c1",
            vote_message_id: "m1",
            jump_link: "https://discord.com/channels/g/c/x",
            real: "1",
            fake: "2",
        },
    ];
    const finds = await repo.getRareFinds(1, ["GLITCHED"]);
    expect(sent[0]).toContain("event_id IS NULL");
    expect(sent[0]).not.toContain(repo.NOT_FAKE_SQL);
    expect(finds).toHaveLength(1);
    expect(finds[0]?.eventId).toBeNull();
    expect(finds[0]?.at).toBe(created);
    expect(finds[0]?.vote).toMatchObject({ id: "abc", status: "admin_denied", real: 1, fake: 2 });
});

test("getRareFinds queries the newest vote per event, newest find first, with [userId, rareBiomes]", async () => {
    await repo.getRareFinds(7, ["GLITCHED", "SINGULARITY"]);
    expect(sentParams).toEqual([7, ["GLITCHED", "SINGULARITY"]]);
    expect(sent[0]).toMatch(
        /LATERAL \(\s*SELECT \* FROM bh_biome_votes v WHERE v\.event_id = e\.id ORDER BY v\.created_at DESC LIMIT 1\s*\) v/,
    );
    expect(sent[0]).toMatch(/ORDER BY at DESC\s*$/);
});

test("getRareFinds maps int8 ids and counts to numbers, with and without a vote", async () => {
    const at = new Date("2026-01-02T10:00:00Z");
    const base = { biome: "GLITCHED", at, macro_message_id: "111", macro_channel_id: "222" };
    nextRows = [
        {
            ...base,
            event_id: "42",
            vote_id: "abc",
            status: "community_fake",
            decided_by: null,
            vote_channel_id: "c1",
            vote_message_id: "m1",
            jump_link: "https://j/1",
            real: "3",
            fake: "5",
        },
        {
            ...base,
            event_id: "43",
            vote_id: null,
            status: null,
            decided_by: null,
            vote_channel_id: null,
            vote_message_id: null,
            jump_link: null,
            real: "0",
            fake: "0",
        },
    ];
    const finds = await repo.getRareFinds(1, ["GLITCHED"]);
    expect(finds[0]?.eventId).toBe(42);
    expect(finds[0]?.macroMessageId).toBe("111");
    expect(finds[0]?.macroChannelId).toBe("222");
    expect(finds[0]?.vote).toEqual({
        id: "abc",
        status: VoteStatus.COMMUNITY_FAKE,
        decidedBy: null,
        channelId: "c1",
        messageId: "m1",
        jumpLink: "https://j/1",
        real: 3,
        fake: 5,
    });
    expect(finds[1]?.eventId).toBe(43);
    expect(finds[1]?.vote).toBeNull();
});

test("getSessionInGuild scopes the session to the guild through its user", async () => {
    nextRows = [{ id: 7, user_id: 1, discord_user_id: "u1" }];
    const row = await repo.getSessionInGuild("g1", 7);
    expect(row?.discord_user_id).toBe("u1");
    expect(sent[0]).toContain("JOIN bh_users");
    expect(sent[0]).toContain("u.guild_id = $2");
    expect(sentParams).toEqual([7, "g1"]);

    nextRows = [];
    expect(await repo.getSessionInGuild("g2", 7)).toBeNull();
});

test("session queries return numeric ids from the string BIGSERIAL rows", async () => {
    const row = { id: "14", user_id: "3", started_at: new Date(), ended_at: new Date(), duration_seconds: 5 };
    nextRows = [row];
    expect((await repo.getRecentSessions(3, 10))[0]).toMatchObject({ id: 14, user_id: 3 });
    expect((await repo.getSessionInGuild("g", 14))?.id).toBe(14);
    expect((await repo.getLatestSessionForUser(3))?.id).toBe(14);
    expect((await repo.getLongestSessions("g", 5))[0].id).toBe(14);
});

test("lockNewestFinds only takes counted (non-fake) finds, and locks them", async () => {
    let sql = "";
    const client = {
        query: async (text: string) => {
            sql = text;
            return { rows: [{ id: 3 }] };
        },
    } as never;
    expect(await repo.lockNewestFinds(client, 1, "GLITCHED", 1)).toEqual([3]);
    expect(sql).toContain(repo.NOT_FAKE_SQL);
    expect(sql).toContain("FOR UPDATE OF e");
});

test("getNewestRareFinds limits in the SQL, and only looks inside the range", async () => {
    await repo.getNewestRareFinds(7, ["GLITCHED"], 500);
    expect(sent[0]).toMatch(/ORDER BY at DESC LIMIT \$5\s*$/);
    expect(sentParams).toEqual([7, ["GLITCHED"], null, null, 500]);
});
