import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { registerStaffRoles } from "@/core/roles/staff-roles";
import * as approvals from "../repository/role-approvals.repository";
import * as jobs from "../repository/role-jobs.repository";
import { mayGiveRole, recordRolePick } from "./role-approval.service";

let approved: Set<string>;
let released: string[];
let spies: Array<{ mockRestore(): void }>;

beforeEach(() => {
    approved = new Set();
    released = [];
    registerStaffRoles("test-tickets", () => ["staff"]);
    spies = [
        spyOn(approvals, "isRoleApproved").mockImplementation(async (_g, roleId, use) => approved.has(`${roleId}:${use}`)),
        spyOn(approvals, "approveRole").mockImplementation(async (_g, roleId, use) => void approved.add(`${roleId}:${use}`)),
        spyOn(approvals, "revokeRoleApproval").mockImplementation(async (_g, roleId, use) => void approved.delete(`${roleId}:${use}`)),
        spyOn(jobs, "releaseRoleJobs").mockImplementation(async (_g, roleId) => void released.push(roleId)),
    ];
});
afterEach(() => {
    registerStaffRoles("test-tickets", undefined);
    for (const spy of spies) spy.mockRestore();
});

const guildOf = (permission: bigint) =>
    ({ id: "g", members: { fetch: async () => ({ permissions: new PermissionsBitField(permission) }) } }) as never;
const administrator = guildOf(PermissionFlagsBits.Administrator);
const manager = guildOf(PermissionFlagsBits.ManageGuild);

test("only an Administrator's pick lets the bot give a staff role, and only for what it was picked for", async () => {
    expect(await mayGiveRole("g", "plain", "shop")).toBe(true);
    await recordRolePick(manager, "u", "staff", "shop");
    expect(await mayGiveRole("g", "staff", "shop")).toBe(false);
    await recordRolePick(administrator, "u", "staff", "shop");
    expect(await mayGiveRole("g", "staff", "shop")).toBe(true);
    expect(await mayGiveRole("g", "staff", "quota")).toBe(false);
    expect(released).toEqual(["staff"]);
});

test("a role picked before it was a staff role needs a new pick", async () => {
    registerStaffRoles("test-tickets", () => []);
    await recordRolePick(administrator, "u", "staff", "quota");
    registerStaffRoles("test-tickets", () => ["staff"]);
    expect(await mayGiveRole("g", "staff", "quota")).toBe(false);
});

test("someone else making it easier to get ends the approval; an Administrator doing it doesn't", async () => {
    await recordRolePick(administrator, "u", "staff", "shop");
    await recordRolePick(administrator, "u", "staff", "shop", false);
    expect(await mayGiveRole("g", "staff", "shop")).toBe(true);
    await recordRolePick(manager, "u", "staff", "shop", false);
    expect(await mayGiveRole("g", "staff", "shop")).toBe(false);
});
