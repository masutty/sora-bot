import { expect, test } from "bun:test";
import { createFakeViewTransport, UserFacingError, type ViewPayload } from "@/define";
import { getAllBiomes, resetBiomeRegistry, setBiomeRegistry } from "../constants/biomes.constants";
import { evaluateEligibility, getNetworkBiomes } from "../services/network-eligibility.service";
import type { NetworkItem } from "../services/network-setup.service";
import { NetworkStatus } from "../types";
import { isValidInvite, type NetworkMenuDeps, type NetworkSnapshot, networkMenuView } from "./network-menu.view";

const OWNER = "owner";
const GUILD = "g1";
const USER = "111111111111111111";
const [FIRST] = getNetworkBiomes();

type Json = {
    type?: number;
    custom_id?: string;
    label?: string;
    style?: number;
    disabled?: boolean;
    content?: string;
    accent_color?: number;
    default_values?: Array<{ id: string }>;
    min_values?: number;
    components?: Json[];
    accessory?: Json;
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
const find = (payload: ViewPayload, key: string) => flatten(payload).find((c) => c.custom_id?.endsWith(`:${key}`));
const comp = (payload: ViewPayload, key: string): Json => {
    const found = find(payload, key);
    if (!found) throw new Error(`No component "${key}"`);
    return found;
};

interface Stored {
    status: NetworkStatus;
    forced: boolean;
    banned: boolean;
    missing: NetworkSnapshot["missing"];
    networkChannelId: string | null;
    staffChannelId: string | null;
    staffRoleId: string | null;
    announceRoleId: string | null;
    inviteUrl: string | null;
    pings: Record<string, string>;
    forwarded: string[];
    forwardChannels: string[];
    activeMembers: number;
    card: NetworkSnapshot["card"];
    exclusions: NetworkSnapshot["exclusions"];
}

const ready: Partial<Stored> = { networkChannelId: "net", staffChannelId: "staff", staffRoleId: "role" };

/** An in-memory server: `load` reads what the writes stored. */
function fakeDeps(
    over: Partial<Stored> = {},
    opts: { admin?: boolean; makeError?: string; saveFails?: boolean; leaveFails?: boolean; pickProblem?: string } = {},
) {
    const db: Stored = {
        status: NetworkStatus.NONE,
        forced: false,
        banned: false,
        missing: { networkChannel: [], staffChannel: [] },
        networkChannelId: null,
        staffChannelId: null,
        staffRoleId: null,
        announceRoleId: null,
        inviteUrl: null,
        pings: {},
        forwarded: getNetworkBiomes(),
        forwardChannels: ["local"],
        activeMembers: 4,
        card: { activeMembers: 4, macroHours7d: 212, macroHours30d: 840 },
        exclusions: [],
        ...over,
    };
    const calls: unknown[][] = [];
    const access = { admin: opts.admin ?? true };
    const call = (...args: unknown[]) => void calls.push(args);
    const save = (...args: unknown[]) => {
        if (opts.saveFails) throw new Error("db down");
        call(...args);
    };
    const deps: NetworkMenuDeps = {
        guildId: GUILD,
        load: async () => {
            const gaps = evaluateEligibility({
                forwardedBiomes: new Set(db.forwarded),
                localForwardChannelIds: new Set(db.forwardChannels),
                networkChannelId: db.networkChannelId,
                staffChannelId: db.staffChannelId,
                staffRoleId: db.staffRoleId,
                activeMembers: db.activeMembers,
            });
            return {
                status: db.status,
                forced: db.forced,
                held: db.status === NetworkStatus.MEMBER && db.forced && gaps.length > 0,
                banned: db.banned,
                missing: db.missing,
                networkChannelId: db.networkChannelId,
                staffChannelId: db.staffChannelId,
                staffRoleId: db.staffRoleId,
                announceRoleId: db.announceRoleId,
                inviteUrl: db.inviteUrl,
                pings: { ...db.pings },
                gaps,
                card: db.card,
                exclusions: [...db.exclusions],
            };
        },
        pingProblem: async () => opts.pickProblem ?? null,
        postProblem: async () => opts.pickProblem ?? null,
        ensureRow: async () => call("ensureRow"),
        updateConfig: async (patch) => {
            save("updateConfig", patch);
            Object.assign(db, patch);
        },
        setPing: async (biome, roleId) => {
            save("setPing", biome, roleId);
            if (roleId) db.pings[biome] = roleId;
            else delete db.pings[biome];
        },
        localForwardChannelIds: async () => new Set(db.forwardChannels),
        make: async (item: NetworkItem) => {
            if (opts.makeError) throw new UserFacingError(opts.makeError);
            call("make", item);
            return { id: `new-${item.kind}`, undo: async () => call("undo", item.kind) };
        },
        letSeeAlerts: async (channelId, roleId) => call("letSeeAlerts", channelId, roleId),
        dropAlertsRole: async (channelId, roleId) => call("dropAlertsRole", channelId, roleId),
        submitJoin: async () => {
            call("submitJoin");
            db.status = NetworkStatus.PENDING;
            return { kind: "submitted" };
        },
        leave: async (from) => {
            call("leave", from);
            if (opts.leaveFails) {
                db.status = NetworkStatus.MEMBER;
                return false;
            }
            db.status = NetworkStatus.NONE;
            return true;
        },
        exclude: async (userId, adminId) => {
            call("exclude", userId, adminId);
            db.exclusions = [{ discord_user_id: userId, excluded_by: adminId, created_at: new Date(0) }, ...db.exclusions];
        },
        include: async (userId) => {
            call("include", userId);
            db.exclusions = db.exclusions.filter((e) => e.discord_user_id !== userId);
        },
        openForwarding: async () => {
            call("openForwarding");
            db.forwarded = getNetworkBiomes();
        },
    };
    return { deps, calls, db, access };
}

async function open(over: Partial<Stored> = {}, opts: Parameters<typeof fakeDeps>[1] = {}) {
    const fakes = fakeDeps(over, opts);
    const fake = createFakeViewTransport();
    const allowed = () => (fakes.access.admin ? true : "No longer.");
    void fake.run({ ...networkMenuView(fakes.deps), allowed }, undefined, OWNER);
    await fake.flush();
    const click = (key: string, values?: string[]) => fake.emit(fake.click(key, OWNER, values));
    return { ...fakes, fake, click, last: () => fake.lastPayload() };
}

async function submitForm(ctx: Awaited<ReturnType<typeof open>>, key: string, values: Record<string, string>) {
    const ack = ctx.fake.modalSubmit(OWNER);
    ctx.fake.modalResult = async () => ({ values, ack });
    await ctx.click(key);
}

const names = (calls: unknown[][]) => calls.map((c) => c[0]);
const container = (payload: ViewPayload) => flatten(payload).find((c) => c.accent_color !== undefined);
const primaries = (payload: ViewPayload) => flatten(payload).filter((c) => c.type === 2 && c.style === 1);

const exclusions = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
        discord_user_id: `${100000000000000000n + BigInt(i)}`,
        excluded_by: "999999999999999999",
        created_at: new Date(0),
    }));

