import { afterEach, beforeEach, expect, test } from "bun:test";
import { defaultConfig } from "../settings";
import { type BlockRow, type ChannelRow, type GuildConfig, TempVcError } from "../types";
import { ShortLivedTracker } from "./antispam";
import type { CreateChannelInput, Gateway, MemberInfo } from "./gateway";
import { createRoomService, type RoomDeps } from "./room.service";
import { state } from "./state";

beforeEach(() => state.clear());
afterEach(() => state.clear());

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const person = (id: string, over: Partial<MemberInfo> = {}): MemberInfo => ({
    id,
    guildId: "g",
    userName: id,
    displayName: id.toUpperCase(),
    isStaff: false,
    isBot: false,
    ...over,
});

/** A small Discord: who is in which channel. Moves and leaves fire the service's events, like the gateway does. */
function setup(patch: Partial<GuildConfig> = {}) {
    const config: GuildConfig = { ...defaultConfig("g"), ...patch };
    const people = new Map<string, MemberInfo>();
    const where = new Map<string, string>();
    const open = new Set(["gen", "lobby"]);
    const created: CreateChannelInput[] = [];
    const deleted: string[] = [];
    const calls: string[] = [];
    const posts: string[] = [];
    const owners: string[] = [];
    const names = new Map<string, string>();
    const blocks = new Map<string, BlockRow>();
    const rows = new Map<string, ChannelRow>();
    const generators = new Set(["gen"]);
    const timers: { at: number; fn: () => void }[] = [];
    const flaky = {
        /** The server's module switch. */
        enabled: true,
        createFails: false,
        deleteFails: false,
        moveRefused: false,
        leaveBeforeMove: false,
        switchBeforeMove: false,
        /** Discord accepted the move, but its voice event has not arrived. */
        eventLate: false,
        /** Runs while Discord is still deleting a channel. */
        duringDelete: null as (() => Promise<void>) | null,
        duringMove: null as (() => Promise<void>) | null,
        ready: true,
    };
    let now = 1_000_000;

    const gateway: Gateway = {
        guildReady: () => flaky.ready,
        async createChannel(input) {
            if (flaky.createFails) throw new Error("refused");
            created.push(input);
            const id = `vc${created.length}`;
            open.add(id);
            return id;
        },
        async move(member, from, channelId) {
            await flaky.duringMove?.();
            if (flaky.leaveBeforeMove) where.delete(member.id);
            if (flaky.switchBeforeMove) where.set(member.id, "lobby");
            if (flaky.moveRefused || where.get(member.id) !== from) return false;
            if (!flaky.eventLate) await go(member, channelId);
            return true;
        },
        async disconnect(member, from) {
            if (where.get(member.id) !== from) return;
            calls.push(`disconnect ${member.id}`);
            await go(member, null);
        },
        async deleteChannel(_guildId, channelId) {
            if (flaky.deleteFails) throw new Error("no permission");
            await flaky.duringDelete?.();
            open.delete(channelId);
            deleted.push(channelId);
        },
        members: (_guildId, channelId) =>
            open.has(channelId) ? [...where].filter(([, at]) => at === channelId).map(([id]) => people.get(id) as MemberInfo) : null,
        async setOwnerPerms(_guildId, channelId, { from, to, perms }) {
            owners.push(`${channelId} ${from} -> ${to}: ${perms.join(",")}`);
        },
        missingPerms: () => [],
        lacks: () => [],
    };

    const deps: RoomDeps = {
        repo: {
            async getConfig() {
                calls.push("getConfig");
                return config;
            },
            removeGenerator: async (id) => void generators.delete(id),
            async insertChannel(row) {
                const full = { ...row, created_at: new Date(now) };
                rows.set(row.channel_id, full);
                return full;
            },
            async setOwner(id, ownerId) {
                rows.set(id, { ...(rows.get(id) as ChannelRow), owner_id: ownerId });
            },
            deleteChannel: async (id) => void rows.delete(id),
            getName: async (_g, userId) => names.get(userId) ?? null,
            setName: async (_g, userId, name) => void names.set(userId, name),
            getBlock: async (_g, userId) => blocks.get(userId) ?? null,
            saveBlock: async (row) => void blocks.set(row.user_id, { ...row, notified: false }),
            async markNotified(_g, userId) {
                blocks.set(userId, { ...(blocks.get(userId) as BlockRow), notified: true });
            },
            removeBlock: async (_g, userId) => blocks.delete(userId),
        },
        gateway,
        notifier: {
            blocked: async (m) => void calls.push(`blocked ${m.id}`),
            refused: async (m, _gen, reason) => void calls.push(`refused ${m.id} ${reason}`),
            antispamBlock: async (_c, userId) => void calls.push(`alert ${userId}`),
            alert: async (_c, text) => void posts.push(text),
            failure: async (_c, userId) => void calls.push(`failure ${userId}`),
            log: async (_c, text) => void posts.push(text),
        },
        tracker: new ShortLivedTracker(),
        enabled: () => flaky.enabled,
        now: () => now,
        after(ms, fn) {
            const timer = { at: now + ms, fn };
            timers.push(timer);
            return () => {
                const i = timers.indexOf(timer);
                if (i >= 0) timers.splice(i, 1);
            };
        },
    };
    const service = createRoomService(deps);

    async function go(member: MemberInfo, to: string | null) {
        people.set(member.id, member);
        const from = where.get(member.id);
        if (from === (to ?? undefined)) return;
        if (to) where.set(member.id, to);
        else where.delete(member.id);
        if (from) await service.left(member, from);
        // Not awaited: the generator's queue is the one that triggered this move.
        if (to) void service.joined(member, to);
    }

    async function advance(ms: number) {
        now += ms;
        for (const timer of timers.filter((t) => t.at <= now)) {
            timers.splice(timers.indexOf(timer), 1);
            timer.fn();
        }
        await settle();
    }

    state.load([{ channel_id: "gen", guild_id: "g" }], []);
    return {
        service,
        config,
        flaky,
        go,
        advance,
        where,
        open,
        created,
        deleted,
        calls,
        posts,
        owners,
        names,
        blocks,
        rows,
        generators,
        async join(member: MemberInfo, to: string) {
            await go(member, to);
            await settle();
        },
        async leave(member: MemberInfo) {
            await go(member, null);
            await settle();
        },
    };
}

