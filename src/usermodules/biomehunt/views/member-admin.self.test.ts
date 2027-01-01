import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import * as badgeRoles from "../repository/badges.repository";
import * as shop from "../repository/shop.repository";
import * as badges from "../services/badge.service";
import * as economy from "../services/economy.service";
import * as log from "../services/guild-log.service";
import { defaultMemberAdminDeps } from "./member-admin.view";

/* Spies, not mock.module: bun shares one module registry across test files. */
let spies: Array<{ mockRestore(): void }> = [];
/** The place of the admin's highest role. The roles the shop and the badge give are at 5. */
let adminPosition = 1;
let grant: ReturnType<typeof spyOn>;
let award: ReturnType<typeof spyOn>;

beforeEach(() => {
    adminPosition = 1;
    grant = spyOn(economy, "grantEconomy").mockResolvedValue("ok");
    award = spyOn(badges, "awardBadge").mockResolvedValue("ok");
    spies = [
        grant,
        award,
        spyOn(log, "guildLog").mockResolvedValue(undefined),
        spyOn(shop, "listLiveItems").mockResolvedValue([{ role_id: null }, { role_id: "r1" }] as never),
        spyOn(badgeRoles, "getGuildBadgeRole").mockResolvedValue("r2"),
    ];
});
afterEach(() => {
    for (const spy of spies) spy.mockRestore();
});

const guild = {
    id: "g1",
    members: {
        fetch: async () => ({
            permissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
            roles: { highest: { position: adminPosition } },
        }),
    },
    roles: { cache: new Map(["r1", "r2"].map((id) => [id, { id, position: 5, permissions: new PermissionsBitField() }])) },
};
const deps = (memberId: string) => defaultMemberAdminDeps({} as never, guild as never, { id: memberId } as never, "admin");

test("an admin can't give themselves Seeds or a badge that lead to a role they may not hand out", async () => {
    await expect(deps("admin").grant(50, 0)).rejects.toThrow("You can't add Seeds to yourself, because it leads to <@&r1>.");
    await expect(deps("admin").giveBadge("infinity" as never)).rejects.toThrow("because it leads to <@&r2>.");
    expect(grant).not.toHaveBeenCalled();
    expect(award).not.toHaveBeenCalled();
});

test("taking Seeds away, other members, and an admin above the role are not stopped", async () => {
    await deps("admin").grant(-50, 0);
    await deps("someone").grant(50, 0);
    await deps("someone").giveBadge("infinity" as never);
    adminPosition = 9;
    await deps("admin").grant(50, 0);
    await deps("admin").giveBadge("infinity" as never);
    expect(grant).toHaveBeenCalledTimes(3);
    expect(award).toHaveBeenCalledTimes(2);
});
