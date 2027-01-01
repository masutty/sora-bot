import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as users from "../repository/users.repository";
import * as log from "./guild-log.service";
import { ignoreIfLeft, memberCameBack, memberLeft, reconcileMembers } from "./member-left.service";

const client = { users: { fetch: async () => ({ username: "some_one" }) } } as never;

let spies: Array<{ mockRestore(): void }>;
let logs: string[];
let posts: number;
let marked: Array<[string, string[], Date?]>;

beforeEach(() => {
    logs = [];
    posts = 0;
    marked = [];
    spies = [
        spyOn(users, "markMembersLeft").mockImplementation(async (_g, ids, at) => void marked.push(["left", ids, at])),
        spyOn(users, "markMembersPresent").mockImplementation(async (_g, ids) => void marked.push(["present", ids])),
        spyOn(users, "getUserById").mockResolvedValue({ id: 1, discord_user_id: "m" } as never),
        spyOn(users, "getUserByDiscordId").mockResolvedValue({ id: 1 } as never),
        spyOn(users, "getMacroChannelByUserId").mockResolvedValue({ channel_id: "c" } as never),
        spyOn(log, "guildLog").mockImplementation(async (_client, _guild, entry) => void logs.push(`${entry.title}\n${entry.body}`)),
    ];
});
afterEach(() => {
    for (const spy of spies) spy.mockRestore();
    memberCameBack("g", "m");
});

function guild(fetchCode: number | null, cached = false) {
    let fetches = 0;
    const value = {
        id: "g",
        members: {
            cache: new Set(cached ? ["m"] : []),
            fetch: async () => {
                fetches++;
                if (fetchCode !== null) throw Object.assign(new Error("failed"), { code: fetchCode });
            },
        },
        channels: { fetch: async () => ({ isSendable: () => true, send: async () => void posts++ }) },
    };
    return { value: value as never, fetches: () => fetches };
}

test("finds of a member who left are ignored, and reported once", async () => {
    const g = guild(10007);
    expect(await ignoreIfLeft(client, g.value, 1, "c")).toBe(true);
    expect(await ignoreIfLeft(client, g.value, 1, "c")).toBe(true);
    await memberLeft(client, g.value, "m");
    expect(g.fetches()).toBe(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toStartWith("👋 some\\_one left the server\nTheir macro in <#c> no longer counts.");
    expect(posts).toBe(1);
});

test("their finds count again when they come back, and an outage never costs anyone a find", async () => {
    await memberLeft(client, guild(10007).value, "m");
    memberCameBack("g", "m");
    expect(await ignoreIfLeft(client, guild(null).value, 1, "c")).toBe(false);
    expect(await ignoreIfLeft(client, guild(500).value, 1, "c")).toBe(false);
    expect(await ignoreIfLeft(client, guild(10007, true).value, 1, "c")).toBe(false);
});

test("a member without a macro channel leaves without a word", async () => {
    spies.push(spyOn(users, "getMacroChannelByUserId").mockResolvedValue(null));
    await memberLeft(client, guild(10007).value, "m");
    expect([logs.length, posts]).toEqual([0, 0]);
    expect(marked).toEqual([["left", ["m"], expect.any(Date)]]);
});

/** A guild where `present` are the members; `failAt` is the request that fails, counting from 1. */
function reconciled(present: string[], failAt = 0) {
    const asked: number[] = [];
    const value = {
        id: "g",
        members: {
            fetch: async ({ user }: { user: string[] }) => {
                asked.push(user.length);
                if (asked.length === failAt) throw new Error("timed out");
                return new Map(user.filter((id) => present.includes(id)).map((id) => [id, {}]));
            },
        },
    };
    return { value: value as never, asked };
}

const profiles = (count: number) => Array.from({ length: count }, (_, i) => ({ discord_user_id: `u${i}` }) as never);

test("the boot check asks for 100 ids at a time, and writes each answer as it comes", async () => {
    spies.push(spyOn(users, "getUsersForGuild").mockResolvedValue(profiles(101)));
    const g = reconciled(["u0"]);
    await reconcileMembers(g.value);
    expect(g.asked).toEqual([100, 1]);
    expect(marked[0]?.[1]).toHaveLength(99);
    expect(marked[0]?.[2]).toEqual(users.LEFT_AT_UNKNOWN);
    expect(marked[1]).toEqual(["present", ["u0"]]);
    expect(marked[2]?.[1]).toEqual(["u100"]);
});

test("the boot check keeps what it wrote before a request failed", async () => {
    spies.push(spyOn(users, "getUsersForGuild").mockResolvedValue(profiles(101)));
    await expect(reconcileMembers(reconciled([], 2).value)).rejects.toThrow("timed out");
    expect(marked.map((m) => m[1].length)).toEqual([100, 0]);
});

test("the boot check leaves alone who left or came back while it was asking", async () => {
    spies.push(spyOn(users, "getUsersForGuild").mockResolvedValue(profiles(3)));
    const g = {
        id: "g",
        members: {
            // Both events land after Discord answered: u0 was still there, u1 was not.
            fetch: async () => {
                await memberLeft(client, guild(10007).value, "u0");
                memberCameBack("g", "u1");
                return new Map([["u0", {}]]);
            },
        },
    };
    spies.push(spyOn(users, "getMacroChannelByUserId").mockResolvedValue(null));
    await reconcileMembers(g as never);
    expect(marked).toEqual([
        ["left", ["u0"], expect.any(Date)],
        ["left", ["u2"], users.LEFT_AT_UNKNOWN],
        ["present", []],
    ]);
});

test("a member wrongly marked as gone is put back by their next find", async () => {
    spies.push(spyOn(users, "getUserById").mockResolvedValue({ id: 1, discord_user_id: "m", left_at: new Date() } as never));
    for (const g of [guild(10007, true), guild(null)]) {
        marked = [];
        expect(await ignoreIfLeft(client, g.value, 1, "c")).toBe(false);
        expect(marked).toEqual([["present", ["m"]]]);
    }
});

test("Discord is asked again after a while, so a return without an event doesn't cost finds until a restart", async () => {
    const now = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(now);
    spies.push(clock);
    expect(await ignoreIfLeft(client, guild(10007).value, 1, "c")).toBe(true);
    const back = guild(null);
    expect(await ignoreIfLeft(client, back.value, 1, "c")).toBe(true);
    clock.mockReturnValue(now + 11 * 60_000);
    expect(await ignoreIfLeft(client, back.value, 1, "c")).toBe(false);
    expect([back.fetches(), logs.length]).toEqual([1, 1]);
});