test("joining a generator creates, stores and moves", async () => {
    const t = setup();
    await t.join(person("ana"), "gen");
    expect(t.created).toEqual([{ guildId: "g", generatorId: "gen", name: "ANA's channel", copyGenerator: true }]);
    expect(t.where.get("ana")).toBe("vc1");
    expect(t.rows.get("vc1")).toMatchObject({ owner_id: "ana", creator_id: "ana", number: 1 });
    expect(state.channel("vc1")).toBeDefined();
});

test("any other channel makes no repository call, and bots never create", async () => {
    const t = setup();
    await t.join(person("ana"), "lobby");
    await t.leave(person("ana"));
    await t.join(person("bot", { isBot: true }), "gen");
    expect(t.calls).toEqual([]);
    expect(t.created).toEqual([]);
});

test("a member who leaves before the move leaves no channel behind", async () => {
    const t = setup();
    t.flaky.leaveBeforeMove = true;
    await t.join(person("ana"), "gen");
    expect(t.deleted).toEqual(["vc1"]);
    expect(t.rows.size).toBe(0);
    expect(state.channelsOf("g")).toEqual([]);
});

test("a refused move deletes the channel, tells the member and never counts as spam", async () => {
    const t = setup();
    t.flaky.moveRefused = true;
    for (let i = 0; i < 6; i++) {
        await t.join(person("ana"), "gen");
        await t.leave(person("ana"));
    }
    expect(t.calls).toContain("refused ana failed");
    expect(t.rows.size).toBe(0);
    expect(t.blocks.size).toBe(0);
});

test("two joins at the same moment create one channel at limit 1", async () => {
    const t = setup();
    const ana = person("ana");
    t.where.set("ana", "gen");
    await t.go(ana, "gen");
    await Promise.all([t.service.joined(ana, "gen"), t.service.joined(ana, "gen")]);
    await settle();
    expect(t.created).toHaveLength(1);
});

