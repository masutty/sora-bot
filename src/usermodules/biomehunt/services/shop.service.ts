import { Logger } from "@/utils/logging";
import { formatSeeds, generatePurchaseCode } from "../constants/shop.constants";
import type { buyItem, getPurchaseByCode, markDelivered, refundPurchase, refundRoleImpact } from "../repository/purchases.repository";
import type { getItem, getShop } from "../repository/shop.repository";
import type { PurchaseRow, ShopItemRow } from "../types";
import { type GuildLogEntry, logWithErrorId } from "./guild-log.service";
import { reportHeldRole } from "./role-approval.service";

const logger = new Logger("biomehunt.services.shop");

const CODE_ATTEMPTS = 5;

export type BuyBlocker = { kind: "short"; short: number } | { kind: "sold_out" } | { kind: "has_role" } | { kind: "limit"; max: number };

/** Why a member cannot buy an item right now, or null. Order: sold out, limit, role held, short. */
export function buyBlocker(input: {
    item: ShopItemRow;
    seeds: number;
    bought: number;
    holdsRole: boolean;
    activeGrantEnd: Date | null;
}): BuyBlocker | null {
    const { item, seeds, bought, holdsRole, activeGrantEnd } = input;
    if (item.stock === 0) return { kind: "sold_out" };
    if (item.max_per_member !== null && bought >= item.max_per_member) return { kind: "limit", max: item.max_per_member };
    // A timed role the shop itself gave stacks time; one held any other way is refused like a permanent role.
    if (holdsRole && (item.kind === "role" || (item.kind === "timed_role" && activeGrantEnd === null))) return { kind: "has_role" };
    if (seeds < item.price) return { kind: "short", short: item.price - seeds };
    return null;
}

export function blockerLabel(b: BuyBlocker): string {
    switch (b.kind) {
        case "short":
            return `${formatSeeds(b.short).replaceAll("`", "")} short`; // labels are plain text, no inline code
        case "sold_out":
            return "Sold out";
        case "has_role":
            return "You have this role";
        case "limit":
            return `Limit reached (${b.max})`;
    }
}

/** What the shop flows need from the database and Discord, injected so tests use neither. */
export interface ShopDeps {
    now(): Date;
    random(): number;
    economyOn(guildId: string): Promise<boolean>;
    getShop: typeof getShop;
    getItem: typeof getItem;
    buyItem: typeof buyItem;
    refundPurchase: typeof refundPurchase;
    markDelivered: typeof markDelivered;
    getPurchaseByCode: typeof getPurchaseByCode;
    refundRoleImpact: typeof refundRoleImpact;
    /** The warning for a role the bot cannot give right now, or null when it can. */
    checkRole(guildId: string, roleId: string): Promise<string | null>;
    /** False for a staff role no Administrator picked for the shop. */
    mayGiveRole(guildId: string, roleId: string): Promise<boolean>;
    addRole(guildId: string, discordUserId: string, roleId: string): Promise<void>;
    removeRole(guildId: string, discordUserId: string, roleId: string): Promise<void>;
    postSale(purchase: PurchaseRow): Promise<void>;
    updateSalePost(purchase: PurchaseRow): Promise<void>;
    log(guildId: string, entry: GuildLogEntry): Promise<void>;
}

export type PurchaseOutcome =
    | { kind: "ok"; purchase: PurchaseRow; seedsLeft: number }
    | { kind: "role_failed"; purchase: PurchaseRow }
    | { kind: "closed" }
    | { kind: "role_unavailable" }
    | Exclude<Awaited<ReturnType<typeof buyItem>>, { kind: "ok" }>;

const isCodeClash = (err: unknown) => (err as { code?: string } | null)?.code === "23505";

/** Runs `fn`, sending a failure to the guild log as a warning instead of throwing. */
async function logFailure(deps: ShopDeps, guildId: string, title: string, body: string, run: () => Promise<void>): Promise<void> {
    try {
        await run();
    } catch (err) {
        await deps.log(guildId, { kind: "warning", title, body, footer: logWithErrorId(logger, err, { guildId }) }).catch(() => {});
    }
}

const refreshPost = (deps: ShopDeps, guildId: string, purchase: PurchaseRow) =>
    logFailure(deps, guildId, "⚠️ Couldn't update a shop sale", `Purchase \`${purchase.code}\`.`, () => deps.updateSalePost(purchase));