function expectWithinLimits(payload: ViewPayload) {
    expect(flatten(payload).filter((c) => c.type !== undefined).length).toBeLessThanOrEqual(40);
    expect(text(payload).length).toBeLessThanOrEqual(4000);
}

test("isValidInvite accepts discord.gg and discord.com/invite links only", () => {
    expect(isValidInvite("https://discord.gg/solhunters")).toBe(true);
    expect(isValidInvite("https://discord.com/invite/sol-hunters")).toBe(true);
    expect(isValidInvite("discord.gg/solhunters")).toBe(false);
    expect(isValidInvite("https://evil.example/discord.gg/x")).toBe(false);
});

test("not in the Network: each unmet requirement is marked, Ask to join is off, and opening writes nothing", async () => {
    const t = await open({ forwarded: [], activeMembers: 2 });
    const body = text(t.last());
    expect(container(t.last())?.accent_color).toBe(0x5865f2);
    expect(body).toContain("**❌ Forward every rare biome**\nMissing Glitched, ");
    expect(body).toContain("**❌ 3 active members**\nYou have 2. Active means 5 hours of macro in the last 7 days.");
    expect(body).toContain("**❌ Network channel**\nNot set");
    expect(body).toContain("**❌ Staff alerts**\nNot set");
    expect(body).toContain("**Invite**\nNone");
    expect(body).toContain("**Excluded members**\nNone");
    expect(comp(t.last(), "ask").disabled).toBe(true);
    expect(primaries(t.last())).toHaveLength(1);
    expect(find(t.last(), "createChannel")).toBeUndefined();
    expect(t.calls).toHaveLength(0);

    await t.click("forwarding");
    expect(names(t.calls)).toEqual(["openForwarding"]);
    expect(text(t.last())).toContain("✅ Every rare biome is forwarded");
});

