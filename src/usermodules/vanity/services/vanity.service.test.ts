import { beforeEach, expect, test } from "bun:test";
import { type VanityDiscord, type VanityRepo, vanityService } from "./vanity.service";

let vanity: Set<string>;
let grants: Set<string>;
let held: Map<string, Set<string>>;
let refusal: string | null;
let unreachable: Set<string>;
let staff: Set<string>;
let handOut: string | null;
let danger: string | null;
/** When set, only this role carries `danger`. */
let dangerOnly: string | null;
let failing: Set<string>;
let existing: Set<string> | null;
let holdingCalls = 0;
const key = (u: string, r: string) => `${u}:${r}`;

const repo: VanityRepo = {
    async addVanityRole(_g, r) {
        if (vanity.has(r)) return false;
        vanity.add(r);
        return true;
    },
    isVanityRole: async (_g, r) => vanity.has(r),
    listVanityRoles: async () => [...vanity].map((r) => ({ roleId: r, members: [...grants].filter((k) => k.endsWith(`:${r}`)).length })),
    async deleteRole(_g, r) {
        vanity.delete(r);
        for (const k of [...grants]) if (k.endsWith(`:${r}`)) grants.delete(k);
    },
    async grant(_g, u, r) {
        if (grants.has(key(u, r))) return false;
        grants.add(key(u, r));
        return true;
    },
    revoke: async (_g, u, r) => grants.delete(key(u, r)),
    listUserRoles: async (_g, u) => [...grants].filter((k) => k.startsWith(`${u}:`)).map((k) => k.split(":")[1] as string),
    listRoleMembers: async (_g, r) => [...grants].filter((k) => k.endsWith(`:${r}`)).map((k) => k.split(":")[0] as string),
};

const discord: VanityDiscord = {
    canGive: async () => refusal,
    handOutProblem: async () => handOut,
    isStaffRole: async (_g, r) => staff.has(r),
    canBotGive: async (_g, r) => !unreachable.has(r),
    danger: (_g, r) => (dangerOnly && r !== dangerOnly ? null : danger),
    roleExists: (_g, r) => existing === null || existing.has(r),
    async holding(_g, r, ids) {
        holdingCalls++;
        return ids.filter((u) => held.get(u)?.has(r));
    },
    memberRoles: async (_g, u) => (held.get(u) ? [...(held.get(u) as Set<string>)] : null),
    async add(_g, u, r) {
        if (failing.has(r)) throw new Error("Missing Permissions");
        held.get(u)?.add(r);
    },
    async remove(_g, u, r) {
        if (failing.has(r)) throw new Error("Missing Permissions");
        held.get(u)?.delete(r);
    },
};

const svc = vanityService(repo, discord);

beforeEach(() => {
    vanity = new Set();
    grants = new Set();
    held = new Map([
        ["u", new Set<string>()],
        ["v", new Set<string>()],
    ]);
    refusal = null;
    unreachable = new Set();
    staff = new Set();
    handOut = null;
    danger = null;
    dangerOnly = null;
    failing = new Set();
    existing = null;
});

test("a staff role is handed out only by who may, and never turned on by a member", async () => {
    handOut = "Only members with Discord's Administrator permission can hand out a staff role.";
    await expect(svc.makeVanity("g", "s", "a")).rejects.toThrow("hand out a staff role");
    vanity.add("a");
    await expect(svc.grant({ guildId: "g", by: "s", userIds: ["u"], roleId: "a" })).rejects.toThrow("hand out a staff role");
    expect(grants.size).toBe(0);
    await svc.unmakeVanity("g", "s", "a");

    handOut = null;
    staff.add("a");
    expect(await svc.makeVanity("g", "admin", "a")).toContain("members can't turn it on");
    await svc.grant({ guildId: "g", by: "admin", userIds: ["u"], roleId: "a" });
    expect(await svc.choices("g", "u")).toEqual({ roles: [], unreachable: ["a"] });
    await svc.apply({ guildId: "g", userId: "u", pageRoles: ["a"], picked: ["a"] });
    expect(held.get("u")?.has("a")).toBe(false);
});

test("making a vanity role checks the giver, and adds the danger line", async () => {
    danger = "⚠️ <@&a> has Ban Members.";
    expect(await svc.makeVanity("g", "s", "a")).toBe("<@&a> is now a vanity role.\n⚠️ <@&a> has Ban Members.");
    await expect(svc.makeVanity("g", "s", "a")).rejects.toThrow("<@&a> is already a vanity role.");
    refusal = "Your highest role is not above that role.";
    await expect(svc.makeVanity("g", "s", "b")).rejects.toThrow(refusal);
});

test("grant asks first when the role isn't a vanity role", async () => {
    expect(await svc.grant({ guildId: "g", by: "s", userIds: ["u"], roleId: "a" })).toEqual({ kind: "notVanity" });
    vanity.add("a");
    expect(await svc.grant({ guildId: "g", by: "s", userIds: ["u", "v"], roleId: "a" })).toEqual({
        kind: "done",
        text: "Granted <@&a> to <@u>, <@v>.",
    });
    expect(await svc.grant({ guildId: "g", by: "s", userIds: ["u"], roleId: "a" })).toEqual({
        kind: "done",
        text: "<@u> already has <@&a>.",
    });
});

