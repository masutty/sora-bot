/** Prefix of the panel buttons: `tickets:open:<panelId>:<typeId>`. */
export const OPEN_PREFIX = "tickets:open";
/** Prefix of the panel select: `tickets:pick:<panelId>` (value = typeId). */
export const PICK_PREFIX = "tickets:pick";
/** Prefix of the private question before a ticket opens: `tickets:confirm:<typeId>:<yes|no>`. */
export const CONFIRM_PREFIX = "tickets:confirm";
/** Prefix of the ticket message buttons: `tickets:act:<ticketId>:<action>`. */
export const ACT_PREFIX = "tickets:act";

export type TicketAction = "claim" | "unclaim" | "takeover" | "close" | "reason" | "manage";

export const openCustomId = (panelId: number, typeId: number) => `${OPEN_PREFIX}:${panelId}:${typeId}`;
export const pickCustomId = (panelId: number) => `${PICK_PREFIX}:${panelId}`;
export const confirmCustomId = (typeId: number, answer: "yes" | "no") => `${CONFIRM_PREFIX}:${typeId}:${answer}`;
export const actCustomId = (ticketId: number, action: TicketAction) => `${ACT_PREFIX}:${ticketId}:${action}`;