test("two members at the same moment get different numbers", async () => {
    const t = setup({ name_mode: "server", name_template: "Voice {number}" });
    await Promise.all([t.join(person("ana"), "gen"), t.join(person("kiko"), "gen")]);
    await settle();
    expect(t.created.map((c) => c.name)).toEqual(["Voice 1", "Voice 2"]);
});

test("at the member limit, joining again goes back to the owned channel", async () => {
    const t = setup({ flags: { PASS_OWNERSHIP: false } });
    await t.join(person("ana"), "gen");
    await t.join(person("kiko"), "vc1");
    await t.join(person("ana"), "gen");
    expect(t.created).toHaveLength(1);
    expect(t.where.get("ana")).toBe("vc1");
});

test("a blocked member is disconnected every time and told once", async () => {
    const t = setup();
    await t.service.block({ guildId: "g", userId: "ana", by: "staff", seconds: null, reason: null });
    await t.join(person("ana"), "gen");
    await t.join(person("ana"), "gen");
    expect(t.calls.filter((c) => c === "disconnect ana")).toHaveLength(2);
    expect(t.calls.filter((c) => c === "blocked ana")).toHaveLength(1);
    expect(t.created).toEqual([]);
});

test("a full server and a refused creation disconnect and say why", async () => {
    const full = setup({ server_limit: 1 });
    await full.join(person("ana"), "gen");
    await full.join(person("kiko"), "gen");
    expect(full.calls).toContain("refused kiko server_full");
    expect(full.where.has("kiko")).toBe(false);
    state.clear();
    const broken = setup();
    broken.flaky.createFails = true;
    await broken.join(person("ana"), "gen");
    expect(broken.calls).toContain("refused ana failed");
    // The queue survives the failure.
    broken.flaky.createFails = false;
    await broken.join(person("ana"), "gen");
    expect(broken.where.get("ana")).toBe("vc1");
});

test("an empty channel is deleted right away, bots do not count", async () => {
    const t = setup();
    await t.join(person("ana"), "gen");
    await t.join(person("bot", { isBot: true }), "vc1");
    await t.leave(person("ana"));
    expect(t.deleted).toEqual(["vc1"]);
    expect(t.rows.size).toBe(0);
});

test("the delete delay restarts when someone comes back", async () => {
    const t = setup({ empty_delay_s: 10 });
    await t.join(person("ana"), "gen");
    await t.leave(person("ana"));
    await t.advance(6_000);
    await t.join(person("kiko"), "vc1");
    await t.advance(6_000);
    expect(t.deleted).toEqual([]);
    await t.leave(person("kiko"));
    await t.advance(6_000);
    expect(t.deleted).toEqual([]);
    await t.advance(4_000);
    expect(t.deleted).toEqual(["vc1"]);
});

test("a channel that could not be deleted stays tracked", async () => {
    const t = setup();
    await t.join(person("ana"), "gen");
    t.flaky.deleteFails = true;
    await t.leave(person("ana")).catch(() => {});
    expect(t.rows.has("vc1")).toBe(true);
    t.flaky.deleteFails = false;
    await t.service.reconcile();
    expect(t.rows.size).toBe(0);
});

test("ownership passes to who joined first, never to a bot", async () => {
    const t = setup();
    await t.join(person("ana"), "gen");
    await t.join(person("bot", { isBot: true }), "vc1");
    await t.join(person("zed"), "vc1");
    await t.join(person("kiko"), "vc1");
    await t.leave(person("ana"));
    expect(t.rows.get("vc1")?.owner_id).toBe("zed");
    expect(state.channel("vc1")).toMatchObject({ owner_id: "zed", creator_id: "ana" });
});

test("with PASS_OWNERSHIP off the owner stays", async () => {
    const t = setup({ flags: { PASS_OWNERSHIP: false } });
    await t.join(person("ana"), "gen");
    await t.join(person("kiko"), "vc1");
    await t.leave(person("ana"));
    expect(t.rows.get("vc1")?.owner_id).toBe("ana");
});

async function spam(t: ReturnType<typeof setup>, who: MemberInfo, times = 5) {
    for (let i = 0; i < times; i++) {
        await t.join(who, "gen");
        await t.leave(who);
        await t.advance(1_000);
    }
}

