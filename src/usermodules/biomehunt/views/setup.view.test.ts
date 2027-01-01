import { expect, test } from "bun:test";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { type BiomeForwardRow, NetworkStatus } from "../types";
import { tabBiomes } from "./forwards.screens";
import { type SetupDeps, type SetupInput, setupView } from "./setup.view";

const OWNER = "owner";

type Json = {
    type?: number;
    custom_id?: string;
    label?: string;
    placeholder?: string;
    min_values?: number;
    disabled?: boolean;
    content?: string;
    components?: Json[];
    accessory?: Json;
    default_values?: { id: string }[];
};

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
const text = (p: ViewPayload) =>
    flatten(p)
        .map((c) => c.content ?? "")
        .filter(Boolean)
        .join("\n");
const comp = (p: ViewPayload, key: string) => flatten(p).find((c) => c.custom_id?.endsWith(`:${key}`));

const fwd = (biome: string, channel_id: string, role_id: string | null = null): BiomeForwardRow => ({
    guild_id: "g1",
    biome,
    channel_id,
    role_id,
});

interface Setup {
    categoryIds?: string[];
    logChannelId?: string | null;
    forwards?: BiomeForwardRow[];
    blocked?: string[];
    /** Channels the admin may not post in through the bot. */
    refused?: string[];
    noCreate?: boolean;
}

async function open(setup: Setup = {}, input: SetupInput = {}) {
    const calls: unknown[][] = [];
    const data = { forwards: [...(setup.forwards ?? [])] };
    const deps: SetupDeps = {
        load: async () => ({ categoryIds: setup.categoryIds ?? [], logChannelId: setup.logChannelId ?? null }),
        addCategory: async (id) => void calls.push(["addCategory", id]),
        removeCategory: async (id) => void calls.push(["removeCategory", id]),
        createCategory: async () => {
            if (setup.noCreate) throw new Error("Missing Permissions");
            return "made";
        },
        createFindChannels: async (keys) => {
            if (setup.noCreate) throw new Error("Missing Permissions");
            calls.push(["createFindChannels", ...keys]);
            return Object.fromEntries(keys.map((k) => [k, `made-${k}`]));
        },
        createLogChannel: async () => {
            if (setup.noCreate) throw new Error("Missing Permissions");
            calls.push(["createLogChannel"]);
            return "made-log";
        },
        setLogChannel: async (id) => void calls.push(["setLogChannel", id]),
        openRoles: async () => void calls.push(["openRoles"]),
        openGuide: async () => void calls.push(["openGuide"]),
        forwards: {
            getForwards: async () => data.forwards,
            getDelayedForwards: async () => [],
            pingProblem: async () => null,
            postProblem: async (_userId, id) => ((setup.refused ?? []).includes(id) ? "You can't post there." : null),
            setForward: async (biome, channelId, roleId) => {
                calls.push(["setForward", biome, channelId, roleId]);
                data.forwards = [...data.forwards.filter((f) => f.biome !== biome), fwd(biome, channelId, roleId)];
            },
            removeForward: async () => {},
            setDelayed: async () => {},
            removeDelayed: async () => {},
            canPost: async (id) => !(setup.blocked ?? []).includes(id),
            networkStatus: async () => NetworkStatus.NONE,
            sendTest: async (biome, mode, adminId) => void calls.push(["sendTest", biome, mode, adminId]),
        },
    };
    const fake = createFakeViewTransport();
    const result = fake.run(setupView(deps), input, OWNER);
    await fake.flush();
    const click = (key: string, values?: string[]) => fake.emit(fake.click(key, OWNER, values));
    const forwardsWritten = () => calls.filter((c) => c[0] === "setForward");
    return { fake, calls, click, result, forwardsWritten, last: () => fake.lastPayload() };
}

