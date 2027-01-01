import type { PoolClient } from "pg";
import { transaction } from "@/database/connection";
import { biomeHasBadge, INFINITY_BADGE } from "../constants/badges.constants";
import { getBiomeMeta, getBiomesByCategory } from "../constants/biomes.constants";
import { getLevelForXp, REWARD_BY_CATEGORY } from "../constants/levels.constants";
import { getGuildBadgeRole, grantUserBadge, revokeUserBadge } from "../repository/badges.repository";
import { isFlagEnabled } from "../repository/flags.repository";
import {
    adjustUserBalance,
    countRewardsWithBadge,
    getUnrewardedEventsForUser,
    insertReward,
    lockRewards,
    takeRewards,
} from "../repository/rewards.repository";
import { enqueueRoleJob } from "../repository/role-jobs.repository";
import { getFoundBiomes, getUserById } from "../repository/users.repository";
import type { Badge, UserRow } from "../types";

/**
 * Grants the effects of a single confirmed biome find: the badge (if it's a badge biome and the
 * user doesn't already have it - unconditional, independent of EXPERIMENT_BIOME_ECONOMY) and, only
 * if EXPERIMENT_BIOME_ECONOMY is on for this guild, Seeds/XP per REWARD_BY_CATEGORY. Writes one
 * bh_biome_rewards row iff there's anything to record, so a later revert (see revertBiomeRewards)
 * knows exactly what this specific event granted.
 */
export async function grantBiomeReward(
    guildId: string,
    userId: number,
    eventId: number,
    biome: string,
): Promise<{ seeds: number; xp: number; badge: Badge | null; leveledUp: boolean }> {
    const reward = await grantFindReward(guildId, userId, eventId, biome);
    if (getBiomeMeta(biome)?.category === "rare") await grantInfinityBadgeIfComplete(guildId, userId);
    return reward;
}

async function grantFindReward(
    guildId: string,
    userId: number,
    eventId: number,
    biome: string,
): Promise<{ seeds: number; xp: number; badge: Badge | null; leveledUp: boolean }> {
    const category = getBiomeMeta(biome)?.category;
    const economyOn = await isFlagEnabled(guildId, "EXPERIMENT_BIOME_ECONOMY");

    let seeds = 0;
    let xp = 0;
    if (economyOn && category && category !== "admin") {
        seeds = REWARD_BY_CATEGORY[category].seeds;
        xp = REWARD_BY_CATEGORY[category].xp;
    }

    let badge: Badge | null = null;
    if (biomeHasBadge(biome)) {
        const granted = await grantUserBadge(userId, biome);
        if (granted) badge = biome;
    }

    if (seeds === 0 && xp === 0 && !badge) {
        return { seeds: 0, xp: 0, badge: null, leveledUp: false };
    }

    const userBefore = await getUserById(userId);
    const levelBefore = userBefore ? getLevelForXp(userBefore.xp).level : 1;

    await transaction(async (client) => {
        await lockRewards(client, userId);
        await insertReward(client, { eventId, userId, biome, seeds, xp, badge });
        if (seeds !== 0 || xp !== 0) await adjustUserBalance(client, userId, seeds, xp);
    });

    if (badge) {
        const roleId = await getGuildBadgeRole(guildId, badge);
        if (roleId) await enqueueRoleJob(guildId, userId, roleId, { add: "badge" });
    }

    const userAfter = await getUserById(userId);
    const levelAfter = userAfter ? getLevelForXp(userAfter.xp).level : levelBefore;

    return { seeds, xp, badge, leveledUp: levelAfter > levelBefore };
}

export interface InfinityBadgeDeps {
    getFoundBiomes(userId: number, biomes: string[]): Promise<Set<string>>;
    grantUserBadge(userId: number, badge: Badge): Promise<boolean>;
    getGuildBadgeRole(guildId: string, badge: Badge): Promise<string | null>;
    enqueueRoleJob(guildId: string, userId: number, roleId: string, action: { add: "badge" }): Promise<unknown>;
}

const infinityBadgeDeps: InfinityBadgeDeps = { getFoundBiomes, grantUserBadge, getGuildBadgeRole, enqueueRoleJob };

/**
 * Gives the Infinity Gauntlet (and the guild's role for it) once the user has a counted find of
 * every enabled rare biome. Checked on every confirmed rare find. Nothing ever takes it back on
 * its own - a rare biome added later, or a find later ruled fake, leaves it in place. `true` if granted now.
 */
export async function grantInfinityBadgeIfComplete(guildId: string, userId: number, deps = infinityBadgeDeps): Promise<boolean> {
    const rares = getBiomesByCategory("rare");
    if (rares.length === 0) return false;
    const found = await deps.getFoundBiomes(userId, rares);
    if (rares.some((r) => !found.has(r))) return false;
    if (!(await deps.grantUserBadge(userId, INFINITY_BADGE))) return false;
    const roleId = await deps.getGuildBadgeRole(guildId, INFINITY_BADGE);
    if (roleId) await deps.enqueueRoleJob(guildId, userId, roleId, { add: "badge" });
    return true;
}

