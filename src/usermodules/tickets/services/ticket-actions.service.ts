import type { BotClient } from "@/core/bot-client";
import type { Priority } from "../types";
import {
    type ActionInput,
    addMember,
    claimTicket,
    closeTicket,
    defaultTicketDeps,
    removeMember,
    setPriority,
    takeoverTicket,
    transferTicket,
    unclaimTicket,
} from "./ticket.service";

/** Ticket actions the command and the buttons call; every one checks access again. */
export interface ActionService {
    claim(input: ActionInput): ReturnType<typeof claimTicket>;
    unclaim(input: ActionInput): ReturnType<typeof unclaimTicket>;
    takeover(input: ActionInput & { expectedClaimer: string }): ReturnType<typeof takeoverTicket>;
    close(input: ActionInput & { reason?: string | null; deferDelete?: boolean }): ReturnType<typeof closeTicket>;
    addMember(input: ActionInput & { userId: string }): ReturnType<typeof addMember>;
    removeMember(input: ActionInput & { userId: string }): ReturnType<typeof removeMember>;
    setPriority(input: ActionInput & { priority: Priority }): ReturnType<typeof setPriority>;
    transfer(input: ActionInput & { newTypeId: number }): ReturnType<typeof transferTicket>;
}

export function defaultService(client: BotClient): ActionService {
    const deps = defaultTicketDeps(client);
    return {
        claim: (i) => claimTicket(deps, i),
        unclaim: (i) => unclaimTicket(deps, i),
        takeover: (i) => takeoverTicket(deps, i),
        close: (i) => closeTicket(deps, i),
        addMember: (i) => addMember(deps, i),
        removeMember: (i) => removeMember(deps, i),
        setPriority: (i) => setPriority(deps, i),
        transfer: (i) => transferTicket(deps, i),
    };
}