test("a Network channel that also gets forwards blocks joining and says why", async () => {
    const t = await open({ ...ready, networkChannelId: "local" });
    expect(text(t.last())).toContain("**❌ Network channel**\n<#local> also gets your own forwards. Pick another one.");
    expect(comp(t.last(), "ask").disabled).toBe(true);
});

test("everything met: Ask to join sends the request and the menu turns to waiting", async () => {
    const t = await open(ready);
    expect(text(t.last())).toContain("✅ Every rare biome is forwarded\n✅ 3 active members");
    expect(comp(t.last(), "ask").disabled).toBeFalsy();
    await t.click("ask");
    expect(names(t.calls)).toEqual(["submitJoin"]);
    expect(container(t.last())?.accent_color).toBe(0xf0b232);
    expect(text(t.last())).toContain("The answer will be posted in <#staff>.");
    expect(find(t.last(), "cancelRequest")).toBeDefined();
});

test("Ask to join checks again at the click", async () => {
    const t = await open(ready);
    t.db.activeMembers = 0;
    await t.click("ask");
    expect(t.calls).toHaveLength(0);
    expect(t.fake.notifies).toHaveLength(1);
});

test("a banned server is told so and offered no join", async () => {
    const t = await open({ ...ready, banned: true });
    expect(text(t.last())).toContain("banned from the Network");
    expect(find(t.last(), "ask")).toBeUndefined();
});

test("a member sees activity and exclusions, and who added the server", async () => {
    const t = await open({ ...ready, status: NetworkStatus.MEMBER, forced: true, inviteUrl: "https://discord.gg/x" });
    const body = text(t.last());
    expect(container(t.last())?.accent_color).toBe(0x248046);
    expect(body).toContain("This server is in the Network (added by the bot owner).");
    expect(body).toContain("**Invite**\ndiscord.gg/x");
    expect(body).toContain("**Excluded members**\nNone");
    expect(body).toContain("4 active members in the last 7 days\n212h of macro in 7 days, 840h in 30 days");
    expect(body).not.toContain("❌");
    expect(body).not.toContain("✅");
});

test("a forced member with unmet requirements is told its biomes aren't shared", async () => {
    const t = await open({ status: NetworkStatus.MEMBER, forced: true, forwarded: [], networkChannelId: "net" });
    const body = text(t.last());
    expect(container(t.last())?.accent_color).toBe(0xf0b232);
    expect(body).toContain("This server is in the Network (added by the bot owner), but its biomes aren't shared until this is fixed.");
    expect(body).toContain("**❌ Forward every rare biome**");
    expect(body).toContain("**❌ Staff alerts**\nNot set");
    expect(find(t.last(), "leave")).toBeDefined();
});

test("a member who joined by request keeps publishing, so nothing is marked", async () => {
    const t = await open({ ...ready, status: NetworkStatus.MEMBER, forwarded: [] });
    expect(container(t.last())?.accent_color).toBe(0x248046);
    expect(text(t.last())).not.toContain("❌");
});

test("exclusions can be managed before joining and while waiting", async () => {
    for (const status of [NetworkStatus.NONE, NetworkStatus.PENDING]) {
        const t = await open({ status });
        await t.click("edit:excluded");
        expect(text(t.last())).toContain("## Excluded members");
    }
});

