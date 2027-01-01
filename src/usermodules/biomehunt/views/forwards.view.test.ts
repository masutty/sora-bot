import { afterEach, expect, test } from "bun:test";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { getAllBiomes, resetBiomeRegistry, setBiomeRegistry } from "../constants/biomes.constants";
import { type BiomeDelayedForwardRow, type BiomeForwardRow, NetworkStatus } from "../types";
import { buildTestForwardPost } from "./forward-post.view";
import { FORWARDS_PER_PAGE, tabBiomes } from "./forwards.screens";
import { type ForwardsDeps, type ForwardsInput, forwardsView } from "./forwards.view";

const OWNER = "owner";
const GUILD = "g1";

type Json = {
    custom_id?: string;
    label?: string;
    disabled?: boolean;
    content?: string;
    components?: Json[];
    accessory?: Json;
    default_values?: { id: string }[];
    min_values?: number;
    max_values?: number;
    options?: { value: string; default?: boolean }[];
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

const text = (payload: ViewPayload) =>
    flatten(payload)
        .map((c) => c.content ?? "")
        .filter(Boolean)
        .join("\n");

const keys = (payload: ViewPayload) => flatten(payload).flatMap((c) => (c.custom_id ? [c.custom_id.split(":").slice(2).join(":")] : []));
const labels = (payload: ViewPayload) => flatten(payload).flatMap((c) => (c.label ? [c.label] : []));
const component = (payload: ViewPayload, key: string) => flatten(payload).find((c) => c.custom_id?.endsWith(`:${key}`));

const fwd = (biome: string, channelId: string, roleId: string | null = null): BiomeForwardRow => ({
    guild_id: GUILD,
    biome,
    channel_id: channelId,
    role_id: roleId,
});
const late = (biome: string, channelId: string, roleId: string | null, delayS: number): BiomeDelayedForwardRow => ({
    ...fwd(biome, channelId, roleId),
    delay_s: delayS,
});

interface Setup {
    forwards?: BiomeForwardRow[];
    delayed?: BiomeDelayedForwardRow[];
    blocked?: string[];
    network?: NetworkStatus;
    failTest?: boolean;
    noPing?: string[];
    noPost?: string[];
}

function fakeDeps(setup: Setup = {}) {
    const calls: unknown[][] = [];
    const data = { forwards: [...(setup.forwards ?? [])], delayed: [...(setup.delayed ?? [])] };
    const deps: ForwardsDeps = {
        getForwards: async () => data.forwards,
        getDelayedForwards: async () => data.delayed,
        setForward: async (biome, channelId, roleId) => {
            calls.push(["setForward", biome, channelId, roleId]);
            data.forwards = [...data.forwards.filter((f) => f.biome !== biome), fwd(biome, channelId, roleId)];
        },
        removeForward: async (biome) => {
            calls.push(["removeForward", biome]);
            data.forwards = data.forwards.filter((f) => f.biome !== biome);
        },
        setDelayed: async (biome, channelId, roleId, delayS) => {
            calls.push(["setDelayed", biome, channelId, roleId, delayS]);
            data.delayed = [...data.delayed.filter((f) => f.biome !== biome), late(biome, channelId, roleId, delayS)];
        },
        removeDelayed: async (biome) => {
            calls.push(["removeDelayed", biome]);
            data.delayed = data.delayed.filter((f) => f.biome !== biome);
        },
        canPost: async (channelId) => !(setup.blocked ?? []).includes(channelId),
        pingProblem: async (_u, roleId) => (setup.noPing?.includes(roleId) ? `no ping ${roleId}` : null),
        postProblem: async (_u, channelId) => (setup.noPost?.includes(channelId) ? `no post ${channelId}` : null),
        networkStatus: async () => setup.network ?? NetworkStatus.NONE,
        sendTest: async (biome, mode, adminId) => {
            if (setup.failTest) throw new Error("nope");
            calls.push(["sendTest", biome, mode, adminId]);
        },
    };
    return { deps, calls, data };
}

async function open(setup: Setup = {}, input: ForwardsInput = {}) {
    const { deps, calls, data } = fakeDeps(setup);
    const fake = createFakeViewTransport();
    void fake.run(forwardsView(deps), input, OWNER);
    await fake.flush();
    return { fake, calls, data };
}

const rareSlot = (biome: string) => tabBiomes("rare").indexOf(biome);

afterEach(() => resetBiomeRegistry());

test("admin category never shows", async () => {
    const [first] = getAllBiomes();
    setBiomeRegistry([...getAllBiomes(), { ...first, key: "SECRETEVENT", label: "Secret Admin", category: "admin" }]);
    const { fake } = await open();
    const payload = fake.lastPayload();
    expect(labels(payload)).toEqual(expect.arrayContaining(["Weather", "Biomes", "Events", "Rare"]));
    expect(keys(payload).some((k) => k.includes("admin"))).toBe(false);
    for (const tab of ["weather", "biome", "event", "rare"]) {
        await fake.emit(fake.click(`tab:${tab}`, OWNER));
        expect(text(fake.lastPayload())).not.toContain("Secret Admin");
    }
});

test("disabled biomes are skipped and pages hold five", async () => {
    const entries = getAllBiomes();
    const victim = tabBiomes("weather")[0];
    setBiomeRegistry(entries.map((e) => (e.key === victim ? { ...e, enabled: false } : e)));
    const { fake } = await open();
    await fake.emit(fake.click("tab:weather", OWNER));
    const t = text(fake.lastPayload());
    expect(t).not.toContain(`**${entries.find((e) => e.key === victim)?.label}**`);
    expect(flatten(fake.lastPayload()).filter((c) => c.custom_id?.includes(":edit:")).length).toBeLessThanOrEqual(FORWARDS_PER_PAGE);
});

/** Every component of a message, containers and accessories included - what Discord's limit of 40 counts. */
const size = (payload: ViewPayload) => flatten(payload).filter((c) => (c as { type?: number }).type !== undefined).length;

const edit = async (fake: Awaited<ReturnType<typeof open>>["fake"], biome: string) =>
    fake.emit(fake.click(`edit:${rareSlot(biome)}`, OWNER));
const delayedMode = async (fake: Awaited<ReturnType<typeof open>>["fake"]) => fake.emit(fake.click("mode:delayed", OWNER));

test("opens on instant rare posts; each mode shows only its own", async () => {
    const { fake } = await open({ forwards: [fwd("GLITCHED", "c1", "r1")], delayed: [late("GLITCHED", "c2", "r2", 30)] });
    expect(text(fake.lastPayload())).toContain("## Instant posts");
    expect(text(fake.lastPayload())).toContain("**Glitched**\n<#c1> <@&r1>");
    expect(text(fake.lastPayload())).not.toContain("<#c2>");
    await delayedMode(fake);
    expect(text(fake.lastPayload())).toContain("## Delayed posts");
    expect(text(fake.lastPayload())).toContain("**Glitched**\n<#c2> <@&r2>\nAfter 30 seconds");
    expect(text(fake.lastPayload())).not.toContain("<#c1>");
});

test("Delayed only lists Rare and Merchants, and leaves a tab it doesn't have", async () => {
    const { fake } = await open();
    await fake.emit(fake.click("tab:biome", OWNER));
    await fake.emit(fake.click("next", OWNER));
    await delayedMode(fake);
    const k = keys(fake.lastPayload());
    expect(k.filter((x) => x.startsWith("tab:"))).toEqual(["tab:rare", "tab:merchant"]);
    expect(text(fake.lastPayload())).toContain("**Glitched**");
});

test("the open mode and tab stay enabled", async () => {
    const { fake } = await open();
    expect(component(fake.lastPayload(), "mode:instant")?.disabled).toBeFalsy();
    expect(component(fake.lastPayload(), "tab:rare")?.disabled).toBeFalsy();
});

test("the fullest list fits Discord's 40 components", async () => {
    const { fake } = await open({ network: NetworkStatus.MEMBER });
    for (const tab of ["weather", "biome", "event", "rare", "merchant"]) {
        await fake.emit(fake.click(`tab:${tab}`, OWNER));
        expect(size(fake.lastPayload())).toBeLessThanOrEqual(40);
    }
    await fake.emit(fake.click("tab:biome", OWNER));
    expect(keys(fake.lastPayload())).toContain("next");
});

test("opened from the setup: instant only, and a button back to it", async () => {
    const { fake } = await open({}, { setup: true });
    expect(keys(fake.lastPayload()).some((k) => k.startsWith("mode:"))).toBe(false);
    expect(component(fake.lastPayload(), "close")?.label).toBe("Back to setup");
    await fake.emit(fake.click("close", OWNER));
    expect(fake.closed).toBe(1);
});

test("a biome without a post says so and offers Set up", async () => {
    const { fake } = await open({ forwards: [fwd("GLITCHED", "c1")] });
    expect(text(fake.lastPayload())).toContain("**Dreamspace**\n-# Not posted");
    expect(labels(fake.lastPayload())).toEqual(expect.arrayContaining(["Edit", "Set up"]));
});

test("network note shows for pending and member, on instant rare only", async () => {
    const none = await open({ network: NetworkStatus.NONE });
    expect(text(none.fake.lastPayload())).not.toContain("The Network needs");
    for (const network of [NetworkStatus.PENDING, NetworkStatus.MEMBER]) {
        const { fake } = await open({ network, forwards: [fwd("GLITCHED", "c1")] });
        expect(text(fake.lastPayload())).toContain("**Dreamspace**\n⚠️ Not posted\n-# The Network needs a forward for every rare biome.");
        expect(text(fake.lastPayload())).not.toContain("**Glitched**\n⚠️");
        await delayedMode(fake);
        expect(text(fake.lastPayload())).not.toContain("The Network needs");
        await fake.emit(fake.click("mode:instant", OWNER));
        await fake.emit(fake.click("tab:weather", OWNER));
        expect(text(fake.lastPayload())).not.toContain("The Network needs");
    }
});

test("can't-post flagged", async () => {
    const { fake } = await open({ forwards: [fwd("CYBERSPACE", "old")], blocked: ["old"] });
    expect(text(fake.lastPayload())).toContain("**Cyberspace**\n⚠️ Can't post in <#old>\n-# The bot lost access to this channel.");
});

test("the instant editor is pre-filled, has no delay and saves each select", async () => {
    const { fake, calls } = await open({ forwards: [fwd("GLITCHED", "c1", "r1")], delayed: [late("GLITCHED", "c2", "r2", 30)] });
    await edit(fake, "GLITCHED");
    const payload = fake.lastPayload();
    expect(component(payload, "channel")?.default_values?.[0]?.id).toBe("c1");
    expect(component(payload, "role")?.default_values?.[0]?.id).toBe("r1");
    expect(component(payload, "delay")).toBeUndefined();
    await fake.emit(fake.click("role", OWNER, []));
    await fake.emit(fake.click("channel", OWNER, ["c3"]));
    expect(calls).toEqual([
        ["setForward", "GLITCHED", "c1", null],
        ["setForward", "GLITCHED", "c3", null],
    ]);
});

test("the delayed editor writes only the delayed post", async () => {
    const { fake, calls } = await open({ forwards: [fwd("GLITCHED", "c1", "r1")], delayed: [late("GLITCHED", "c2", "r2", 30)] });
    await delayedMode(fake);
    await edit(fake, "GLITCHED");
    expect(component(fake.lastPayload(), "channel")?.default_values?.[0]?.id).toBe("c2");
    expect(component(fake.lastPayload(), "delay")?.options?.find((o) => o.default)?.value).toBe("30");
    await fake.emit(fake.click("delay", OWNER, ["45"]));
    await fake.emit(fake.click("channel", OWNER, ["c3"]));
    expect(calls).toEqual([
        ["setDelayed", "GLITCHED", "c2", "r2", 45],
        ["setDelayed", "GLITCHED", "c3", "r2", 45],
    ]);
});

test("a new delayed post starts with the default delay", async () => {
    const { fake, calls } = await open();
    await delayedMode(fake);
    await edit(fake, "GLITCHED");
    await fake.emit(fake.click("channel", OWNER, ["c3"]));
    expect(calls).toEqual([["setDelayed", "GLITCHED", "c3", null, 30]]);
});

test("a ping or a delay needs its channel first", async () => {
    const { fake, calls } = await open();
    await delayedMode(fake);
    await edit(fake, "GLITCHED");
    await fake.emit(fake.click("role", OWNER, ["r1"]));
    await fake.emit(fake.click("delay", OWNER, ["45"]));
    expect(fake.notifies.map((n) => n.content)).toEqual(["Pick the channel first.", "Pick the channel first."]);
    expect(calls).toHaveLength(0);
});

test("clearing the channel asks, and Cancel keeps the post", async () => {
    const { fake, calls } = await open({ forwards: [fwd("GLITCHED", "c1", "r1")] });
    await edit(fake, "GLITCHED");
    await fake.emit(fake.click("channel", OWNER, []));
    expect(text(fake.lastPayload())).toContain("Stop posting Glitched?");
    await fake.emit(fake.click("no", OWNER));
    expect(calls).toHaveLength(0);
    expect(component(fake.lastPayload(), "channel")?.default_values?.[0]?.id).toBe("c1");
});

test("stopping the instant post keeps the delayed one, and the other way round", async () => {
    const both = { forwards: [fwd("GLITCHED", "c1")], delayed: [late("GLITCHED", "c2", null, 30)] };
    const instant = await open(both);
    await edit(instant.fake, "GLITCHED");
    await instant.fake.emit(instant.fake.click("stop", OWNER));
    expect(text(instant.fake.lastPayload())).toContain("Its delayed post stays.");
    await instant.fake.emit(instant.fake.click("yes", OWNER));
    expect(instant.calls).toEqual([["removeForward", "GLITCHED"]]);
    expect(text(instant.fake.lastPayload())).toContain("**Glitched**\n-# Not posted");

    const delayed = await open(both);
    await delayedMode(delayed.fake);
    await edit(delayed.fake, "GLITCHED");
    await delayed.fake.emit(delayed.fake.click("stop", OWNER));
    expect(text(delayed.fake.lastPayload())).toContain("Stop the delayed post for Glitched?");
    expect(text(delayed.fake.lastPayload())).toContain("Its instant post stays.");
    await delayed.fake.emit(delayed.fake.click("yes", OWNER));
    expect(delayed.calls).toEqual([["removeDelayed", "GLITCHED"]]);
});

test("stopping a rare instant post adds the Network note in the Network", async () => {
    const { fake } = await open({ network: NetworkStatus.MEMBER, forwards: [fwd("GLITCHED", "c1")] });
    await edit(fake, "GLITCHED");
    await fake.emit(fake.click("stop", OWNER));
    expect(text(fake.lastPayload())).toContain("The Network needs a forward for every rare biome.");
});

test("a test uses the open mode's channel, never the other one's", async () => {
    const { fake, calls } = await open({ delayed: [late("GLITCHED", "c2", null, 30)] });
    await edit(fake, "GLITCHED");
    expect(component(fake.lastPayload(), "test")?.disabled).toBe(true);
    await fake.emit(fake.click("back", OWNER));
    await delayedMode(fake);
    await edit(fake, "GLITCHED");
    await fake.emit(fake.click("test", OWNER));
    expect(calls).toEqual([["sendTest", "GLITCHED", "delayed", OWNER]]);
    expect(fake.notifies.at(-1)?.content).toBe("Test post sent to <#c2>.");
});

test("a failed test says the bot can't post", async () => {
    const { fake } = await open({ forwards: [fwd("GLITCHED", "c1")], failTest: true });
    await edit(fake, "GLITCHED");
    await fake.emit(fake.click("test", OWNER));
    expect(fake.notifies.at(-1)?.content).toBe("I couldn't post in <#c1>.");
});

test("the test post is the real card with a Test chip, pings nobody and takes no votes", () => {
    const base = { biome: "GLITCHED", roleId: "r1", adminId: "admin1", jumpLink: "https://discord.com/channels/g1/c1", flavorText: null };
    const post = buildTestForwardPost({ ...base, delayed: false, quickJoin: true });
    expect(post.allowedMentions).toEqual({ parse: [] });
    const t = text(post);
    expect(t).toContain("found!");
    expect(t).toContain("<@&r1>");
    expect(t).toContain("- Found by <@admin1>");
    expect(t).toContain("> `🧪 Test`");
    expect(t).not.toContain("no votes");
    const votes = flatten(post).filter((c) => c.custom_id?.startsWith("biomehunt:vote:"));
    expect(votes.map((v) => v.disabled)).toEqual([true, true]);

    const delayed = buildTestForwardPost({ ...base, delayed: true, quickJoin: false });
    expect(text(delayed)).toContain("> `⏳ Delayed` `🧪 Test`");
    expect(flatten(delayed).some((c) => c.custom_id?.startsWith("biomehunt:vote:"))).toBe(false);
});

test("set for all fills the instant posts, keeps pings and doesn't ask when nothing is overwritten", async () => {
    const { fake, calls } = await open({ forwards: [fwd("GLITCHED", "c1", "r1")] });
    await fake.emit(fake.click("all", OWNER));
    expect(text(fake.lastPayload())).toContain("Instant posts for all 4. Pings stay as they are.");
    expect(keys(fake.lastPayload())).not.toContain("allDelay");
    await fake.emit(fake.click("allChannel", OWNER, ["c1"]));
    await fake.emit(fake.click("apply", OWNER));
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c[0] === "setForward" && c[1] !== "GLITCHED")).toBe(true);
    expect(text(fake.lastPayload())).toContain("## Instant posts");
});

