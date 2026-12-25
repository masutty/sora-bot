import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { ChannelType } from "discord.js";
import * as flags from "../repository/flags.repository";
import * as guilds from "../repository/guilds.repository";
import * as users from "../repository/users.repository";
import * as log from "./guild-log.service";
import { forgetMacroChannel, provisionMacroChannel } from "./macro-channel.service";
import * as access from "./staff-access.service";

/* Spies, not mock.module: bun shares one module registry across test files. */
let spies: Array<{ mockRestore(): void }> = [];
let calls: string[] = [];
let known = true;
let made: unknown[][] = [];

beforeEach(() => {
    calls = [];
    made = [];
    known = true;
    const user = { id: 7, flower: null } as never;
    const wipe = (name: string) => async () => {
        calls.push(name);
        return null;
    };
    spies = [
        spyOn(guilds, "isGuildReady").mockResolvedValue({ ready: true, hasCategory: true }),
        spyOn(guilds, "getOrCreateGuildConfig").mockResolvedValue({ auto_create_categories: true } as never),
        spyOn(guilds, "getEnabledCategories").mockResolvedValue([{ discord_category_id: "cat" }] as never),
        spyOn(guilds, "insertCategory").mockResolvedValue(undefined),
        spyOn(flags, "isFlagEnabled").mockResolvedValue(false),
        spyOn(users, "getUserByDiscordId").mockImplementation(async () => (known ? user : null)),
        spyOn(users, "ensureUser").mockResolvedValue(user),
        spyOn(users, "getMacroChannelByUserId").mockResolvedValue(null),
        spyOn(users, "createMacroChannel").mockResolvedValue({} as never),
        spyOn(users, "deleteUserCascade").mockImplementation(wipe("everything")),
        spyOn(users, "deleteMacroChannelOnly").mockImplementation(wipe("channel")),
        spyOn(log, "guildLog").mockResolvedValue(undefined),
        spyOn(access, "createMacroCategory").mockImplementation(async (...args) => {
            made.push(args.slice(1));
            return category("new", 0);
        }),
    ];
});
afterEach(() => {
    for (const spy of spies) spy.mockRestore();
    users.unregisterChannelByUserId(7);
});

const category = (id: string, size: number, hidden = false, usable = true) =>
    ({
        id,
        type: ChannelType.GuildCategory,
        children: { cache: { size } },
        permissionsFor: () => ({ has: () => usable }),
        permissionOverwrites: { cache: { filter: () => ({ map: () => [] }), get: () => ({ deny: { has: () => hidden } }) } },
    }) as never;

function setup(opts: { cat?: unknown; cat2?: unknown; dmFails?: boolean; fetchCode?: number } = {}) {
    const parents: string[] = [];
    const channel = {
        id: "made",
        createWebhook: async () => ({ id: "w", url: "https://discord.com/api/webhooks/1/x", delete: async () => {} }),
        delete: async () => {},
    };
    const guild = {
        id: "g",
        client: {},
        members: { me: {} },
        channels: {
            cache: new Map([...(opts.cat ? [["cat", opts.cat] as const] : []), ...(opts.cat2 ? [["cat2", opts.cat2] as const] : [])]),
            fetch: async () => {
                throw Object.assign(new Error("fetch failed"), { code: opts.fetchCode });
            },
            create: async (o: { parent: string }) => {
                parents.push(o.parent);
                return channel;
            },
        },
    };
    const send = async () => {
        if (opts.dmFails) throw new Error("Cannot send messages to this user");
    };
    const run = () => provisionMacroChannel(guild as never, { id: "u", user: { username: "u" }, send } as never);
    return { run, parents };
}

test("a failed DM keeps the history of a member who was already here", async () => {
    await expect(setup({ cat: category("cat", 1), dmFails: true }).run()).rejects.toThrow("couldn't send you a DM");
    expect(calls).toEqual(["channel"]);
});

test("a failed DM leaves nothing behind for a new member", async () => {
    known = false;
    await expect(setup({ cat: category("cat", 1), dmFails: true }).run()).rejects.toThrow("couldn't send you a DM");
    expect(calls).toEqual(["everything"]);
});

test("a new category copies the full one's permissions, or is private when none is left", async () => {
    const full = category("cat", 50);
    const t = setup({ cat: full });
    await t.run();
    expect(made).toEqual([["Biome Hunting Macros", full]]);
    expect(t.parents).toEqual(["new"]);
    await setup().run();
    expect(made[1]).toEqual(["Biome Hunting Macros", undefined]);
});

test("with a hidden and a public category full, the new one copies the hidden one", async () => {
    spies.push(
        spyOn(guilds, "getEnabledCategories").mockResolvedValue([{ discord_category_id: "cat" }, { discord_category_id: "cat2" }] as never),
    );
    const hidden = category("cat", 50, true);
    await setup({ cat: hidden, cat2: category("cat2", 50) }).run();
    expect(made).toEqual([["Biome Hunting Macros", hidden]]);
});

test("a member whose channel was deleted by hand gets a new one, and only then", async () => {
    spies.push(spyOn(users, "getMacroChannelByUserId").mockResolvedValue({ channel_id: "dead" } as never));
    const cat = category("cat", 1);
    // Any other error (an outage, no access) is not proof that it's gone.
    await expect(setup({ cat, fetchCode: 50001 }).run()).rejects.toThrow("already have a macro channel");
    expect(calls).toEqual([]);
    expect((await setup({ cat, fetchCode: 10003 }).run()).channelId).toBe("made");
    expect(calls).toEqual(["channel"]);
});

test("deleting a macro channel by hand unlinks its member; other channels don't matter", async () => {
    users.registerChannel("macro", { userId: 7, guildId: "g", webhookId: "w" });
    await forgetMacroChannel("chat");
    expect(calls).toEqual([]);
    await forgetMacroChannel("macro");
    expect(calls).toEqual(["channel"]);
});

test("a category the bot lost access to is skipped, and the admins are told when it's the only one", async () => {
    spies.push(
        spyOn(guilds, "getEnabledCategories").mockResolvedValue([{ discord_category_id: "cat" }, { discord_category_id: "cat2" }] as never),
    );
    const lost = category("cat", 1, true, false);
    const t = setup({ cat: lost, cat2: category("cat2", 1) });
    await t.run();
    expect(t.parents).toEqual(["cat2"]);
    // With automatic categories the bot makes one it can use.
    await setup({ cat: lost }).run();
    expect(made).toEqual([["Biome Hunting Macros", undefined]]);
    made.length = 0;
    spies.push(spyOn(guilds, "getOrCreateGuildConfig").mockResolvedValue({ auto_create_categories: false } as never));
    await expect(setup({ cat: lost }).run()).rejects.toThrow("I can't create channels in this server's macro category");
    expect(log.guildLog).toHaveBeenCalledTimes(1);
    expect(made).toEqual([]);
});
