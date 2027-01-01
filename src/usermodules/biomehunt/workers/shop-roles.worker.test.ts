import { describe, expect, spyOn, test } from "bun:test";
import type { GuildMember } from "discord.js";
import { registerStaffRoles } from "@/core/roles/staff-roles";
import * as approvals from "../repository/role-approvals.repository";
import * as guildLog from "../services/guild-log.service";
import { settings } from "../settings";
import { createShopRolesTick, regrantOnJoin, type ShopRolesDeps } from "./shop-roles.worker";

const NOW = new Date("2026-10-23T12:00:00Z");
const due = (n: number) => ({ guildId: "g1", discordUserId: `d${n}`, roleId: `r${n}` });

function makeDeps(over: Partial<ShopRolesDeps> = {}) {
    const deleted: Array<[string, string]> = [];
    let clock = NOW;
    const added: string[] = [];
    const deps: ShopRolesDeps = {
        now: () => clock,
        getDueGrants: async () => [due(1)],
        getActiveGrantEnd: async () => null,
        removeRole: async () => "ok",
        deleteGrant: async (_guildId, discordUserId, roleId) => {
            deleted.push([discordUserId, roleId]);
            return true;
        },
        addRole: async (_g, _u, roleId) => {
            added.push(roleId);
        },
        ...over,
    };
    return {
        deps,
        deleted,
        added,
        setNow: (d: Date) => {
            clock = d;
        },
    };
}

describe("createShopRolesTick", () => {
    test("deletes the grant when the role is removed", async () => {
        const { deps, deleted } = makeDeps();
        await createShopRolesTick(deps)();
        expect(deleted).toEqual([["d1", "r1"]]);
    });

    test("deletes the grant when the member or role is gone", async () => {
        const { deps, deleted } = makeDeps({ removeRole: async () => "gone" });
        await createShopRolesTick(deps)();
        expect(deleted).toEqual([["d1", "r1"]]);
    });

    test("keeps the grant when the removal fails", async () => {
        const { deps, deleted } = makeDeps({ removeRole: async () => "failed" });
        await createShopRolesTick(deps)();
        expect(deleted).toEqual([]);
    });

    test("asks for a share per server, without the grants that just failed", async () => {
        const reads: unknown[] = [];
        const { deps } = makeDeps({
            getDueGrants: async (batch) => {
                reads.push(batch);
                return [due(1)];
            },
            removeRole: async () => "failed",
        });
        const tick = createShopRolesTick(deps);
        await tick();
        await tick();
        const { perGuild, total } = settings.queues.shopRoles;
        expect(reads).toEqual([
            { now: NOW, perGuild, total, skip: { keys: [], guilds: [] } },
            { now: NOW, perGuild, total, skip: { keys: ["g1:d1:r1"], guilds: [] } },
        ]);
    });

    test("a grant whose removal failed is skipped for 10 minutes while others go ahead", async () => {
        const tried: string[] = [];
        const { deps, setNow } = makeDeps({
            getDueGrants: async () => [due(1), due(2)],
            removeRole: async (_g, _u, roleId) => {
                tried.push(roleId);
                return roleId === "r1" ? "failed" : "ok";
            },
        });
        const tick = createShopRolesTick(deps);
        await tick();
        expect(tried).toEqual(["r1", "r2"]);
        tried.length = 0;
        setNow(new Date(NOW.getTime() + 5 * 60_000));
        await tick();
        expect(tried).toEqual(["r2"]);
        tried.length = 0;
        setNow(new Date(NOW.getTime() + 11 * 60_000));
        await tick();
        expect(tried).toEqual(["r1", "r2"]);
    });

    test("failing grants at the head do not starve the rest of the queue", async () => {
        const removed: string[] = [];
        const { deps, setNow } = makeDeps({
            getDueGrants: async () => Array.from({ length: 60 }, (_, i) => due(i + 1)),
            removeRole: async (_g, _u, roleId) => {
                removed.push(roleId);
                return Number(roleId.slice(1)) <= 50 ? "failed" : "ok";
            },
        });
        const tick = createShopRolesTick(deps);
        await tick();
        removed.length = 0;
        setNow(new Date(NOW.getTime() + 60_000));
        await tick();
        expect(removed).toEqual(Array.from({ length: 10 }, (_, i) => `r${i + 51}`));
    });

    test("skips a grant renewed since it was read", async () => {
        const removed: string[] = [];
        const { deps, deleted } = makeDeps({
            getActiveGrantEnd: async () => new Date("2026-10-24T00:00:00Z"),
            removeRole: async (_g, _u, roleId) => {
                removed.push(roleId);
                return "ok";
            },
        });
        await createShopRolesTick(deps)();
        expect(removed).toEqual([]);
        expect(deleted).toEqual([]);
    });

    test("gives the role back when a renewal lands during the removal", async () => {
        let reads = 0;
        const { deps, added } = makeDeps({
            deleteGrant: async () => false,
            getActiveGrantEnd: async () => (++reads > 1 ? new Date("2026-10-24T00:00:00Z") : null),
        });
        await createShopRolesTick(deps)();
        expect(added).toEqual(["r1"]);
    });

    test("does not give the role back when a refund deleted the grant meanwhile", async () => {
        const { deps, added } = makeDeps({ deleteGrant: async () => false });
        await createShopRolesTick(deps)();
        expect(added).toEqual([]);
    });

    test("a failing add-back does not stop the tick", async () => {
        const { deps } = makeDeps({
            getDueGrants: async () => [due(1), due(2)],
            deleteGrant: async () => false,
            getActiveGrantEnd: async () => new Date("2026-10-24T00:00:00Z"),
            addRole: async () => {
                throw new Error("boom");
            },
        });
        await createShopRolesTick(deps)();
    });

    test("a throwing removal on one grant does not stop the others, and waits like any failure", async () => {
        const { deps, deleted } = makeDeps({
            getDueGrants: async () => [due(1), due(2)],
            removeRole: async (_g, _u, roleId) => {
                if (roleId === "r1") throw new Error("boom");
                return "ok";
            },
        });
        const tick = createShopRolesTick(deps);
        await tick();
        expect(deleted).toEqual([["d2", "r2"]]);
    });
});

