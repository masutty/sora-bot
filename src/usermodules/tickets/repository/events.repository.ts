import { query } from "@/database/connection";
import type { TicketEventKind, TicketEventRow } from "../types";
import { json } from "./sql";

export interface NewTicketEvent {
    ticketId: number;
    kind: TicketEventKind;
    actorId?: string | null;
    targetId?: string | null;
    data?: Record<string, unknown> | null;
}

export async function insertEvent(event: NewTicketEvent): Promise<TicketEventRow> {
    const result = await query<TicketEventRow>(
        `INSERT INTO tk_ticket_events (ticket_id, kind, actor_id, target_id, data) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [event.ticketId, event.kind, event.actorId ?? null, event.targetId ?? null, json(event.data)],
    );
    return result.rows[0] as TicketEventRow;
}

/** Oldest first; pass `kinds` to filter (the claim history uses claim, takeover and unclaim). */
export async function listEvents(ticketId: number, kinds?: TicketEventKind[]): Promise<TicketEventRow[]> {
    const result = kinds
        ? await query<TicketEventRow>(`SELECT * FROM tk_ticket_events WHERE ticket_id = $1 AND kind = ANY($2) ORDER BY at, id`, [
              ticketId,
              kinds,
          ])
        : await query<TicketEventRow>(`SELECT * FROM tk_ticket_events WHERE ticket_id = $1 ORDER BY at, id`, [ticketId]);
    return result.rows;
}