test("5 short-lived channels block for 30 minutes and alert the staff", async () => {
    const t = setup();
    await spam(t, person("ana"), 4);
    expect(t.blocks.size).toBe(0);
    await spam(t, person("ana"), 1);
    expect(t.blocks.get("ana")).toMatchObject({ blocked_by: null, reason: "Created 5 short-lived channels in 10 minutes" });
    expect(t.blocks.get("ana")?.expires_at).toEqual(new Date(1_000_000 + 4_000 + 30 * 60_000));
    expect(t.calls).toContain("alert ana");
});

test("antispam spares bypassing staff, and stays quiet when off", async () => {
    const off = setup({ flags: { ANTISPAM: false } });
    await spam(off, person("ana"));
    expect(off.blocks.size).toBe(0);
    state.clear();
    const staff = setup();
    await spam(staff, person("mod", { isStaff: true }));
    expect(staff.blocks.size).toBe(0);
    state.clear();
    const strict = setup({ flags: { STAFF_BYPASS: false } });
    await spam(strict, person("mod", { isStaff: true }));
    expect(strict.blocks.size).toBe(1);
});

test("antispam never replaces a block that staff made meanwhile", async () => {
    const t = setup();
    await spam(t, person("ana"), 4);
    await t.join(person("ana"), "gen");
    t.blocks.set("ana", { guild_id: "g", user_id: "ana", reason: "x", blocked_by: "staff", expires_at: null, notified: true });
    await t.leave(person("ana"));
    expect(t.blocks.get("ana")).toMatchObject({ blocked_by: "staff", expires_at: null });
});

test("a channel deleted by hand is forgotten, generators too", async () => {
    const t = setup();
    await t.join(person("ana"), "gen");
    await t.service.channelDeleted("vc1");
    await t.service.channelDeleted("gen");
    await t.service.channelDeleted("unrelated");
    expect(t.rows.size).toBe(0);
    expect(t.generators.size).toBe(0);
    expect(state.isGenerator("gen")).toBe(false);
});

test("the saved name is used only while members choose", async () => {
    const t = setup();
    t.names.set("ana", "ana's cave");
    await t.join(person("ana"), "gen");
    expect(t.created[0]?.name).toBe("ana's cave");
    state.clear();
    const server = setup({ name_mode: "server", name_template: "Voice {number}" });
    server.names.set("ana", "ana's cave");
    await server.join(person("ana"), "gen");
    expect(server.created[0]?.name).toBe("Voice 1");
});

test("rename names the next channel and leaves the open one alone", async () => {
    const t = setup();
    const ana = person("ana");
    await t.join(ana, "gen");
    expect(await t.service.rename({ guildId: "g", targetId: "ana", name: " den " })).toBe("den");
    expect(t.created.map((c) => c.name)).toEqual(["ANA's channel"]);
    await t.leave(ana);
    await t.join(ana, "gen");
    expect(t.created.map((c) => c.name)).toEqual(["ANA's channel", "den"]);
});

test("rename is refused when the server sets the names", async () => {
    const t = setup({ name_mode: "server" });
    await expect(t.service.rename({ guildId: "g", targetId: "ana", name: "x" })).rejects.toThrow(
        new TempVcError("This server sets the channel names."),
    );
    expect(t.names.size).toBe(0);
});

test("CLOSE_ON_BLOCK deletes the member's channel", async () => {
    const keep = setup();
    await keep.join(person("ana"), "gen");
    await keep.service.block({ guildId: "g", userId: "ana", by: "s", seconds: 60, reason: "x" });
    expect(keep.deleted).toEqual([]);
    expect(keep.blocks.get("ana")?.expires_at).toEqual(new Date(1_060_000));
    state.clear();
    const close = setup({ flags: { CLOSE_ON_BLOCK: true } });
    await close.join(person("ana"), "gen");
    await close.service.block({ guildId: "g", userId: "ana", by: "s", seconds: null, reason: null });
    expect(close.deleted).toEqual(["vc1"]);
    expect(close.rows.size).toBe(0);
});

const saved = (id: string, guild = "g"): ChannelRow => ({
    channel_id: id,
    guild_id: guild,
    owner_id: "ana",
    creator_id: "ana",
    number: 1,
    created_at: new Date(0),
});

