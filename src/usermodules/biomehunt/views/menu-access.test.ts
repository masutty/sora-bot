import { afterEach, beforeEach, expect, test } from "bun:test";
import { PermissionsBitField } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { cacheStaffRoles, forStaff } from "../services/staff.service";
import { networkMenuFor } from "./network-menu.open";
import { guideFor, settingsFor, setupFor } from "./onboarding.open";
import { reviewQueueFor } from "./vote-review.open";

beforeEach(() =>
    cacheStaffRoles([
        { guild_id: "g", role_id: "admin-role", level: "admin" },
        { guild_id: "g", role_id: "mod-role", level: "mod" },
    ]),
);
afterEach(() => cacheStaffRoles([]));

const client = {} as BotClient;
const members: Record<string, { roles: string[]; permissions?: bigint }> = {
    administrator: { roles: [], permissions: PermissionsBitField.Flags.Administrator },
    admin: { roles: ["admin-role"] },
    mod: { roles: ["mod-role"] },
    plain: { roles: ["other"], permissions: PermissionsBitField.Flags.ManageGuild },
};
const guild = {
    id: "g",
    channels: { cache: new Map() },
    roles: { cache: new Map() },
    members: {
        fetch: async (id: string) => {
            const member = members[id];
            if (!member) throw new Error("Unknown Member");
            return {
                guild: { id: "g" },
                permissions: new PermissionsBitField(member.permissions ?? 0n),
                roles: { cache: new Map(member.roles.map((r) => [r, {}])) },
            };
        },
    },
} as never;

const who = async (view: { allowed?: (userId: string) => unknown }) => {
    const passed: string[] = [];
    for (const id of [...Object.keys(members), "gone"]) if ((await view.allowed?.(id)) === true) passed.push(id);
    return passed;
};

test("each staff menu asks for the level of its command on every use", async () => {
    for (const view of [
        setupFor(client, guild),
        settingsFor(client, guild),
        networkMenuFor(client, guild),
        forStaff(guild, "admin", { allowed: undefined }),
    ])
        expect(await who(view)).toEqual(["administrator", "admin"]);
    for (const view of [guideFor(client, guild), reviewQueueFor(client, guild, "mod")])
        expect(await who(view)).toEqual(["administrator", "admin", "mod"]);
});

test("a refused member is told why", async () => {
    expect(await guideFor(client, guild).allowed?.("plain")).toBe("You no longer have access to this.");
});