/** Buys an item and delivers what can be delivered at once: role kinds get the role, a failed grant is refunded. */
export async function purchaseItem(
    deps: ShopDeps,
    input: { guildId: string; itemId: number; userId: number; buyerDiscordId: string; expectedPrice: number },
): Promise<PurchaseOutcome> {
    const { guildId, itemId, userId, buyerDiscordId, expectedPrice } = input;
    if (!(await deps.economyOn(guildId))) return { kind: "closed" };
    const shop = await deps.getShop(guildId);
    if (!shop?.open) return { kind: "closed" };

    // A role the bot cannot give is refused before any charge.
    const wanted = await deps.getItem(guildId, itemId);
    if (wanted && (wanted.kind === "role" || wanted.kind === "timed_role") && wanted.role_id) {
        if (await deps.checkRole(guildId, wanted.role_id)) return { kind: "role_unavailable" };
        if (!(await deps.mayGiveRole(guildId, wanted.role_id))) {
            await reportHeldRole((entry) => deps.log(guildId, entry), wanted.role_id, "shop").catch(() => {});
            return { kind: "role_unavailable" };
        }
    }

    let result: Awaited<ReturnType<typeof buyItem>> | null = null;
    for (let attempt = 1; !result; attempt++) {
        try {
            result = await deps.buyItem({
                guildId,
                itemId,
                userId,
                buyerDiscordId,
                expectedPrice,
                code: generatePurchaseCode(deps.random),
                now: deps.now(),
            });
        } catch (err) {
            if (!isCodeClash(err) || attempt >= CODE_ATTEMPTS) throw err;
        }
    }
    if (result.kind !== "ok") return result;

    let { purchase } = result;
    let failed = false;
    if ((purchase.kind === "role" || purchase.kind === "timed_role") && purchase.role_id) {
        const roleId = purchase.role_id;
        try {
            // The item's role can change between the check above and the purchase.
            if (roleId !== wanted?.role_id && !(await deps.mayGiveRole(guildId, roleId))) throw new Error("The role of the item changed");
            await deps.addRole(guildId, buyerDiscordId, roleId);
        } catch (err) {
            failed = true;
            const footer = logWithErrorId(logger, err, { guildId, code: purchase.code });
            let refunded = false;
            try {
                const refund = await deps.refundPurchase({
                    guildId,
                    code: purchase.code,
                    by: null,
                    reason: "role_failed",
                    now: deps.now(),
                });
                if (refund.kind === "ok" || refund.kind === "already_refunded") {
                    refunded = true;
                    purchase = refund.purchase;
                }
            } catch (refundErr) {
                // Goes on to the log below, which says the refund did not land.
                logWithErrorId(logger, refundErr, { guildId, code: purchase.code });
            }
            const outcome = refunded ? "The Seeds went back." : `The refund failed - refund \`${purchase.code}\` by hand.`;
            await deps
                .log(guildId, {
                    kind: "warning",
                    title: "⚠️ Couldn't give a shop role",
                    body: `<@&${roleId}> for <@${buyerDiscordId}>, purchase \`${purchase.code}\`. ${outcome}`,
                    footer,
                })
                .catch(() => {});
        }
    }

    await logFailure(deps, guildId, "⚠️ Couldn't post a shop sale", `Purchase \`${purchase.code}\`.`, () => deps.postSale(purchase));
    return failed ? { kind: "role_failed", purchase } : { kind: "ok", purchase, seedsLeft: result.seedsLeft };
}

/** Refunds a purchase, takes the role back when the repository says so and refreshes the sale post. */
export async function refundFlow(deps: ShopDeps, guildId: string, code: string, by: string) {
    const res = await deps.refundPurchase({ guildId, code, by, reason: null, now: deps.now() });
    if (res.kind !== "ok") return res;
    const { purchase } = res;
    if (res.removeRole && purchase.role_id) {
        const roleId = purchase.role_id;
        await logFailure(
            deps,
            guildId,
            "⚠️ Couldn't remove a shop role",
            `<@&${roleId}> from <@${purchase.buyer_discord_id}>, purchase \`${purchase.code}\`. The refund went through.`,
            () => deps.removeRole(guildId, purchase.buyer_discord_id, roleId),
        );
    }
    await refreshPost(deps, guildId, purchase);
    return res;
}

/** Marks a pending purchase delivered and refreshes the sale post. */
export async function deliverFlow(deps: ShopDeps, guildId: string, code: string, by: string) {
    const res = await deps.markDelivered({ guildId, code, by, now: deps.now() });
    if (res.kind === "ok") {
        await refreshPost(deps, guildId, res.purchase);
    }
    return res;
}
