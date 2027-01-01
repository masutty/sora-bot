import { query, transaction } from "@/database/connection";
import type { PurchaseRow, ShopItemRow } from "../types";
import { type DueBatch, fairDueSql } from "./fair-due.repository";
import { adjustUserBalance } from "./rewards.repository";

const PURCHASE_COLUMNS =
    "id, code, guild_id, item_id, user_id, buyer_discord_id, item_name, item_emoji, price, kind, role_id, duration_s, role_ends_at, role_window_start, status, refund_reason, decided_by, decided_at, post_channel_id, post_message_id, created_at";

type Run = (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;

export type BuyResult =
    | { kind: "ok"; purchase: PurchaseRow; seedsLeft: number }
    | { kind: "gone" }
    | { kind: "price_changed"; price: number }
    | { kind: "sold_out" }
    | { kind: "limit"; max: number }
    | { kind: "short"; short: number };

export type RefundResult =
    | { kind: "ok"; purchase: PurchaseRow; removeRole: boolean; stockRestored: boolean }
    | { kind: "not_found" }
    | { kind: "already_refunded"; purchase: PurchaseRow };

export interface BuyInput {
    guildId: string;
    itemId: number;
    userId: number;
    buyerDiscordId: string;
    expectedPrice: number;
    code: string;
    now: Date;
}

/**
 * Buys one item in a single transaction. The member row lock comes first (it serialises one member's money moves), then the item row
 * (it serialises stock); the conditional Seeds update can never go negative, and stock, grant and purchase move together. A `code` clash throws the pg error (23505) for the caller to retry with a new code.
 */
export async function buyItem(input: BuyInput): Promise<BuyResult> {
    const { guildId, itemId, userId, buyerDiscordId, expectedPrice, code, now } = input;
    return transaction(async (client) => {
        // Lock order everywhere: member, item, purchase rows, grant. The member lock serialises one member's money moves.
        await client.query("SELECT id FROM bh_users WHERE id = $1 FOR UPDATE", [userId]);
        const found = await client.query<ShopItemRow>(
            "SELECT * FROM bh_shop_items WHERE id = $1 AND guild_id = $2 AND removed_at IS NULL FOR UPDATE",
            [itemId, guildId],
        );
        const item = found.rows[0];
        if (!item) return { kind: "gone" };
        // A role item with no role picked is not for sale.
        if ((item.kind === "role" || item.kind === "timed_role") && !item.role_id) return { kind: "gone" };
        if (item.price !== expectedPrice) return { kind: "price_changed", price: item.price };
        if (item.stock === 0) return { kind: "sold_out" };
        if (item.max_per_member !== null) {
            const owned = await client.query<{ count: string }>(
                "SELECT COUNT(*) AS count FROM bh_shop_purchases WHERE item_id = $1 AND user_id = $2 AND status <> 'refunded'",
                [itemId, userId],
            );
            if (Number(owned.rows[0].count) >= item.max_per_member) return { kind: "limit", max: item.max_per_member };
        }

        const spent = await client.query<{ seeds: number }>(
            "UPDATE bh_users SET seeds = seeds - $2 WHERE id = $1 AND seeds >= $2 RETURNING seeds",
            [userId, item.price],
        );
        if (spent.rows.length === 0) {
            const bal = await client.query<{ seeds: number }>("SELECT seeds FROM bh_users WHERE id = $1", [userId]);
            return { kind: "short", short: Math.max(1, item.price - (bal.rows[0]?.seeds ?? 0)) };
        }

        if (item.stock !== null)
            await client.query("UPDATE bh_shop_items SET stock = stock - 1, updated_at = NOW() WHERE id = $1", [itemId]);

        let roleEndsAt: Date | null = null;
        let windowStart: Date | null = null;
        if (item.kind === "timed_role") {
            const grant = await client.query<{ ends_at: Date }>(
                `INSERT INTO bh_shop_role_grants (guild_id, discord_user_id, role_id, ends_at)
                 VALUES ($1, $2, $3, $4::timestamptz + $5::int * INTERVAL '1 second')
                 ON CONFLICT (guild_id, discord_user_id, role_id) DO UPDATE
                 SET ends_at = GREATEST($4::timestamptz, bh_shop_role_grants.ends_at) + $5::int * INTERVAL '1 second'
                 RETURNING ends_at`,
                [guildId, buyerDiscordId, item.role_id, now, item.duration_s],
            );
            roleEndsAt = grant.rows[0].ends_at;
            // This purchase's own window is the last `duration_s` of the grant: it starts at the later of now and the old end.
            windowStart = new Date(new Date(roleEndsAt).getTime() - (item.duration_s ?? 0) * 1000);
            await client.query(
                "UPDATE bh_shop_purchases SET role_ends_at = $4 WHERE guild_id = $1 AND buyer_discord_id = $2 AND role_id = $3 AND kind = 'timed_role' AND status <> 'refunded'",
                [guildId, buyerDiscordId, item.role_id, roleEndsAt],
            );
        }

        const purchase = await client.query<PurchaseRow>(
            `INSERT INTO bh_shop_purchases (code, guild_id, item_id, user_id, buyer_discord_id, item_name, item_emoji, price, kind, role_id, duration_s, role_ends_at, role_window_start, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
             RETURNING ${PURCHASE_COLUMNS}`,
            [
                code,
                guildId,
                itemId,
                userId,
                buyerDiscordId,
                item.name,
                item.emoji,
                item.price,
                item.kind,
                item.role_id,
                item.duration_s,
                roleEndsAt,
                windowStart,
                item.kind === "manual" ? "pending" : "delivered",
            ],
        );
        return { kind: "ok", purchase: purchase.rows[0], seedsLeft: spent.rows[0].seeds };
    });
}

interface RoleRemoval {
    removeRole: boolean;
    /** Timed only: the grant's new end, or null when the grant stays as is or goes away. */
    newEnd: Date | null;
    deleteGrant: boolean;
    /** Timed only: the part of this purchase's window that is still unused - what the refund takes off the role. */
    lostSeconds: number;
}

const NO_CHANGE: RoleRemoval = { removeRole: false, newEnd: null, deleteGrant: false, lostSeconds: 0 };

/** What refunding `p` does to the role. Read-only; shared by the refund and its confirm screen. */
async function planRoleRemoval(run: Run, p: PurchaseRow, now: Date, lock: boolean): Promise<RoleRemoval> {
    if (p.kind === "timed_role" && p.role_id && p.duration_s !== null) {
        const grant = await run(
            `SELECT ends_at FROM bh_shop_role_grants WHERE guild_id = $1 AND discord_user_id = $2 AND role_id = $3${lock ? " FOR UPDATE" : ""}`,
            [p.guild_id, p.buyer_discord_id, p.role_id],
        );
        // No grant row: the worker already took the role back, nothing is left to remove.
        if (grant.rows.length === 0) return NO_CHANGE;
        // Only the unused part of this purchase's own window comes off; a window that already ran out takes nothing.
        const start = new Date(p.role_window_start ?? p.created_at).getTime();
        const windowEnd = start + p.duration_s * 1000;
        const unusedMs = Math.max(0, windowEnd - Math.max(now.getTime(), start));
        const lostSeconds = Math.round(unusedMs / 1000);
        const newEnd = new Date(new Date(grant.rows[0].ends_at as Date).getTime() - unusedMs);
        if (newEnd.getTime() <= now.getTime()) return { removeRole: true, newEnd: null, deleteGrant: true, lostSeconds };
        return { removeRole: false, newEnd: unusedMs > 0 ? newEnd : null, deleteGrant: false, lostSeconds };
    }
    if (p.kind === "role" && p.role_id) {
        // Another permanent purchase keeps the role, and so does a running timed grant; an expired timed purchase does not.
        const res = await run(
            `SELECT (EXISTS (SELECT 1 FROM bh_shop_purchases WHERE guild_id = $1 AND buyer_discord_id = $2 AND role_id = $3 AND id <> $4 AND kind = 'role' AND status <> 'refunded')
                  OR EXISTS (SELECT 1 FROM bh_shop_role_grants WHERE guild_id = $1 AND discord_user_id = $2 AND role_id = $3 AND ends_at > $5)) AS held`,
            [p.guild_id, p.buyer_discord_id, p.role_id, p.id, now],
        );
        return { ...NO_CHANGE, removeRole: !res.rows[0]?.held };
    }
    return NO_CHANGE;
}

/** What a refund would do to the role, without writing - for the refund confirm. */
export async function refundRoleImpact(p: PurchaseRow, now: Date): Promise<{ removeRole: boolean; lostSeconds: number }> {
    const plan = await planRoleRemoval(query as Run, p, now, false);
    return { removeRole: plan.removeRole, lostSeconds: plan.lostSeconds };
}

export interface RefundInput {
    guildId: string;
    code: string;
    by: string | null;
    reason: "role_failed" | null;
    now: Date;
}

/** Gives the Seeds back, restores stock of a live item, rolls the role grant back and marks the purchase refunded - once. A wiped profile gets no Seeds. */
export async function refundPurchase(input: RefundInput): Promise<RefundResult> {
    const { guildId, code, by, reason, now } = input;
    return transaction(async (client) => {
        const run: Run = (sql, params) => client.query(sql, params);
        // Lock order matches buyItem (member, item, purchase rows, grant): peek at the ids (they never change), lock member and item, then the purchase row.
        const peek = await client.query<{ item_id: number; user_id: number | null }>(
            "SELECT item_id, user_id FROM bh_shop_purchases WHERE guild_id = $1 AND code = $2",
            [guildId, code],
        );
        if (!peek.rows[0]) return { kind: "not_found" };
        if (peek.rows[0].user_id !== null) await client.query("SELECT id FROM bh_users WHERE id = $1 FOR UPDATE", [peek.rows[0].user_id]);
        await client.query("SELECT id FROM bh_shop_items WHERE id = $1 FOR UPDATE", [peek.rows[0].item_id]);
        const found = await client.query<PurchaseRow>(
            `SELECT ${PURCHASE_COLUMNS} FROM bh_shop_purchases WHERE guild_id = $1 AND code = $2 FOR UPDATE`,
            [guildId, code],
        );
        const purchase = found.rows[0];
        if (!purchase) return { kind: "not_found" };
        if (purchase.status === "refunded") return { kind: "already_refunded", purchase };

        if (purchase.user_id !== null) await adjustUserBalance(client, purchase.user_id, purchase.price, 0);
        const restored = await client.query(
            "UPDATE bh_shop_items SET stock = stock + 1, updated_at = NOW() WHERE id = $1 AND removed_at IS NULL AND stock IS NOT NULL RETURNING id",
            [purchase.item_id],
        );

        const plan = await planRoleRemoval(run, purchase, now, true);
        if (plan.deleteGrant) {
            await client.query("DELETE FROM bh_shop_role_grants WHERE guild_id = $1 AND discord_user_id = $2 AND role_id = $3", [
                guildId,
                purchase.buyer_discord_id,
                purchase.role_id,
            ]);
            // The grant is gone, so the member's other timed purchases of this role end now.
            await client.query(
                "UPDATE bh_shop_purchases SET role_ends_at = $5 WHERE guild_id = $1 AND buyer_discord_id = $2 AND role_id = $3 AND id <> $4 AND kind = 'timed_role' AND status <> 'refunded'",
                [guildId, purchase.buyer_discord_id, purchase.role_id, purchase.id, now],
            );
        } else if (plan.newEnd) {
            await client.query(
                "UPDATE bh_shop_role_grants SET ends_at = $4 WHERE guild_id = $1 AND discord_user_id = $2 AND role_id = $3",
                [guildId, purchase.buyer_discord_id, purchase.role_id, plan.newEnd.toISOString()],
            );
            await client.query(
                "UPDATE bh_shop_purchases SET role_ends_at = $5 WHERE guild_id = $1 AND buyer_discord_id = $2 AND role_id = $3 AND id <> $4 AND kind = 'timed_role' AND status <> 'refunded'",
                [guildId, purchase.buyer_discord_id, purchase.role_id, purchase.id, plan.newEnd.toISOString()],
            );
        }

        const marked = await client.query<PurchaseRow>(
            `UPDATE bh_shop_purchases SET status = 'refunded', refund_reason = $2, decided_by = $3, decided_at = $4 WHERE id = $1 RETURNING ${PURCHASE_COLUMNS}`,
            [purchase.id, reason, by, now],
        );
        return {
            kind: "ok",
            purchase: marked.rows[0] ?? { ...purchase, status: "refunded" },
            removeRole: plan.removeRole,
            stockRestored: restored.rows.length > 0,
        };
    });
}

/** Marks a pending purchase delivered; the status check makes a double click a no-op. */
export async function markDelivered(input: {
    guildId: string;
    code: string;
    by: string;
    now: Date;
}): Promise<{ kind: "ok"; purchase: PurchaseRow } | { kind: "not_found" } | { kind: "not_pending"; purchase: PurchaseRow }> {
    const { guildId, code, by, now } = input;
    const res = await query<PurchaseRow>(
        `UPDATE bh_shop_purchases SET status = 'delivered', decided_by = $3, decided_at = $4
         WHERE guild_id = $1 AND code = $2 AND status = 'pending' RETURNING ${PURCHASE_COLUMNS}`,
        [guildId, code, by, now],
    );
    if (res.rows[0]) return { kind: "ok", purchase: res.rows[0] };
    const existing = await getPurchaseByCode(guildId, code);
    return existing ? { kind: "not_pending", purchase: existing } : { kind: "not_found" };
}

export async function getPurchaseByCode(guildId: string, code: string): Promise<PurchaseRow | null> {
    const res = await query<PurchaseRow>(`SELECT ${PURCHASE_COLUMNS} FROM bh_shop_purchases WHERE guild_id = $1 AND code = $2`, [
        guildId,
        code,
    ]);
    return res.rows[0] ?? null;
}

/** One page of the server's purchases, newest first, plus the total for the filter. */
export async function listPurchases(
    guildId: string,
    filter: "pending" | "all",
    offset: number,
    limit: number,
): Promise<{ rows: PurchaseRow[]; total: number }> {
    const where = filter === "pending" ? "guild_id = $1 AND status = 'pending'" : "guild_id = $1";
    const [count, page] = await Promise.all([
        query<{ count: string }>(`SELECT COUNT(*) AS count FROM bh_shop_purchases WHERE ${where}`, [guildId]),
        query<PurchaseRow>(
            `SELECT ${PURCHASE_COLUMNS} FROM bh_shop_purchases WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
            [guildId, limit, offset],
        ),
    ]);
    return { rows: page.rows, total: Number(count.rows[0].count) };
}

export async function countPending(guildId: string): Promise<number> {
    const res = await query<{ count: string }>(
        "SELECT COUNT(*) AS count FROM bh_shop_purchases WHERE guild_id = $1 AND status = 'pending'",
        [guildId],
    );
    return Number(res.rows[0].count);
}

/** Pending purchases of one item, for the remove confirm. */
export async function countPendingForItem(itemId: number): Promise<number> {
    const res = await query<{ count: string }>(
        "SELECT COUNT(*) AS count FROM bh_shop_purchases WHERE item_id = $1 AND status = 'pending'",
        [itemId],
    );
    return Number(res.rows[0].count);
}

/** One page of a member's purchases, newest first. */
export async function listMemberPurchases(userId: number, offset: number, limit: number): Promise<{ rows: PurchaseRow[]; total: number }> {
    const [count, page] = await Promise.all([
        query<{ count: string }>("SELECT COUNT(*) AS count FROM bh_shop_purchases WHERE user_id = $1", [userId]),
        query<PurchaseRow>(
            `SELECT ${PURCHASE_COLUMNS} FROM bh_shop_purchases WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
            [userId, limit, offset],
        ),
    ]);
    return { rows: page.rows, total: Number(count.rows[0].count) };
}

/** Non-refunded purchases of an item by a member - what `max_per_member` counts. */
export async function countMemberItemPurchases(itemId: number, userId: number): Promise<number> {
    const res = await query<{ count: string }>(
        "SELECT COUNT(*) AS count FROM bh_shop_purchases WHERE item_id = $1 AND user_id = $2 AND status <> 'refunded'",
        [itemId, userId],
    );
    return Number(res.rows[0].count);
}

export async function setPurchasePost(purchaseId: number, channelId: string, messageId: string): Promise<void> {
    await query("UPDATE bh_shop_purchases SET post_channel_id = $2, post_message_id = $3 WHERE id = $1", [
        purchaseId,
        channelId,
        messageId,
    ]);
}

/** End of the member's shop grant for a role, or null when none is running. */
export async function getActiveGrantEnd(guildId: string, discordUserId: string, roleId: string, now: Date): Promise<Date | null> {
    const res = await query<{ ends_at: Date }>(
        "SELECT ends_at FROM bh_shop_role_grants WHERE guild_id = $1 AND discord_user_id = $2 AND role_id = $3 AND ends_at > $4",
        [guildId, discordUserId, roleId, now],
    );
    return res.rows[0]?.ends_at ?? null;
}

/** A fair batch of grants whose end has passed - the expiry worker removes these roles. */
export async function getDueGrants(batch: DueBatch): Promise<Array<{ guildId: string; discordUserId: string; roleId: string }>> {
    const { rows } = await query<{ guild_id: string; discord_user_id: string; role_id: string }>(
        ...fairDueSql(
            {
                from: "(SELECT *, guild_id || ':' || discord_user_id || ':' || role_id AS key FROM bh_shop_role_grants)",
                guild: "guild_id",
                due: "ends_at",
                key: "key",
                where: "TRUE",
            },
            batch,
        ),
    );
    return rows.map((r) => ({ guildId: r.guild_id, discordUserId: r.discord_user_id, roleId: r.role_id }));
}

/** Deletes a grant only if it is still over (a renewal bought since the worker read it survives); true when a row went. */
export async function deleteGrant(guildId: string, discordUserId: string, roleId: string, now: Date): Promise<boolean> {
    const res = await query(
        "DELETE FROM bh_shop_role_grants WHERE guild_id = $1 AND discord_user_id = $2 AND role_id = $3 AND ends_at <= $4 RETURNING role_id",
        [guildId, discordUserId, roleId, now],
    );
    return res.rows.length > 0;
}

/** Running grants of one member in a server - the rejoin re-grant reads these. */
export async function getMemberActiveGrants(
    guildId: string,
    discordUserId: string,
    now: Date,
): Promise<Array<{ roleId: string; endsAt: Date }>> {
    const res = await query<{ role_id: string; ends_at: Date }>(
        "SELECT role_id, ends_at FROM bh_shop_role_grants WHERE guild_id = $1 AND discord_user_id = $2 AND ends_at > $3",
        [guildId, discordUserId, now],
    );
    return res.rows.map((r) => ({ roleId: r.role_id, endsAt: r.ends_at }));
}