/**
 * Reverses whatever grantBiomeReward granted for a set of events (an admin correcting fake
 * reports, or a fake/denied vote). It reads the ledger, applies the Seeds/XP reversal and deletes
 * those ledger rows - so the event can be rewarded again if it is later confirmed. It returns the
 * set of badges that MIGHT now need revoking (`badgeCandidates`) rather than revoking them itself:
 * that check counts surviving ledger rows - see `revokeOrphanedBadges` below.
 * Pass `client` to revert inside the caller's transaction, which must have called `lockRewards`.
 */
export async function revertBiomeRewards(
    userId: number,
    eventIds: number[],
    client?: PoolClient,
): Promise<{ seedsReverted: number; xpReverted: number; badgeCandidates: Badge[] }> {
    if (eventIds.length === 0) return { seedsReverted: 0, xpReverted: 0, badgeCandidates: [] };

    if (!client) {
        return transaction(async (db) => {
            await lockRewards(db, userId);
            return revertBiomeRewards(userId, eventIds, db);
        });
    }

    const rewards = await takeRewards(client, eventIds);
    if (rewards.length === 0) return { seedsReverted: 0, xpReverted: 0, badgeCandidates: [] };

    const seedsReverted = rewards.reduce((sum, r) => sum + r.seeds_awarded, 0);
    const xpReverted = rewards.reduce((sum, r) => sum + r.xp_awarded, 0);
    const badgeCandidates = [...new Set(rewards.map((r) => r.badge_awarded).filter((b): b is Badge => b !== null))];

    if (seedsReverted !== 0 || xpReverted !== 0) {
        await adjustUserBalance(client, userId, -seedsReverted, -xpReverted);
    }

    return { seedsReverted, xpReverted, badgeCandidates };
}

/**
 * Second half of a revert: call this AFTER `revertBiomeRewards` (so the reverted events' ledger
 * rows are already gone), passing `revertBiomeRewards`'s
 * `badgeCandidates`. Revokes each one that no longer has ANY surviving ledger grant.
 */
export async function revokeOrphanedBadges(guildId: string, userId: number, candidateBadges: Badge[]): Promise<Badge[]> {
    const revoked: Badge[] = [];
    for (const badge of candidateBadges) {
        const remaining = await countRewardsWithBadge(userId, badge);
        if (remaining > 0) continue;
        const wasRevoked = await revokeUserBadge(userId, badge);
        if (!wasRevoked) continue;
        revoked.push(badge);
        const roleId = await getGuildBadgeRole(guildId, badge);
        if (roleId) await enqueueRoleJob(guildId, userId, roleId, "remove");
    }
    return revoked;
}

export interface RewardBackfillFilters {
    /** `null` = no restriction on that axis. */
    afterDate: Date | null;
    biomes: string[] | null;
}

export interface RewardBackfillPlan {
    events: Array<{ id: number; biome: string; seeds: number; xp: number }>;
    totalSeeds: number;
    totalXp: number;
    /** Confirmed events matching the filters whose biome isn't in the biome registry (no category -> no
     * reward value to compute) - reported so `owner recalculate-user` can surface them instead
     * of silently doing nothing for them. */
    skippedUnknownCount: number;
}

/**
 * Computes (without writing anything) what an ADDITIVE Seeds/XP backfill would grant: every
 * confirmed (`started`, non-null biome) event this user has that doesn't already have a
 * `bh_biome_rewards` row, optionally narrowed by date/biome. Deliberately does NOT check
 * `EXPERIMENT_BIOME_ECONOMY` - this is an explicit bot-owner correction tool, not the live
 * detection path, and needs to work even for a guild that has the economy turned off (e.g. to
 * pre-credit history before turning it on). Badges are out of scope here entirely.
 */
export async function planUserRewardBackfill(userId: number, filters: RewardBackfillFilters): Promise<RewardBackfillPlan> {
    const candidates = await getUnrewardedEventsForUser(userId, filters.afterDate, filters.biomes);

    const events: RewardBackfillPlan["events"] = [];
    let totalSeeds = 0;
    let totalXp = 0;
    let skippedUnknownCount = 0;

    for (const c of candidates) {
        const category = getBiomeMeta(c.biome)?.category;
        if (!category) {
            skippedUnknownCount++;
            continue;
        }
        if (category === "admin") continue;
        const { seeds, xp } = REWARD_BY_CATEGORY[category];
        events.push({ id: c.id, biome: c.biome, seeds, xp });
        totalSeeds += seeds;
        totalXp += xp;
    }

    return { events, totalSeeds, totalXp, skippedUnknownCount };
}

/** Writes exactly the plan a prior `planUserRewardBackfill` call computed - one ledger row per event plus a single aggregate balance update, all in one transaction. */
export async function applyUserRewardBackfill(userId: number, plan: RewardBackfillPlan): Promise<UserRow> {
    return transaction(async (client) => {
        await lockRewards(client, userId);
        for (const e of plan.events) {
            await insertReward(client, { eventId: e.id, userId, biome: e.biome, seeds: e.seeds, xp: e.xp, badge: null });
        }
        return adjustUserBalance(client, userId, plan.totalSeeds, plan.totalXp);
    });
}
