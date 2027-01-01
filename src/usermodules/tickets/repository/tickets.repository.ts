import { query } from "@/database/connection";
import type { Priority, TicketAnswer, TicketRow } from "../types";

export interface NewTicket {
    guildId: string;
    number: number;
    channelId: string;
    typeId: number | null;
    typeName: string;
    authorId: string;
    answers?: TicketAnswer[];
}

export async function insertTicket(data: NewTicket): Promise<TicketRow> {
    const result = await query<TicketRow>(
        `INSERT INTO tk_tickets (guild_id, number, channel_id, type_id, type_name, author_id, answers)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [data.guildId, data.number, data.channelId, data.typeId, data.typeName, data.authorId, JSON.stringify(data.answers ?? [])],
    );
    return result.rows[0] as TicketRow;
}

export async function getTicket(id: number): Promise<TicketRow | null> {
    const result = await query<TicketRow>(`SELECT * FROM tk_tickets WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
}

export async function getTicketByChannel(channelId: string): Promise<TicketRow | null> {
    const result = await query<TicketRow>(`SELECT * FROM tk_tickets WHERE channel_id = $1`, [channelId]);
    return result.rows[0] ?? null;
}

export async function listOpenByAuthor(guildId: string, authorId: string): Promise<TicketRow[]> {
    const result = await query<TicketRow>(
        `SELECT * FROM tk_tickets WHERE guild_id = $1 AND author_id = $2 AND status = 'open' ORDER BY number`,
        [guildId, authorId],
    );
    return result.rows;
}

/** Claims an open, unclaimed ticket; null means someone was first (or the ticket is closed). */
export async function claimTicket(id: number, userId: string): Promise<TicketRow | null> {
    const result = await query<TicketRow>(
        `UPDATE tk_tickets SET claimed_by = $1 WHERE id = $2 AND status = 'open' AND claimed_by IS NULL RETURNING *`,
        [userId, id],
    );
    return result.rows[0] ?? null;
}

/** Takes over from `fromUserId`, the claimer the confirm showed; null means the claimer changed meanwhile. */
export async function takeoverTicket(id: number, userId: string, fromUserId: string): Promise<TicketRow | null> {
    const result = await query<TicketRow>(
        `UPDATE tk_tickets SET claimed_by = $1 WHERE id = $2 AND status = 'open' AND claimed_by = $3 RETURNING *`,
        [userId, id, fromUserId],
    );
    return result.rows[0] ?? null;
}

/** Clears the claim held by `fromUserId`; null means it changed meanwhile. */
export async function unclaimTicket(id: number, fromUserId: string): Promise<TicketRow | null> {
    const result = await query<TicketRow>(
        `UPDATE tk_tickets SET claimed_by = NULL WHERE id = $1 AND status = 'open' AND claimed_by = $2 RETURNING *`,
        [id, fromUserId],
    );
    return result.rows[0] ?? null;
}

/**
 * Starts closing an open ticket; null means it is closed or someone else is closing it. The claim runs out after
 * `leaseMs`, so a close that died with the process can be started again.
 */
export async function beginClose(id: number, leaseMs: number): Promise<TicketRow | null> {
    const result = await query<TicketRow>(
        `UPDATE tk_tickets SET closing_at = NOW()
         WHERE id = $1 AND status = 'open' AND (closing_at IS NULL OR closing_at < NOW() - $2 * INTERVAL '1 millisecond') RETURNING *`,
        [id, leaseMs],
    );
    return result.rows[0] ?? null;
}

/** Gives up a close that failed, so it can be tried again at once. */
export async function cancelClose(id: number): Promise<void> {
    await query(`UPDATE tk_tickets SET closing_at = NULL WHERE id = $1 AND status = 'open'`, [id]);
}

/** Closes an open ticket once; null means it was already closed. */
export async function closeTicket(id: number, closedBy: string | null, reason: string | null): Promise<TicketRow | null> {
    const result = await query<TicketRow>(
        `UPDATE tk_tickets SET status = 'closed', closed_at = NOW(), closed_by = $2, close_reason = $3, closing_at = NULL
         WHERE id = $1 AND status = 'open' RETURNING *`,
        [id, closedBy, reason],
    );
    return result.rows[0] ?? null;
}

export type TicketPatch = {
    typeId?: number | null;
    typeName?: string;
    claimedBy?: string | null;
    priority?: Priority;
    controlMessageId?: string | null;
};

const PATCH_COLUMNS: Record<keyof TicketPatch, string> = {
    typeId: "type_id",
    typeName: "type_name",
    claimedBy: "claimed_by",
    priority: "priority",
    controlMessageId: "control_message_id",
};

/** Updates only the defined fields (transfer, priority, control message). */
export async function updateTicket(id: number, patch: TicketPatch): Promise<TicketRow | null> {
    const keys = (Object.keys(PATCH_COLUMNS) as Array<keyof TicketPatch>).filter((key) => patch[key] !== undefined);
    if (keys.length === 0) return getTicket(id);
    const sets = keys.map((key, i) => `${PATCH_COLUMNS[key]} = $${i + 2}`).join(", ");
    const result = await query<TicketRow>(`UPDATE tk_tickets SET ${sets} WHERE id = $1 RETURNING *`, [
        id,
        ...keys.map((key) => patch[key]),
    ]);
    return result.rows[0] ?? null;
}

/** Every open ticket of a guild, oldest first. */
export async function listOpenByGuild(guildId: string): Promise<TicketRow[]> {
    const result = await query<TicketRow>(`SELECT * FROM tk_tickets WHERE guild_id = $1 AND status = 'open' ORDER BY number`, [guildId]);
    return result.rows;
}
