import type { GuildMember } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { defineWorker } from "@/define";
import { createFairRunner } from "@/utils/fair-runner";
import { Logger } from "@/utils/logging";
import type { DueBatch } from "../repository/fair-due.repository";
import { mayGiveRole, reportHeldRoleIn } from "../services/role-approval.service";
import { settings } from "../settings";

const logger = new Logger("biomehunt.workers.shop-roles");

/** Unknown Guild, Unknown Member, Unknown Role, Unknown User - the role can't be on the member any more. */
const GONE_CODES = new Set([10004, 10007, 10011, 10013]);

type DueGrant = { guildId: string; discordUserId: string; roleId: string };

/** What a tick needs from the database and Discord, injected so tests use neither. */
export interface ShopRolesDeps {
    now(): Date;
    getDueGrants(batch: DueBatch): Promise<DueGrant[]>;
    getActiveGrantEnd(guildId: string, discordUserId: string, roleId: string, now: Date): Promise<Date | null>;
    /** Deletes the grant only if it is still over; false when a renewal beat it or a refund already deleted it. */
    deleteGrant(guildId: string, discordUserId: string, roleId: string, now: Date): Promise<boolean>;
    /** "gone" means the member or the role no longer exists, so there is nothing to remove. */
    removeRole(guildId: string, discordUserId: string, roleId: string): Promise<"ok" | "gone" | "failed">;
    addRole(guildId: string, discordUserId: string, roleId: string): Promise<void>;
}

const asError = (err: unknown) => (err instanceof Error ? err : new Error(String(err)));

/** Builds the tick: takes back the roles whose time ran out, never one that was renewed meanwhile. */
export function createShopRolesTick(deps: ShopRolesDeps): () => Promise<void> {
    const { perGuild, total } = settings.queues.shopRoles;
    const runner = createFairRunner({ ...settings.queues.shopRoles, now: () => deps.now().getTime() });
    return async () => {
        const now = deps.now();
        await runner.run(
            await deps.getDueGrants({ now, perGuild, total, skip: runner.skip() }),
            (g) => ({ guildId: g.guildId, key: `${g.guildId}:${g.discordUserId}:${g.roleId}` }),
            async ({ guildId, discordUserId, roleId }) => {
                // A renewal since getDueGrants makes the grant active again: leave the role alone.
                if (await deps.getActiveGrantEnd(guildId, discordUserId, roleId, now)) return;

                // Failed: keep the row, try again later.
                if ((await deps.removeRole(guildId, discordUserId, roleId)) === "failed") return "later";

                if (!(await deps.deleteGrant(guildId, discordUserId, roleId, now))) {
                    // The row did not go: a renewal bought meanwhile (give the role back) or a refund deleted it (nothing to give back).
                    if (await deps.getActiveGrantEnd(guildId, discordUserId, roleId, now))
                        await deps.addRole(guildId, discordUserId, roleId);
                }
            },
        );
    };
}

/** What the rejoin re-grant needs, injected for tests. */
export interface RegrantDeps {
    now(): Date;
    getMemberActiveGrants(guildId: string, discordUserId: string, now: Date): Promise<Array<{ roleId: string; endsAt: Date }>>;
    addRole(guildId: string, discordUserId: string, roleId: string): Promise<void>;
}

function discordDeps(client: BotClient) {
    return {
        async removeRole(guildId: string, discordUserId: string, roleId: string): Promise<"ok" | "gone" | "failed"> {
            const guild = client.guilds.cache.get(guildId);
            if (!guild) return "gone";
            try {
                const member = await guild.members.fetch(discordUserId);
                if (!member.roles.cache.has(roleId)) return "ok";
                await member.roles.remove(roleId, "Shop: timed role ran out");
                return "ok";
            } catch (err) {
                const code = (err as { code?: unknown } | null)?.code;
                if (typeof code === "number" && GONE_CODES.has(code)) return "gone";
                logger.error(asError(err), { guild: guildId, user: discordUserId, role: roleId });
                return "failed";
            }
        },
        async addRole(guildId: string, discordUserId: string, roleId: string): Promise<void> {
            if (!(await mayGiveRole(guildId, roleId, "shop"))) {
                await reportHeldRoleIn(client, guildId, roleId, "shop");
                return;
            }
            const member = await client.guilds.cache.get(guildId)?.members.fetch(discordUserId);
            await member?.roles.add(roleId, "Shop: timed role renewed");
        },
    };
}

/** Repository deps load lazily so importing this file doesn't pull the real database in. */
async function defaultDeps(client: BotClient): Promise<ShopRolesDeps> {
    const repo = await import("../repository/purchases.repository");
    return {
        now: () => new Date(),
        getDueGrants: repo.getDueGrants,
        getActiveGrantEnd: repo.getActiveGrantEnd,
        deleteGrant: repo.deleteGrant,
        ...discordDeps(client),
    };
}

/** Gives a returning member every running timed role back for the time left. Errors are logged, never thrown. */
export async function regrantOnJoin(member: GuildMember, deps: Partial<RegrantDeps> = {}): Promise<void> {
    try {
        const d: RegrantDeps = {
            now: () => new Date(),
            getMemberActiveGrants: deps.getMemberActiveGrants ?? (await import("../repository/purchases.repository")).getMemberActiveGrants,
            addRole: async (guildId, _discordUserId, roleId) => {
                if (!(await mayGiveRole(guildId, roleId, "shop"))) {
                    await reportHeldRoleIn(member.client as BotClient, guildId, roleId, "shop");
                    return;
                }
                await member.roles.add(roleId, "Shop: timed role kept after rejoin");
            },
            ...deps,
        };
        const grants = await d.getMemberActiveGrants(member.guild.id, member.id, d.now());
        for (const { roleId } of grants) {
            try {
                await d.addRole(member.guild.id, member.id, roleId);
            } catch (err) {
                logger.error(asError(err), { guild: member.guild.id, user: member.id, role: roleId });
            }
        }
    } catch (err) {
        logger.error(asError(err), { guild: member.guild.id, user: member.id });
    }
}

let tick: (() => Promise<void>) | null = null;

export const shopRolesWorker = defineWorker({
    name: "shop-roles",
    intervalMs: settings.workers.shopRolesTickMs,
    run: async (client) => {
        tick ??= createShopRolesTick(await defaultDeps(client));
        await tick();
    },
});