test("reconcile drops gone channels, deletes empty ones, keeps used ones and serves who is waiting", async () => {
    const t = setup();
    for (const id of ["gone", "empty", "used"]) t.rows.set(id, saved(id));
    state.load([{ channel_id: "gen", guild_id: "g" }], [saved("gone"), saved("empty"), saved("used")]);
    t.open.add("empty").add("used");
    await t.join(person("zed"), "used");
    t.where.set("kiko", "gen");
    await t.go(person("kiko"), "gen");
    await t.service.reconcile();
    await settle();
    expect([...t.rows.keys()].sort()).toEqual(["used", "vc1"]);
    expect(t.deleted).toEqual(["empty"]);
    expect(t.where.get("kiko")).toBe("vc1");
});

test("reconcile leaves an unavailable server and other servers alone", async () => {
    const t = setup();
    t.rows.set("gone", saved("gone"));
    t.rows.set("far", saved("far", "g2"));
    state.load([{ channel_id: "gen", guild_id: "g" }], [saved("gone"), saved("far", "g2")]);
    t.flaky.ready = false;
    await t.service.reconcile();
    expect(t.rows.size).toBe(2);
    t.flaky.ready = true;
    await t.service.reconcile("g");
    expect([...t.rows.keys()]).toEqual(["far"]);
});

test("joining again while the old channel is being deleted creates a new one", async () => {
    const t = setup();
    const ana = person("ana");
    await t.join(ana, "gen");
    t.flaky.duringDelete = async () => {
        t.flaky.duringDelete = null;
        await t.go(ana, "gen");
        await settle();
    };
    await t.leave(ana);
    await settle();
    expect(t.where.get("ana")).toBe("vc2");
    expect([...t.rows.keys()]).toEqual(["vc2"]);
});

test("a refused move back to the owned channel is said, not ignored", async () => {
    const t = setup({ flags: { PASS_OWNERSHIP: false } });
    await t.join(person("ana"), "gen");
    await t.join(person("kiko"), "vc1");
    t.flaky.moveRefused = true;
    await t.join(person("ana"), "gen");
    expect(t.calls).toContain("refused ana failed");
    expect(t.where.has("ana")).toBe(false);
});

test("a refused move is told even when the new channel can't be deleted", async () => {
    const t = setup();
    t.flaky.moveRefused = true;
    t.flaky.deleteFails = true;
    await t.join(person("ana"), "gen");
    expect(t.calls).toContain("refused ana failed");
    expect(t.where.has("ana")).toBe(false);
});

test("a member who went on to another channel is left there", async () => {
    const t = setup();
    t.flaky.switchBeforeMove = true;
    await t.join(person("ana"), "gen");
    expect(t.where.get("ana")).toBe("lobby");
    expect(t.deleted).toEqual(["vc1"]);
    expect(t.calls).not.toContain("refused ana failed");
});

test("a member who leaves the server leaves no channel behind", async () => {
    const t = setup();
    await t.join(person("ana"), "gen");
    await t.join(person("zed"), "gen");
    await t.join(person("kiko"), "vc2");
    t.where.delete("ana");
    t.where.delete("zed");
    await t.service.memberGone("g");
    expect(t.deleted).toEqual(["vc1"]);
    expect(t.rows.get("vc2")?.owner_id).toBe("kiko");
});

test("whoever revives an ownerless channel owns it, after a delay or a restart", async () => {
    const t = setup({ empty_delay_s: 10 });
    await t.join(person("ana"), "gen");
    await t.leave(person("ana"));
    await t.join(person("kiko"), "vc1");
    expect(t.rows.get("vc1")?.owner_id).toBe("kiko");
    state.clear();
    const boot = setup();
    boot.rows.set("used", saved("used"));
    state.load([], [saved("used")]);
    boot.open.add("used");
    boot.where.set("zed", "used");
    await boot.go(person("zed"), "used");
    await boot.service.reconcile();
    expect(boot.rows.get("used")?.owner_id).toBe("zed");
});

