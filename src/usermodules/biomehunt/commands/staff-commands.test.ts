import { afterEach, beforeEach, expect, test } from "bun:test";
import { PermissionsBitField } from "discord.js";
import { guildBodies } from "@/core/command/slash-sync";
import { checkGuards } from "@/core/guards";
import { registerToggle } from "@/core/modules/module-state";
import type { CommandDefinition } from "@/types";
import { cacheStaffRoles } from "../services/staff.service";
import admin from "./admin.command";
import checkVote from "./check-vote.command";
import manageMember from "./manage-member.command";
import network from "./network.command";
import stats from "./stats.command";
import vote from "./vote.command";

const commands = ([admin, checkVote, manageMember, network, stats, vote] as CommandDefinition[]).map((c) => ({ ...c, cog: "t-staff" }));

beforeEach(() => {
    registerToggle("t-staff", { default: true });
    cacheStaffRoles([
        { guild_id: "g", role_id: "a", level: "admin" },
        { guild_id: "g", role_id: "m", level: "mod" },
    ]);
});
afterEach(() => {
    registerToggle("t-staff", undefined);
    cacheStaffRoles([]);
});

const allowed = async (cmd: CommandDefinition, role: string, path: string | null) => {
    const member = { guild: { id: "g" }, permissions: new PermissionsBitField(), roles: { cache: new Map([[role, {}]]) } };
    return (await checkGuards({ user: { id: "u" } as never, member: member as never, path }, cmd)) === null;
};

test("what each staff role may run", async () => {
    for (const path of ["guide", "member", "pause", "unpause"]) expect(await allowed(admin as CommandDefinition, "m", path)).toBe(true);
    for (const path of ["setup", "flags", "quotas", "shop", "forwarding", "settings", "badges:set", "badges:list"]) {
        expect(await allowed(admin as CommandDefinition, "m", path)).toBe(false);
        expect(await allowed(admin as CommandDefinition, "a", path)).toBe(true);
    }
    for (const cmd of [stats, vote, checkVote, manageMember]) expect(await allowed(cmd as CommandDefinition, "m", null)).toBe(true);
    expect(await allowed(network as CommandDefinition, "m", null)).toBe(false);
    expect(await allowed(network as CommandDefinition, "a", null)).toBe(true);
    for (const cmd of commands) expect(await allowed(cmd, "other", null)).toBe(false);
});

test("only servers with staff roles show the commands to everyone", () => {
    expect(guildBodies(commands, "g")).toHaveLength(commands.length);
    for (const body of guildBodies(commands, "g")) expect(body.default_member_permissions ?? null).toBeNull();
    const admins = guildBodies(commands, "other").filter((b) => b.default_member_permissions);
    expect(admins.map((b) => b.name)).toEqual(expect.arrayContaining(["admin", "network", "stats"]));
});