test("a new server: three steps, then what is set", async () => {
    const t = await open();
    expect(text(t.last())).toContain("## Setup\nStep 1 of 3");
    expect(comp(t.last(), "next")?.disabled).toBe(true);
    await t.click("categories", ["cat1"]);
    expect(t.calls).toEqual([]);
    await t.click("next");
    expect(t.calls).toEqual([["addCategory", "cat1"]]);

    expect(text(t.last())).toContain("Glitched");
    expect(comp(t.last(), "next")?.disabled).toBe(true);
    await t.click("group:rare", ["rares"]);
    await t.click("group:rest", ["other"]);
    expect(t.forwardsWritten()).toEqual([]);
    await t.click("next");
    const written = Object.fromEntries(t.forwardsWritten().map((c) => [c[1], c[2]]));
    for (const b of tabBiomes("rare")) expect(written[b]).toBe("rares");
    for (const tab of ["weather", "biome", "event"] as const) for (const b of tabBiomes(tab)) expect(written[b]).toBe("other");
    for (const m of tabBiomes("merchant")) expect(written[m]).toBeUndefined();
    expect(t.forwardsWritten().every((c) => c[3] === null)).toBe(true);

    await t.click("log", ["staff"]);
    await t.click("next");
    expect(t.calls.at(-1)).toEqual(["setLogChannel", "staff"]);
    const done = text(t.last());
    expect(done).toContain("✅ **Macro channels:** <#cat1>");
    expect(done).toContain("✅ **Rare biomes:** <#rares>");
    expect(done).toContain("⚠️ **Merchants:** Not set");
    expect(done).toContain("✅ **Log channel:** <#staff>");
});

test("Skip saves nothing", async () => {
    const t = await open({ categoryIds: ["cat1"] });
    await t.click("next");
    await t.click("group:rare", ["rares"]);
    await t.click("skip");
    await t.click("log", ["staff"]);
    await t.click("skip");
    expect(t.calls).toEqual([]);
    expect(text(t.last())).toContain("⚠️ **Log channel:** Not set");
    expect(comp(t.last(), "test")?.disabled).toBe(true);
});

test("Create one for me adds a private category once, and says why when it can't", async () => {
    const t = await open();
    await t.click("create");
    expect(comp(t.last(), "categories")?.default_values?.map((d) => d.id)).toEqual(["made"]);
    expect(comp(t.last(), "create")?.disabled).toBe(true);
    await t.click("next");
    expect(t.calls).toEqual([["addCategory", "made"]]);

    const denied = await open({ noCreate: true });
    await denied.click("create");
    expect(denied.fake.notifies.at(-1)?.content).toContain("Manage Channels");
});

test("Create them for me makes only the missing find channels, and reuses them after a Skip", async () => {
    const t = await open({ categoryIds: ["cat1"], forwards: tabBiomes("rare").map((b) => fwd(b, "rares")) });
    await t.click("next");
    await t.click("group:rest", ["mine"]);
    await t.click("create");
    expect(t.calls).toEqual([["createFindChannels", "merchant"]]);
    expect(comp(t.last(), "group:merchant")?.default_values?.[0]?.id).toBe("made-merchant");
    expect(comp(t.last(), "group:rest")?.default_values?.[0]?.id).toBe("mine");
    expect(comp(t.last(), "create")?.disabled).toBe(true);

    await t.click("skip");
    await t.click("back");
    await t.click("create");
    expect(t.calls).toEqual([
        ["createFindChannels", "merchant"],
        ["createFindChannels", "rest"],
    ]);
    await t.click("next");
    const written = Object.fromEntries(t.forwardsWritten().map((c) => [c[1], c[2]]));
    for (const m of tabBiomes("merchant")) expect(written[m]).toBe("made-merchant");
    for (const b of tabBiomes("weather")) expect(written[b]).toBe("made-rest");
    for (const b of tabBiomes("rare")) expect(written[b]).toBeUndefined();
});

test("Create one for me makes the log channel, saved on Finish", async () => {
    const t = await open({ categoryIds: ["cat1"] });
    await t.click("next");
    await t.click("skip");
    await t.click("create");
    expect(comp(t.last(), "log")?.default_values?.[0]?.id).toBe("made-log");
    expect(comp(t.last(), "create")?.disabled).toBe(true);
    await t.click("next");
    expect(t.calls).toEqual([["createLogChannel"], ["setLogChannel", "made-log"]]);
});

test("a refused create on the finds and log steps says why and changes nothing", async () => {
    const t = await open({ categoryIds: ["cat1"], noCreate: true });
    await t.click("next");
    await t.click("create");
    expect(t.fake.notifies.at(-1)?.content).toContain("pick a channel");
    expect(comp(t.last(), "next")?.disabled).toBe(true);
    await t.click("skip");
    await t.click("create");
    expect(t.fake.notifies).toHaveLength(2);
    expect(t.calls).toEqual([]);
});

