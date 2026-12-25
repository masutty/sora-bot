import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as users from "../repository/users.repository";
import * as log from "./guild-log.service";
import { ignoreIfLeft, memberCameBack, memberLeft } from "./member-left.service";

const client = { users: { fetch: async () => ({ username: "some_one" }) } } as never;

let spies: Array<{ mockRestore(): void }>;
let logs: string[];
let posts: number;

beforeEach(() => {
    logs = [];
    posts = 0;
    spies = [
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
});