test("set for all lists what it overwrites, from a fresh read", async () => {
    const { fake, calls, data } = await open({ forwards: [fwd("GLITCHED", "new"), fwd("CYBERSPACE", "new")] });
    await fake.emit(fake.click("all", OWNER));
    await fake.emit(fake.click("allChannel", OWNER, ["new"]));
    data.forwards = [fwd("GLITCHED", "new"), fwd("CYBERSPACE", "changed-meanwhile", "r1")];
    await fake.emit(fake.click("apply", OWNER));
    const t = text(fake.lastPayload());
    expect(t).toContain("Apply to all 4 rare biomes?");
    expect(t).toContain("Cyberspace is posted in <#changed-meanwhile> now.");
    expect(t).not.toContain("Glitched is posted");
    expect(calls).toHaveLength(0);
    await fake.emit(fake.click("yes", OWNER));
    expect(calls).toContainEqual(["setForward", "CYBERSPACE", "new", "r1"]);
    expect(calls).toHaveLength(3);
});

test("set for all in Delayed writes only delayed posts, with the instant pings when asked", async () => {
    const { fake, calls } = await open({ forwards: [fwd("GLITCHED", "c1", "rNow")], delayed: [late("GLITCHED", "c2", "rOld", 45)] });
    await delayedMode(fake);
    await fake.emit(fake.click("all", OWNER));
    await fake.emit(fake.click("allChannel", OWNER, ["late"]));
    await fake.emit(fake.click("allSame", OWNER));
    await fake.emit(fake.click("apply", OWNER));
    expect(text(fake.lastPayload())).toContain("Glitched is posted in <#c2> after 45 seconds now.");
    expect(text(fake.lastPayload())).toContain("Glitched will ping <@&rNow> instead of <@&rOld>.");
    await fake.emit(fake.click("yes", OWNER));
    expect(calls).toHaveLength(4);
    expect(calls).toContainEqual(["setDelayed", "GLITCHED", "late", "rNow", 45]);
    expect(calls).toContainEqual(["setDelayed", "DREAMSPACE", "late", null, 30]);
});