test("reconcile never deletes a channel whose member is still being moved", async () => {
    const t = setup();
    t.flaky.duringMove = async () => {
        void t.service.reconcile("g");
        await settle();
    };
    await t.join(person("ana"), "gen");
    await settle();
    await settle();
    expect(t.where.get("ana")).toBe("vc1");
    expect(t.deleted).toEqual([]);
});

test("a saved name with a link is not used once links are blocked", async () => {
    const t = setup();
    t.names.set("ana", "discord.gg/x");
    await t.join(person("ana"), "gen");
    expect(t.created[0]?.name).toBe("ANA's channel");
});

test("a new channel is not taken for empty while the owner's voice event is late", async () => {
    const t = setup();
    t.flaky.eventLate = true;
    await t.join(person("ana"), "gen");
    await t.service.reconcile("g");
    await t.service.memberGone("g");
    await t.join(person("kiko"), "vc1");
    expect(t.deleted).toEqual([]);
    expect(t.rows.get("vc1")?.owner_id).toBe("ana");
    await t.join(person("ana"), "vc1");
    await t.advance(60_000);
    expect(t.deleted).toEqual([]);
});

test("a new channel whose owner never shows up is deleted", async () => {
    const t = setup();
    t.flaky.eventLate = true;
    await t.join(person("ana"), "gen");
    t.where.delete("ana");
    await t.advance(60_000);
    expect(t.deleted).toEqual(["vc1"]);
});

test("a member leaving the server closes every emptied channel, even when one can't be deleted", async () => {
    const t = setup();
    await t.join(person("ana"), "gen");
    await t.join(person("kiko"), "gen");
    t.where.clear();
    t.flaky.duringDelete = async () => {
        t.flaky.duringDelete = null;
        throw new Error("no permission");
    };
    await t.service.memberGone("g").catch(() => {});
    expect(t.deleted).toEqual(["vc2"]);
});

test("the owner gets the chosen permissions, and they move on with the ownership", async () => {
    const t = setup({ owner_perms: ["MoveMembers", "ManageMessages"] });
    await t.join(person("ana"), "gen");
    await t.join(person("kiko"), "vc1");
    await t.leave(person("ana"));
    expect(t.owners).toEqual(["vc1 null -> ana: MoveMembers,ManageMessages", "vc1 ana -> kiko: MoveMembers,ManageMessages"]);
    expect(t.posts.at(-1)).toContain("<@kiko>");
});

test("without OWNER_PERMS nobody gets permissions, but an old owner still loses theirs", async () => {
    const t = setup({ flags: { OWNER_PERMS: false } });
    await t.join(person("ana"), "gen");
    expect(t.owners).toEqual([]);
    await t.join(person("kiko"), "vc1");
    await t.leave(person("ana"));
    expect(t.owners).toEqual(["vc1 ana -> kiko: "]);
});

test("staff blocks, unblocks and failed channels are alerted", async () => {
    const t = setup();
    await t.service.block({ guildId: "g", userId: "ana", by: "mod", seconds: null, reason: "spam" });
    expect(t.posts.at(-1)).toContain("<@mod> blocked <@ana>");
    expect(await t.service.unblock({ guildId: "g", userId: "ana", by: "mod" })).toBe(true);
    expect(t.posts.at(-1)).toContain("<@mod> unblocked <@ana>");
    const before = t.posts.length;
    expect(await t.service.unblock({ guildId: "g", userId: "ana", by: "mod" })).toBe(false);
    expect(t.posts).toHaveLength(before);
    t.flaky.createFails = true;
    await t.join(person("ana"), "gen");
    expect(t.calls).toContain("failure ana");
});

test("a generator deleted while the bot was offline is cleaned up", async () => {
    const t = setup();
    t.open.delete("gen");
    await t.service.reconcile();
    expect(t.generators.size).toBe(0);
    expect(state.isGenerator("gen")).toBe(false);
});

test("switched off, generators and restarts create nothing, but an open channel still closes when empty", async () => {
    const t = setup();
    await t.join(person("ana"), "gen");
    t.flaky.enabled = false;
    await t.join(person("bia"), "gen");
    await t.service.reconcile("g");
    expect(t.created).toHaveLength(1);
    expect(t.where.get("bia")).toBe("gen");
    await t.leave(person("ana"));
    expect(t.deleted).toEqual(["vc1"]);
});
