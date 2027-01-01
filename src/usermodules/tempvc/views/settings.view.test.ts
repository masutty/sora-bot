import { expect, test } from "bun:test";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { defaultConfig } from "../settings";
import type { BlockRow, GuildConfig, NameRow } from "../types";
import { type SettingsDeps, settingsView } from "./settings.view";

const OWNER = "owner";

function nodes(payload: ViewPayload): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    const walk = (node: unknown) => {
        if (node === null || typeof node !== "object") return;
        const json = typeof (node as { toJSON?: unknown }).toJSON === "function" ? (node as { toJSON(): unknown }).toJSON() : node;
        if (Array.isArray(json)) return void json.forEach(walk);
        const obj = json as Record<string, unknown>;
        if (typeof obj.type === "number") out.push(obj);
        walk(obj.components);
        walk(obj.accessory);
    };
    walk(payload.components);
    return out;
}
const text = (p: ViewPayload) =>
    nodes(p)
        .map((n) => (typeof n.content === "string" ? n.content : ""))
        .join("\n");
const byKey = (p: ViewPayload, key: string) => nodes(p).find((n) => typeof n.custom_id === "string" && n.custom_id.endsWith(`:${key}`));

const block = (id: string, over: Partial<BlockRow> = {}): BlockRow => ({
    guild_id: "g",
    user_id: id,
    reason: null,
    blocked_by: "staff",
    expires_at: null,
    notified: false,
    ...over,
});

interface Options {
    config?: Partial<GuildConfig>;
    generators?: string[];
    names?: NameRow[];
    blocks?: BlockRow[];
    missing?: string[];
}

async function setup(opts: Options = {}) {
    let config: GuildConfig = { ...defaultConfig("g"), ...opts.config };
    let generators = opts.generators ?? ["gen"];
    let names = opts.names ?? [];
    let blocks = opts.blocks ?? [];
    const log: unknown[] = [];
    const deps: SettingsDeps = {
        viewer: { userName: "ana", userDisplay: "Ana", userId: "1" },
        getConfig: async () => config,
        async updateConfig(patch) {
            log.push(patch);
            config = { ...config, ...patch };
            return config;
        },
        generators: () => generators,
        async addGenerator(id) {
            generators = [...generators, id];
        },
        async removeGenerator(id) {
            generators = generators.filter((g) => g !== id);
        },
        isTempChannel: (id) => id === "temp",
        missingPerms: () => opts.missing ?? [],
        lacks: () => [],
        setterLacks: async () => [],
        listNames: async () => names,
        async clearName(id) {
            names = names.filter((n) => n.user_id !== id);
        },
        listBlocks: async () => blocks,
        async block(input) {
            log.push(input);
            blocks = [block(input.userId, { reason: input.reason }), ...blocks];
        },
        async unblock(id) {
            blocks = blocks.filter((b) => b.user_id !== id);
        },
        isBot: (id) => id === "bot",
    };
    const fake = createFakeViewTransport();
    void fake.run(settingsView(deps), undefined, OWNER);
    await fake.flush();
    const click = (key: string, values?: string[]) => fake.emit(fake.click(key, OWNER, values));
    /** Clicks `key` and submits the form it opens with `values`. */
    const submit = async (key: string, values: Record<string, string>, picked?: string[]) => {
        fake.modalResult = async () => ({ values, ack: fake.modalSubmit(OWNER) });
        await click(key, picked);
        await fake.flush();
    };
    return { fake, log, click, submit, screen: () => text(fake.lastPayload()) };
}

const many = (n: number) => Array.from({ length: n }, (_, i) => `id${i}`);

test("Home shows every setting with its value", async () => {
    const t = await setup({ blocks: [block("x")] });
    for (const line of [
        "**Generators:** 1",
        "**Channel names:** members choose",
        "**Channels per member:** 1",
        "**Channels in the server:** 20",
        "**Delete when empty:** right away",
        "**Alert channel:** Not set",
        "**Blocked members:** 1",
        "**Flags**",
    ])
        expect(t.screen()).toContain(line);
    expect(t.screen()).not.toContain("·");
});

test("no screen passes Discord's 40 components", async () => {
    const t = await setup({
        generators: many(7),
        names: many(7).map((user_id) => ({ user_id, name: "n" })),
        blocks: many(7).map((id) => block(id)),
    });
    expect(nodes(t.fake.lastPayload()).length).toBeLessThanOrEqual(40);
    for (const screen of ["generators", "names", "alert", "blocks"]) {
        await t.click(`open:${screen}`);
        expect(nodes(t.fake.lastPayload()).length).toBeLessThanOrEqual(40);
        await t.click("back");
    }
});

test("a limit takes a number or nothing, and refuses the rest", async () => {
    const t = await setup();
    await t.submit("memberLimit", { value: "3" });
    await t.submit("serverLimit", { value: "" });
    expect(t.log).toEqual([{ member_limit: 3 }, { server_limit: null }]);
    expect(t.screen()).toContain("**Channels in the server:** no limit");
    for (const value of ["0", "abc", "501", "1.5"]) await t.submit("memberLimit", { value });
    expect(t.log).toHaveLength(2);
    expect(t.fake.notifies).toHaveLength(4);
});

