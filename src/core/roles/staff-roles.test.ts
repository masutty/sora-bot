import { afterEach, expect, test } from "bun:test";
import { type Guild, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { handOutProblem, isStaffRole, registerStaffRoles, STAFF_ROLE_REFUSAL } from "./staff-roles";

afterEach(() => {
    registerStaffRoles("t-a", undefined);
    registerStaffRoles("t-b", undefined);
});

const guild = (permissions: bigint, found = true) =>
    ({
        id: "g",
        members: {
            fetch: async () => {
                if (!found) throw new Error("Unknown Member");
                return { id: "u", permissions: new PermissionsBitField(permissions), roles: { highest: { position: 5 } } };
            },
        },
        roles: {
            cache: new Map([
                ["staff", { position: 1, permissions: 0n }],
                ["low", { position: 1, permissions: 0n }],
                ["high", { position: 5, permissions: 0n }],
                ["ban", { position: 1, permissions: PermissionFlagsBits.BanMembers }],
            ]),
        },
    }) as unknown as Guild;

test("only an administrator hands out a staff role, of any module", async () => {
    registerStaffRoles("t-a", () => ["other"]);
    registerStaffRoles("t-b", async (guildId) => (guildId === "g" ? ["staff"] : []));
    expect(await handOutProblem(guild(PermissionFlagsBits.ManageRoles), "u", "staff")).toBe(STAFF_ROLE_REFUSAL);
    expect(await handOutProblem(guild(PermissionFlagsBits.Administrator), "u", "staff")).toBeNull();
    registerStaffRoles("t-b", undefined);
    expect(await handOutProblem(guild(PermissionFlagsBits.ManageRoles), "u", "staff")).toBeNull();
});

test("the giver's own rank and permissions still count", async () => {
    const g = guild(PermissionFlagsBits.ManageRoles);
    expect(await handOutProblem(g, "u", "low")).toBeNull();
    expect(await handOutProblem(g, "u", "high")).toContain("highest role");
    expect(await handOutProblem(g, "u", "ban")).toContain("permissions you don't have");
    expect(await handOutProblem(g, "u", "gone")).toContain("no longer exists");
    expect(await handOutProblem(guild(0n, false), "u", "low")).toContain("not in this server");
});

test("a module that can't be read makes every role a staff role", async () => {
    registerStaffRoles("t-a", async () => {
        throw new Error("down");
    });
    expect(await isStaffRole("g", "low")).toBe(true);
});