test("grant refuses what the giver can't give", async () => {
    vanity.add("a");
    refusal = "Your highest role is not above that role.";
    await expect(svc.grant({ guildId: "g", by: "s", userIds: ["u"], roleId: "a" })).rejects.toThrow(refusal);
});

test("revoke only takes the permission, and names who still has the role on", async () => {
    vanity.add("a");
    grants.add(key("u", "a"));
    grants.add(key("v", "a"));
    held.get("u")?.add("a");
    expect(await svc.revoke({ guildId: "g", by: "s", userIds: ["u", "v"], roleId: "a" })).toEqual({
        text: "Revoked <@&a> from <@u>, <@v>.",
        holding: ["u"],
    });
    expect(held.get("u")?.has("a")).toBe(true);
    await expect(svc.revoke({ guildId: "g", by: "s", userIds: ["u"], roleId: "a" })).rejects.toThrow(
        "<@u> doesn't have <@&a> as a vanity role.",
    );
});

test("takeOff removes the role, and says so when it can't", async () => {
    held.get("u")?.add("a");
    expect(await svc.takeOff("g", ["u"], "a")).toBe("Took <@&a> off <@u>.");
    held.get("u")?.add("b");
    failing.add("b");
    await expect(svc.takeOff("g", ["u"], "b")).rejects.toThrow("I couldn't remove <@&b> from <@u>, so check my role position.");
});

test("holders are the granted members who have the role on", async () => {
    vanity.add("a");
    grants.add(key("u", "a"));
    grants.add(key("v", "a"));
    held.get("v")?.add("a");
    expect(await svc.holders("g", "a")).toEqual(["v"]);
});

test("roles drops vanity roles deleted while the bot was away", async () => {
    vanity.add("a");
    vanity.add("gone");
    existing = new Set(["a"]);
    expect(await svc.roles("g")).toEqual([{ roleId: "a", members: 0 }]);
    expect(vanity.has("gone")).toBe(false);
});

test("choices marks what the member has and splits roles the bot can't give", async () => {
    for (const r of ["a", "b", "c"]) grants.add(key("u", r));
    held.get("u")?.add("b");
    unreachable.add("c");
    expect(await svc.choices("g", "u")).toEqual({
        roles: [
            { id: "a", on: false },
            { id: "b", on: true },
        ],
        unreachable: ["c"],
    });
});

test("apply only touches the page's granted roles and keeps going past a failure", async () => {
    for (const r of ["a", "b", "c"]) grants.add(key("u", r));
    held.get("u")?.add("c");
    failing.add("b");
    expect(await svc.apply({ guildId: "g", userId: "u", pageRoles: ["a", "b", "c"], picked: ["a", "b", "x"] })).toEqual({
        text: "Added <@&a>. Removed <@&c>. I couldn't change <@&b>, so check my role position.",
        on: ["a"],
    });
});

test("revoking or removing a vanity role needs the same rank as giving it", async () => {
    vanity.add("a");
    grants.add(key("u", "a"));
    refusal = "Your highest role is not above that role.";
    await expect(svc.revoke({ guildId: "g", by: "s", userIds: ["u"], roleId: "a" })).rejects.toThrow(refusal);
    expect(grants.has(key("u", "a"))).toBe(true);
    await expect(svc.unmakeVanity("g", "s", "a")).rejects.toThrow(refusal);
    expect(vanity.has("a")).toBe(true);
});

test("a granted role that got staff permissions later can't be turned on, only off", async () => {
    for (const r of ["a", "b"]) grants.add(key("u", r));
    held.get("u")?.add("b");
    danger = "⚠️ has Administrator.";
    dangerOnly = "a";
    expect(await svc.choices("g", "u")).toEqual({ roles: [{ id: "b", on: true }], unreachable: ["a"] });
    expect(await svc.apply({ guildId: "g", userId: "u", pageRoles: ["a", "b"], picked: ["a"] })).toEqual({
        text: "Removed <@&b>. I couldn't change <@&a>, so check my role position.",
        on: [],
    });
    expect(held.get("u")?.has("a")).toBe(false);
});

test("a revoke of several members names the ones who had no grant", async () => {
    vanity.add("a");
    grants.add(key("u", "a"));
    expect(await svc.revoke({ guildId: "g", by: "s", userIds: ["u", "v"], roleId: "a" })).toEqual({
        text: "Revoked <@&a> from <@u>.\n<@v> didn't have it.",
        holding: [],
    });
});

test("the make-it-a-vanity-role prompt doesn't fail when the role already is one", async () => {
    vanity.add("a");
    expect(await svc.makeVanity("g", "s", "a", { orExisting: true })).toBe("<@&a> is already a vanity role.");
});

test("holders asks Discord once for all the granted members", async () => {
    vanity.add("a");
    for (const u of ["u", "v"]) grants.add(key(u, "a"));
    held.get("u")?.add("a");
    holdingCalls = 0;
    expect(await svc.holders("g", "a")).toEqual(["u"]);
    expect(holdingCalls).toBe(1);
});