test("set for all with nothing to write says so and stays", async () => {
    const { fake, calls } = await open({ forwards: tabBiomes("rare").map((b) => fwd(b, "c1")) });
    await fake.emit(fake.click("all", OWNER));
    await fake.emit(fake.click("apply", OWNER));
    await fake.emit(fake.click("allChannel", OWNER, ["c1"]));
    await fake.emit(fake.click("apply", OWNER));
    expect(fake.notifies.map((n) => n.content)).toEqual(["Nothing to change.", "Nothing to change."]);
    expect(text(fake.lastPayload())).toContain("Set for all");
    expect(calls).toHaveLength(0);
});

test("a role or channel the person may not use is refused; what was stored stays", async () => {
    const { fake, calls } = await open({ forwards: [fwd("GLITCHED", "c1", "r1")], noPing: ["r1", "r2"], noPost: ["c1", "c2"] });
    await edit(fake, "GLITCHED");
    await fake.emit(fake.click("role", OWNER, ["r2"]));
    expect(fake.notifies.at(-1)?.content).toBe("no ping r2");
    await fake.emit(fake.click("channel", OWNER, ["c2"]));
    expect(fake.notifies.at(-1)?.content).toBe("no post c2");
    expect(calls).toHaveLength(0);
    await fake.emit(fake.click("channel", OWNER, ["c3"]));
    expect(calls).toEqual([["setForward", "GLITCHED", "c3", "r1"]]);
    await fake.emit(fake.click("role", OWNER, []));
    expect(calls.at(-1)).toEqual(["setForward", "GLITCHED", "c3", null]);
});

test("set for all refuses a channel or a copied ping the person may not use, before and after the confirmation", async () => {
    const direct = await open({ noPost: ["c2"] });
    await direct.fake.emit(direct.fake.click("all", OWNER));
    await direct.fake.emit(direct.fake.click("allChannel", OWNER, ["c2"]));
    await direct.fake.emit(direct.fake.click("apply", OWNER));
    expect(direct.fake.notifies.at(-1)?.content).toBe("no post c2");
    expect(direct.calls).toHaveLength(0);

    const copied = await open({
        forwards: [fwd("GLITCHED", "c1", "rNow")],
        delayed: [late("GLITCHED", "c2", "rOld", 45)],
        noPing: ["rNow"],
    });
    await delayedMode(copied.fake);
    await copied.fake.emit(copied.fake.click("all", OWNER));
    await copied.fake.emit(copied.fake.click("allChannel", OWNER, ["late"]));
    await copied.fake.emit(copied.fake.click("allSame", OWNER));
    await copied.fake.emit(copied.fake.click("apply", OWNER));
    await copied.fake.emit(copied.fake.click("yes", OWNER));
    expect(copied.calls).toHaveLength(0);
});