test("a rerun shows what is stored, changes nothing by itself and asks before moving mixed posts", async () => {
    const [a, b, ...others] = tabBiomes("rare");
    const forwards = [fwd(a, "one", "ping"), fwd(b, "two"), ...others.map((o) => fwd(o, "one"))];
    const t = await open({ categoryIds: ["cat1"], forwards });
    await t.click("next");
    expect(comp(t.last(), "group:rare")?.placeholder).toBe("Several channels");
    await t.click("next");
    expect(t.calls).toEqual([]);
    await t.click("back");

    await t.click("group:rare", ["one"]);
    await t.click("next");
    expect(text(t.last())).toContain("Move these posts?");
    await t.click("no");
    expect(t.calls).toEqual([]);
    expect(text(t.last())).toContain("## Setup\nStep 2 of 3");
    await t.click("next");
    await t.click("yes");
    expect(t.calls).toEqual([["setForward", b, "one", null]]);
    expect(text(t.last())).toContain("## Setup\nStep 3 of 3");
});

test("a biome changed in Customize keeps its channel when the group moves", async () => {
    const t = await open({ categoryIds: ["cat1"] });
    await t.click("next");
    await t.click("group:rare", ["rares"]);
    await t.click("customize");
    expect(text(t.last())).toContain("## Instant posts");
    await t.click("edit:0");
    await t.click("channel", ["own"]);
    await t.click("back");
    await t.click("close");
    expect(text(t.last())).toContain("## Setup\nStep 2 of 3");
    expect(comp(t.last(), "group:rare")?.default_values?.[0]?.id).toBe("rares");
    expect(comp(t.last(), "group:rare")?.min_values).toBe(1);
    const before = t.forwardsWritten().length;
    await t.click("group:rare", ["moved"]);
    await t.click("next");
    const moved = t.forwardsWritten().slice(before);
    expect(moved.map((c) => c[1])).toEqual(tabBiomes("rare").slice(1));
});

test("the last screen warns about a channel the bot can't post in, and its buttons work", async () => {
    const [a] = tabBiomes("rare");
    const t = await open({ categoryIds: ["cat1"], forwards: [fwd(a, "locked")], blocked: ["locked"] });
    await t.click("next");
    await t.click("skip");
    await t.click("skip");
    expect(text(t.last())).toContain("⚠️ **Rare biomes:** I can't post in <#locked>");
    await t.click("test");
    await t.click("roles");
    await t.click("guide");
    expect(t.calls).toEqual([["sendTest", a, "instant", OWNER], ["openRoles"], ["openGuide"]]);
});

test("from the guide, the last screen goes back to it", async () => {
    const t = await open({ categoryIds: ["cat1"] }, { fromGuide: true });
    await t.click("next");
    await t.click("skip");
    await t.click("skip");
    expect(comp(t.last(), "close")).toBeUndefined();
    await t.click("guide");
    await t.result;
    expect(t.calls).toEqual([]);
    expect(t.fake.closed).toBe(1);
});

test("Cancel says so and ends", async () => {
    const t = await open();
    await t.click("cancel");
    expect(text(t.last())).toContain("Setup cancelled.");
    expect(t.fake.closed).toBe(1);
});

test("every screen fits Discord's 40 components", async () => {
    const t = await open({ categoryIds: ["cat1"] });
    for (const key of ["next", "skip", "skip"]) {
        expect(flatten(t.last()).filter((c) => c.type !== undefined).length).toBeLessThanOrEqual(40);
        await t.click(key);
    }
    expect(flatten(t.last()).filter((c) => c.type !== undefined).length).toBeLessThanOrEqual(40);
});

test("a find channel the admin can't post in is refused and nothing is saved", async () => {
    const t = await open({ categoryIds: ["cat1"], refused: ["hidden"] });
    await t.click("next");
    await t.click("group:rest", ["mine"]);
    await t.click("group:rare", ["hidden"]);
    await t.click("next");
    expect(t.forwardsWritten()).toEqual([]);
    expect(t.fake.notifies.at(-1)?.content).toBe("<#hidden>: You can't post there.");
    expect(text(t.last())).toContain("## Setup\nStep 2 of 3");
});
