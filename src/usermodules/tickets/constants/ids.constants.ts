/** Prefix of the panel buttons: `tickets:open:<panelId>:<typeId>`. */
export const OPEN_PREFIX = "tickets:open";
/** Prefix of the panel select: `tickets:pick:<panelId>` (value = typeId). */
export const PICK_PREFIX = "tickets:pick";
/** Prefix of the ticket message buttons: `tickets:act:<ticketId>:<action>`. */
export const ACT_PREFIX = "tickets:act";

export type TicketAction = "claim" | "unclaim" | "takeover" | "close" | "reason" | "manage";

export const openCustomId = (panelId: number, typeId: number) => `${OPEN_PREFIX}:${panelId}:${typeId}`;
export const pickCustomId = (panelId: number) => `${PICK_PREFIX}:${panelId}`;
export const actCustomId = (ticketId: number, action: TicketAction) => `${ACT_PREFIX}:${ticketId}:${action}`;