describe("regrantOnJoin", () => {
    const member = { guild: { id: "g1" }, id: "d1" } as unknown as GuildMember;
    const grants = [
        { roleId: "r1", endsAt: new Date("2026-10-24T00:00:00Z") },
        { roleId: "r2", endsAt: new Date("2026-10-25T00:00:00Z") },
    ];

    test("adds the role of every active grant", async () => {
        const added: string[] = [];
        await regrantOnJoin(member, {
            now: () => NOW,
            getMemberActiveGrants: async () => grants,
            addRole: async (_g, _u, roleId) => {
                added.push(roleId);
            },
        });
        expect(added).toEqual(["r1", "r2"]);
    });

    test("swallows a failing add and still tries the next role", async () => {
        const added: string[] = [];
        await regrantOnJoin(member, {
            now: () => NOW,
            getMemberActiveGrants: async () => grants,
            addRole: async (_g, _u, roleId) => {
                if (roleId === "r1") throw new Error("boom");
                added.push(roleId);
            },
        });
        expect(added).toEqual(["r2"]);
    });

    test("a staff role no Administrator picked isn't given back", async () => {
        registerStaffRoles("test-tickets", () => ["r1"]);
        const approved = spyOn(approvals, "isRoleApproved").mockImplementation(async () => false);
        const log = spyOn(guildLog, "guildLog").mockImplementation(async () => {});
        const added: string[] = [];
        const back = { ...member, client: {}, roles: { add: async (roleId: string) => void added.push(roleId) } } as unknown as GuildMember;
        try {
            await regrantOnJoin(back, { now: () => NOW, getMemberActiveGrants: async () => grants });
        } finally {
            registerStaffRoles("test-tickets", undefined);
            approved.mockRestore();
            log.mockRestore();
        }
        expect(added).toEqual(["r2"]);
    });
});