test("unset things read Not set, and a request without an alerts channel says where the answer goes", async () => {
    const t = await open({ status: NetworkStatus.PENDING, staffRoleId: "r" });
    const body = text(t.last());
    expect(body).toContain("The answer will be posted in your staff alerts channel.");
    expect(body).toContain("**Staff alerts**\nChannel: Not set, role: <@&r>");
    expect(body).toContain("**Announcements**\nNot set");
    expect(body).toContain("**Pings**\nNone");
});

test("a channel the bot can't post in is warned about in the row and on its screen", async () => {
    const t = await open({ ...ready, missing: { networkChannel: ["Send Messages"], staffChannel: ["View Channel", "Send Messages"] } });
    expect(text(t.last())).toContain("<#net>\n⚠️ I'm missing Send Messages in that channel.");
    expect(text(t.last())).toContain("⚠️ I'm missing View Channel and Send Messages in that channel.");
    await t.click("edit:channel");
    expect(text(t.last())).toContain("⚠️ I'm missing Send Messages in that channel.");
    await t.click("back");
    await t.click("edit:staff");
    expect(text(t.last())).toContain("⚠️ I'm missing View Channel and Send Messages in that channel.");
});

test("replacing the alerts role takes the channel back from the old one", async () => {
    const t = await open(ready);
    await t.click("edit:staff");
    await t.click("staffRole", ["new"]);
    expect(t.calls).toContainEqual(["dropAlertsRole", "staff", "role"]);
    expect(t.calls.at(-1)).toEqual(["letSeeAlerts", "staff", "new"]);
});

test("pings are paged only once the biomes don't fit one message", async () => {
    const rare = getAllBiomes().filter((b) => b.key === FIRST);
    const add = (...keys: string[]) => setBiomeRegistry([...getAllBiomes(), ...keys.flatMap((key) => rare.map((b) => ({ ...b, key })))]);
    try {
        add(...Array.from({ length: 7 - getNetworkBiomes().length }, (_, i) => `RARE${i}`));
        const fits = await open();
        await fits.click("edit:pings");
        expect(find(fits.last(), "next")).toBeUndefined();
        expectWithinLimits(fits.last());

        add("LAST");
        const t = await open();
        await t.click("edit:pings");
        expectWithinLimits(t.last());
        expect(find(t.last(), "ping:LAST")).toBeUndefined();
        await t.click("next");
        expectWithinLimits(t.last());
        expect(find(t.last(), "ping:LAST")).toBeDefined();
    } finally {
        resetBiomeRegistry();
    }
});

test("the fullest overviews fit Discord's limits", async () => {
    const pings = Object.fromEntries(getNetworkBiomes().map((b) => [b, "123456789012345678"]));
    const full = { ...ready, pings, announceRoleId: "a", inviteUrl: `https://discord.gg/${"x".repeat(80)}` };
    expectWithinLimits((await open({ ...full, forwarded: [], activeMembers: 0, networkChannelId: "local" })).last());
    expectWithinLimits((await open({ ...full, status: NetworkStatus.MEMBER, forced: true, exclusions: exclusions(200) })).last());
    for (const screen of ["edit:pings", "edit:staff", "edit:excluded"]) {
        const t = await open({ status: NetworkStatus.MEMBER, exclusions: exclusions(200) });
        await t.click(screen);
        expectWithinLimits(t.last());
    }
});

test("without access, no change is made", async () => {
    const t = await open({ status: NetworkStatus.NONE });
    await t.click("edit:staff");
    t.access.admin = false;
    await t.click("staffChannel", ["c"]);
    await t.click("staffRole", ["r"]);
    await t.click("createStaffRole");
    await t.click("createStaffChannel");
    expect(t.calls).toHaveLength(0);
    expect(t.fake.notifies).toHaveLength(4);
    t.access.admin = true;
    await t.click("back");
    t.access.admin = false;
    await submitForm(t, "invite", { url: "https://discord.gg/x" });
    expect(t.calls).toHaveLength(0);
    expect(t.fake.notifies).toHaveLength(5);
});

