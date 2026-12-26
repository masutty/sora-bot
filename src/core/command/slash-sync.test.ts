import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { InteractionContextType } from "discord.js";
import type { CommandDefinition } from "@/types";
import { Logger } from "@/utils/logging";
import { cacheModule, registerToggle, setBotWideSwitch, setCachedModules } from "../modules/module-state";
import { createSlashSync, devBodies, globalBodies, guildBodies, type SlashBody, tooLongToWait } from "./slash-sync";

const cmd = (name: string, cog: string, extra: Partial<CommandDefinition> = {}) =>
    ({ name, description: name, cog, run: async () => {}, ...extra }) as CommandDefinition;

const commands = [
    cmd("help", "core"),
    cmd("bh", "t-on", { guildOnly: true }),
    cmd("ban", "t-off", { guildOnly: true }),
    cmd("make", "t-off"),
    cmd("owner", "t-off", { botOwnerOnly: true }),
    cmd("bclear", "t-off", { modes: "prefix" }),
];
const names = (body: SlashBody[]) => body.map((b) => b.name);

let logError: ReturnType<typeof spyOn>;
beforeEach(() => {
    logError = spyOn(Logger.prototype, "error").mockImplementation(() => {});
    registerToggle("t-on", { default: true });
    registerToggle("t-off", { default: false });
});
afterEach(() => {
    logError.mockRestore();
    registerToggle("t-on", undefined);
    registerToggle("t-off", undefined);
    setCachedModules([]);
});

test("a cog the owner switched off is listed nowhere, until it is back on", () => {
    const all = () => [names(globalBodies(commands)), names(guildBodies(commands, "g")), names(devBodies(commands, "g"))];
    const before = all();
    setBotWideSwitch("t-on", false);
    setBotWideSwitch("t-off", false);
    try {
        for (const list of all()) expect(list.filter((n) => commands.find((c) => c.name === n)?.cog?.startsWith("t-"))).toEqual([]);
        setBotWideSwitch("t-on", true);
        setBotWideSwitch("t-off", undefined);
        expect(all()).toEqual(before);
    } finally {
        setBotWideSwitch("t-on", undefined);
        setBotWideSwitch("t-off", undefined);
    }
});

test("global: commands of always-on cogs, plus a DM-only copy of module commands that work there", () => {
    const body = globalBodies(commands);
    expect(names(body)).toEqual(["help", "make", "owner"]);
    expect(body.find((b) => b.name === "owner")?.contexts).toEqual([InteractionContextType.BotDM]);
    expect(body.find((b) => b.name === "make")?.contexts).toEqual([InteractionContextType.BotDM]);
    expect(body.find((b) => b.name === "help")?.contexts).toBeUndefined();
});

test("only a userInstall command is offered to accounts, and it is always global", () => {
    const body = globalBodies([...commands, cmd("time", "core", { userInstall: true })]);
    expect(body.find((b) => b.name === "time")).toMatchObject({ integration_types: [0, 1], contexts: [0, 1, 2] });
    for (const b of body.filter((b) => b.name !== "time")) expect(b.integration_types).toEqual([0]);
    expect(names(devBodies([cmd("time", "core", { userInstall: true })], "g"))).toEqual([]);
    expect(guildBodies(commands, "g").every((b) => !("integration_types" in b))).toBe(true);
});

test("a server gets only the modules it has on, without contexts", () => {
    expect(names(guildBodies(commands, "g"))).toEqual(["bh"]);
    cacheModule("g", "t-off", true);
    const body = guildBodies(commands, "g");
    expect(names(body)).toEqual(["bh", "ban", "make", "owner"]);
    expect(body.every((b) => !("contexts" in b))).toBe(true);
});

test("the development server gets everything that is on, in one body", () => {
    expect(names(devBodies(commands, "g"))).toEqual(["help", "bh"]);
});

function setup(over: { guilds?: string[]; dev?: string; fails?: string[] } = {}) {
    const sent: { to: string; names: string[] }[] = [];
    const hashes = new Map<string, string>();
    const timers: (() => void)[] = [];
    const sync = createSlashSync({
        commands: () => commands,
        guildIds: () => over.guilds ?? ["a", "b"],
        devGuildId: over.dev,
        putGlobal: async (body) => void sent.push({ to: "global", names: names(body) }),
        addGlobal: async (body) => void sent.push({ to: "added", names: names(body) }),
        async putGuild(id, body) {
            if (over.fails?.includes(id)) throw new Error("Missing Access");
            sent.push({ to: id, names: names(body) });
        },
        loadHashes: async () => new Map(hashes),
        saveHash: async (id, hash) => void hashes.set(id, hash),
        after: (_ms, fn) => void timers.push(fn),
    });
    return { sync, sent, hashes, timers };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("servers are sent before the global set", async () => {
    const { sync, sent } = setup();
    expect(await sync.syncAll()).toEqual([]);
    expect(sent.map((s) => s.to)).toEqual(["a", "b", "global"]);
});

test("a second boot sends only the servers that changed, and force sends all", async () => {
    const { sync, sent } = setup();
    await sync.syncAll();
    sent.length = 0;
    cacheModule("b", "t-off", true);
    await sync.syncAll();
    expect(sent.map((s) => s.to)).toEqual(["b", "global"]);
    sent.length = 0;
    await sync.syncAll({ force: true });
    expect(sent.map((s) => s.to)).toEqual(["a", "b", "global"]);
});

test("one server failing doesn't stop the others, and it is tried again", async () => {
    const over = { fails: ["a"] };
    const { sync, sent, hashes } = setup(over);
    expect(await sync.syncAll()).toEqual(["a"]);
    expect(sent.map((s) => s.to)).toEqual(["b", "global"]);
    expect(hashes.has("a")).toBe(false);
    over.fails = [];
    sent.length = 0;
    expect(await sync.syncAll()).toEqual([]);
    expect(sent.map((s) => s.to)).toEqual(["a", "global"]);
});

test("quick switches become one sync with the final state", async () => {
    const { sync, sent, timers } = setup();
    for (const on of [true, false, true]) {
        cacheModule("a", "t-off", on);
        sync.requestSync("a");
    }
    expect(timers).toHaveLength(1);
    timers[0]?.();
    await settle();
    expect(sent).toEqual([{ to: "a", names: ["bh", "ban", "make", "owner"] }]);
});

test("a short rate limit is waited out, a long one fails that server", () => {
    expect(tooLongToWait({ retryAfter: 5_000 })).toBe(false);
    expect(tooLongToWait({ retryAfter: 3_600_000 })).toBe(true);
});

test("in development only the development server is touched", async () => {
    const { sync, sent } = setup({ dev: "a" });
    await sync.syncAll();
    await sync.syncGuild("b");
    expect(sent.map((s) => s.to)).toEqual(["a", "added"]);
    expect(sent[1]?.names).toEqual([]);
});