test("the delete delay takes 0 to 300 seconds", async () => {
    const t = await setup();
    await t.submit("emptyDelay", { value: "30" });
    expect(t.screen()).toContain("**Delete when empty:** after 30s");
    for (const value of ["301", "", "-1"]) await t.submit("emptyDelay", { value });
    expect(t.log).toEqual([{ empty_delay_s: 30 }]);
});

test("generators can be added and removed, but an open temp channel can't be one", async () => {
    const t = await setup({ missing: ["Move Members"] });
    await t.click("open:generators");
    expect(t.screen()).toContain("I need **Move Members** there.");
    await t.click("addGenerator", ["temp"]);
    expect(t.fake.notifies).toHaveLength(1);
    expect(t.screen()).not.toContain("<#temp>");
    await t.click("addGenerator", ["new"]);
    expect(t.screen()).toContain("<#new>");
    await t.click("removeGenerator:0");
    expect(t.screen()).not.toContain("<#gen>");
});

test("the name mode flips, and hides the saved names while the server sets them", async () => {
    const t = await setup({ names: [{ user_id: "u", name: "cave" }] });
    await t.click("open:names");
    expect(t.screen()).toContain("cave");
    expect(t.screen()).toContain(`"Ana's channel"`);
    await t.click("mode");
    expect(t.log).toEqual([{ name_mode: "server" }]);
    expect(t.screen()).toContain("**Mode:** set by the server");
    expect(t.screen()).not.toContain("Saved names");
    await t.click("mode");
    await t.click("clearName:0");
    expect(t.screen()).toContain("No saved names.");
});

test("the template form refuses blank, long and linked names", async () => {
    const t = await setup();
    await t.click("open:names");
    await t.submit("template", { value: "Voice {number}" });
    expect(t.log).toEqual([{ name_template: "Voice {number}" }]);
    expect(t.screen()).toContain(`"Voice 1"`);
    for (const value of [" ", "x".repeat(101), "discord.gg/x"]) await t.submit("template", { value });
    expect(t.log).toHaveLength(1);
    expect(t.fake.notifies).toHaveLength(3);
});

test("the alert channel is set and cleared from the main menu", async () => {
    const t = await setup();
    await t.click("open:alert");
    await t.click("alert", ["staff"]);
    expect(t.screen()).toContain("**Alert channel:** <#staff>");
    await t.click("open:alert");
    await t.click("alert", []);
    expect(t.log).toEqual([{ alert_channel_id: "staff" }, { alert_channel_id: null }]);
});

test("blocking takes an optional duration and reason", async () => {
    const t = await setup();
    await t.click("open:blocks");
    expect(t.screen()).toContain("Nobody is blocked.");
    await t.submit("addBlock", { duration: "2h", reason: "spam" }, ["u1"]);
    await t.submit("addBlock", { duration: "", reason: " " }, ["u2"]);
    expect(t.log).toEqual([
        { userId: "u1", seconds: 7200, reason: "spam" },
        { userId: "u2", seconds: null, reason: null },
    ]);
    await t.submit("addBlock", { duration: "soon", reason: "" }, ["u3"]);
    await t.submit("addBlock", { duration: "99999999999d", reason: "" }, ["u3"]);
    await t.click("addBlock", ["bot"]);
    expect(t.log).toHaveLength(2);
    expect(t.fake.notifies).toHaveLength(3);
});

test("antispam blocks are labeled, and removing the last one on a page goes back a page", async () => {
    const t = await setup({ blocks: [block("a", { blocked_by: null, expires_at: new Date(60_000) }), ...many(5).map((id) => block(id))] });
    await t.click("open:blocks");
    expect(t.screen()).toContain("Until <t:60:f>, by Antispam");
    expect(t.screen()).toContain("Permanent, by <@staff>");
    await t.click("next");
    expect(byKey(t.fake.lastPayload(), "unblock:1")).toBeUndefined();
    await t.click("unblock:0");
    expect(t.screen()).toContain("<@a>");
});

test("a flag change from the Flags screen is kept on the way back", async () => {
    const t = await setup();
    await t.click("open:flags");
    expect(t.screen()).toContain("**COPY_GENERATOR** (default: ON)");
    await t.click("toggle:COPY_GENERATOR");
    await t.click("yes");
    await t.fake.flush();
    expect(t.log).toEqual([{ flags: { COPY_GENERATOR: false } }]);
    await t.click("back");
    await t.fake.flush();
    expect(t.screen()).toContain("## Temp voice settings");
    await t.click("open:flags");
    expect(byKey(t.fake.lastPayload(), "toggle:COPY_GENERATOR")).toMatchObject({ label: "Turn on" });
});