test("the Network channel can't be a forward channel, and saving creates the row first", async () => {
    const t = await open();
    await t.click("edit:channel");
    expect(comp(t.last(), "channel").min_values).toBe(1);
    await t.click("channel", ["local"]);
    expect(t.calls).toHaveLength(0);
    expect(t.fake.notifies).toHaveLength(1);
    await t.click("channel", []);
    await t.click("channel", ["net"]);
    expect(t.calls).toEqual([["ensureRow"], ["updateConfig", { networkChannelId: "net" }]]);
    expect(comp(t.last(), "channel").default_values?.[0]?.id).toBe("net");
    expect(comp(t.last(), "createChannel").disabled).toBe(true);
});

test("each create button makes one thing and saves it", async () => {
    const t = await open();
    await t.click("edit:channel");
    await t.click("createChannel");
    expect(names(t.calls)).toEqual(["ensureRow", "make", "updateConfig"]);
    expect(t.db.networkChannelId).toBe("new-networkChannel");
    expect(t.db.staffChannelId).toBeNull();

    await t.click("back");
    await t.click("edit:staff");
    await t.click("createStaffChannel");
    expect(t.db.staffChannelId).toBe("new-staffChannel");
    expect(t.db.staffRoleId).toBeNull();
    await t.click("createStaffRole");
    expect(t.db.staffRoleId).toBe("new-staffRole");
    expect(t.calls.at(-1)).toEqual(["letSeeAlerts", "new-staffChannel", "new-staffRole"]);
    expect(comp(t.last(), "createStaffChannel").disabled).toBe(true);
    expect(comp(t.last(), "createStaffRole").disabled).toBe(true);

    await t.click("back");
    await t.click("edit:pings");
    await t.click(`createPing:${FIRST}`);
    expect(t.db.pings).toEqual({ [FIRST]: "new-pingRole" });
    expect(find(t.last(), `createPing:${FIRST}`)).toBeUndefined();

    await t.click("back");
    await t.click("edit:announce");
    await t.click("createAnnounceRole");
    expect(t.db.announceRoleId).toBe("new-announceRole");
});

test("create makes nothing when the item was set in the meantime", async () => {
    const t = await open();
    await t.click("edit:channel");
    t.db.networkChannelId = "other";
    await t.click("createChannel");
    expect(names(t.calls)).toEqual(["ensureRow"]);
});

test("a failed save deletes what was made", async () => {
    const t = await open({}, { saveFails: true });
    await t.click("edit:announce");
    await t.click("createAnnounceRole");
    expect(names(t.calls)).toEqual(["ensureRow", "make", "undo"]);
});

test("a missing permission is said, and nothing is saved", async () => {
    const t = await open({}, { makeError: "I couldn't create it. Give me the Manage Roles permission, or pick a role." });
    await t.click("edit:announce");
    await t.click("createAnnounceRole");
    expect(t.fake.notifies).toHaveLength(1);
    expect(names(t.calls)).toEqual(["ensureRow"]);
});

test("optional roles can be cleared, required ones can't, and everyone is refused", async () => {
    const t = await open({ ...ready, pings: { [FIRST]: "p" }, announceRoleId: "a" });
    await t.click("edit:pings");
    expect(comp(t.last(), `ping:${FIRST}`).min_values).toBe(0);
    expect(comp(t.last(), `ping:${FIRST}`).default_values?.[0]?.id).toBe("p");
    await t.click(`ping:${FIRST}`, []);
    expect(t.calls.at(-1)).toEqual(["setPing", FIRST, null]);
    await t.click(`ping:${FIRST}`, [GUILD]);
    expect(t.fake.notifies).toHaveLength(1);
    expect(t.db.pings).toEqual({});

    await t.click("back");
    await t.click("edit:announce");
    await t.click("announceRole", []);
    expect(t.db.announceRoleId).toBeNull();

    await t.click("back");
    await t.click("edit:staff");
    expect(comp(t.last(), "staffRole").min_values).toBe(1);
    await t.click("staffRole", []);
    await t.click("staffRole", [GUILD]);
    expect(t.db.staffRoleId).toBe("role");
});

