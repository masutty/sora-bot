import { afterEach, beforeEach, expect, test } from "bun:test";
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { cacheStaffRoles, clickerLevel, forgetStaffRoles, handOutProblem, hasStaffRoles, staffAccess, staffLevel } from "./staff.service";

beforeEach(() =>
    cacheStaffRoles([
        { guild_id: "g", role_id: "a", level: "admin" },
        { guild_id: "g", role_id: "m", level: "mod" },
    ]),
);
afterEach(() => cacheStaffRoles([]));

const member = (roles: string[], perms: bigint = 0n, guildId = "g") =>
    ({
        id: "u",
        guild: { id: guildId },
        permissions: new PermissionsBitField(perms),
        roles: { cache: new Map(roles.map((r) => [r, {}])), highest: { position: 5 } },
    }) as never;

test("the higher level wins, Administrator is always admin, and roles count only in their server", () => {
    expect(staffLevel(member([]))).toBeNull();
    expect(staffLevel(member(["m"]))).toBe("mod");
    expect(staffLevel(member(["m", "a"]))).toBe("admin");
    expect(staffLevel(member([], PermissionFlagsBits.Administrator))).toBe("admin");
    expect(staffLevel(member(["a"], 0n, "other"))).toBeNull();
    expect(staffLevel(null)).toBeNull();
    expect([hasStaffRoles("g"), hasStaffRoles("other")]).toEqual([true, false]);
});

test("a click reads roles from a cached member or from raw ids", () => {
    const click = (roles: unknown) => clickerLevel({ guildId: "g", member: { roles }, memberPermissions: null } as never);
    expect(click(["m"])).toBe("mod");
    expect(click({ cache: new Map([["a", {}]]) })).toBe("admin");
    expect(click([])).toBeNull();
});

test("a moderator runs only what the command allows", () => {
    const access = staffAccess((path) => path === "pause");
    expect(access.allows(member(["m"]), "pause")).toBe(true);
    expect(access.allows(member(["m"]), "setup")).toBe(false);
    expect(access.allows(member(["a"]), "setup")).toBe(true);
    expect(access.allows(member([]), "pause")).toBe(false);
});

test("a staff administrator can't have the bot hand out a staff role or one Discord wouldn't let them give", async () => {
    const guild = (giver: unknown) =>
        ({
            id: "g",
            members: { fetch: async () => giver },
            roles: {
                cache: new Map([
                    ["low", { position: 1, permissions: new PermissionsBitField() }],
                    ["ban", { position: 1, permissions: new PermissionsBitField(PermissionFlagsBits.BanMembers) }],
                    ["high", { position: 5, permissions: new PermissionsBitField() }],
                    ["a", { position: 1, permissions: new PermissionsBitField() }],
                ]),
            },
        }) as never;
    const staff = guild(member(["a"]));
    expect(await handOutProblem(staff, "u", "low")).toBeNull();
    expect(await handOutProblem(staff, "u", "ban")).toContain("permissions you don't have");
    expect(await handOutProblem(staff, "u", "high")).toContain("highest role");
    expect(await handOutProblem(staff, "u", "a")).toContain("staff role");
    expect(await handOutProblem(guild(member([], PermissionFlagsBits.Administrator)), "u", "high")).toBeNull();
});

test("a deleted role is forgotten, and losing the last one is reported", async () => {
    const removed: string[][] = [];
    const remove = async (_guildId: string, ids: string[]) => void removed.push(ids);
    expect(await forgetStaffRoles("g", (id) => id === "other", remove)).toBe(false);
    expect(removed).toEqual([]);
    expect(await forgetStaffRoles("g", (id) => id === "a", remove)).toBe(false);
    expect(staffLevel(member(["a"]))).toBeNull();
    expect(await forgetStaffRoles("g", (id) => id === "m", remove)).toBe(true);
    expect(hasStaffRoles("g")).toBe(false);
    expect(removed).toEqual([["a"], ["m"]]);
});