test("invite: a refused link comes back in the form, an empty one removes it", async () => {
    const t = await open({ inviteUrl: "https://discord.gg/old" });
    await submitForm(t, "invite", { url: "not a link" });
    expect(t.calls).toHaveLength(0);
    await submitForm(t, "invite", { url: "" });
    expect(JSON.stringify(t.fake.modals.at(-1)?.spec)).toContain("not a link");
    expect(t.db.inviteUrl).toBeNull();
});

test("excluded members: exclude from the select, include from the row", async () => {
    const t = await open({ status: NetworkStatus.MEMBER });
    await t.click("edit:excluded");
    expect(text(t.last())).toContain("Nobody is excluded.");
    await t.click("exclude", [USER]);
    expect(text(t.last())).toContain(`<@${USER}>\nExcluded by <@${OWNER}> <t:0:R>`);
    await t.click("exclude", [USER]);
    expect(t.fake.notifies).toHaveLength(1);
    await t.click("include:0");
    expect(t.db.exclusions).toHaveLength(0);
});

test("someone who left the server is excluded by ID", async () => {
    const t = await open({ status: NetworkStatus.MEMBER });
    await t.click("edit:excluded");
    await submitForm(t, "excludeById", { id: "ana" });
    expect(t.calls).toHaveLength(0);
    await submitForm(t, "excludeById", { id: `<@${USER}>` });
    expect(JSON.stringify(t.fake.modals.at(-1)?.spec)).toContain('"ana"');
    expect(t.calls).toEqual([["exclude", USER, OWNER]]);
});

test("excluded members are paged, and including the last of a page steps back", async () => {
    const t = await open({ status: NetworkStatus.MEMBER, exclusions: exclusions(6) });
    await t.click("edit:excluded");
    await t.click("next");
    await t.click("include:0");
    expect(t.calls.at(-1)).toEqual(["include", "100000000000000005"]);
    expect(find(t.last(), "next")).toBeUndefined();
    expect(find(t.last(), "include:4")).toBeDefined();
});

test("Leave asks first", async () => {
    const t = await open({ ...ready, status: NetworkStatus.MEMBER });
    await t.click("leave");
    expect(text(t.last())).toContain("Leave the Network?");
    await t.click("no");
    expect(t.calls).toHaveLength(0);
    await t.click("leave");
    await t.click("yes");
    expect(t.calls).toEqual([["leave", NetworkStatus.MEMBER]]);
    expect(find(t.last(), "ask")).toBeDefined();
});

test("Cancel request never takes out a server approved in the meantime", async () => {
    const t = await open({ ...ready, status: NetworkStatus.PENDING }, { leaveFails: true });
    await t.click("cancelRequest");
    await t.click("yes");
    expect(t.calls).toEqual([["leave", NetworkStatus.PENDING]]);
    expect(t.fake.notifies).toHaveLength(1);
    expect(find(t.last(), "leave")).toBeDefined();
});

test("Leave checks the access again at the confirmation", async () => {
    const t = await open({ ...ready, status: NetworkStatus.MEMBER });
    await t.click("leave");
    t.access.admin = false;
    await t.click("yes");
    expect(t.calls).toHaveLength(0);
});

test("a role or channel the person may not use is refused", async () => {
    const t = await open({ ...ready }, { pickProblem: "Not yours to pick." });
    await t.click("edit:channel");
    await t.click("channel", ["c9"]);
    await t.click("back");
    await t.click("edit:staff");
    await t.click("staffChannel", ["c9"]);
    await t.click("staffRole", ["r9"]);
    await t.click("back");
    await t.click("edit:announce");
    await t.click("announceRole", ["r9"]);
    await t.click("back");
    await t.click("edit:pings");
    await t.click(`ping:${FIRST}`, ["r9"]);
    expect(t.fake.notifies).toHaveLength(5);
    expect(names(t.calls).filter((n) => n === "updateConfig" || n === "setPing")).toEqual([]);
    expect(t.fake.notifies.at(-1)?.content).toBe("Not yours to pick.");
});
