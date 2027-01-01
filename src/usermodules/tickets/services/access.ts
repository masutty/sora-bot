import type { GuildRow, TicketRow, TypeRow } from "../types";

/** Minimal member shape the rules need, so tests and callers never depend on discord.js. */
export interface AccessMember {
    id: string;
    roleIds: readonly string[];
    hasAdministrator: boolean;
}

export type AccessResult = { ok: true } | { ok: false; reason: string };

const OK: AccessResult = { ok: true };
const deny = (reason: string): AccessResult => ({ ok: false, reason });

type GuildAccess = Pick<GuildRow, "admin_role_ids" | "staff_role_ids" | "author_can_close">;
type TypeAccess = Pick<TypeRow, "staff_role_ids"> | null | undefined;
type TicketAccess = Pick<TicketRow, "status" | "author_id" | "claimed_by">;

const hasAny = (member: AccessMember, roleIds: readonly string[]) => roleIds.some((id) => member.roleIds.includes(id));

export function isTicketAdmin(member: AccessMember, guild: Pick<GuildRow, "admin_role_ids">): boolean {
    return member.hasAdministrator || hasAny(member, guild.admin_role_ids);
}

/** The type's own staff roles when it has any, else the general ones. */
export function effectiveStaffRoles(guild: Pick<GuildRow, "staff_role_ids">, type: TypeAccess): string[] {
    return type && type.staff_role_ids.length > 0 ? type.staff_role_ids : guild.staff_role_ids;
}

export function isStaffFor(member: AccessMember, guild: GuildAccess, type: TypeAccess): boolean {
    return isTicketAdmin(member, guild) || hasAny(member, effectiveStaffRoles(guild, type));
}

const closed = () => deny("This ticket is closed.");

export function canClaim(member: AccessMember, guild: GuildAccess, type: TypeAccess, ticket: TicketAccess): AccessResult {
    if (ticket.status !== "open") return closed();
    if (ticket.claimed_by) return deny(`<@${ticket.claimed_by}> claimed this ticket first. Use Take over if you want it.`);
    return isStaffFor(member, guild, type) ? OK : deny("Only staff of this ticket type can claim it.");
}

export function canUnclaim(member: AccessMember, guild: GuildAccess, ticket: TicketAccess): AccessResult {
    if (ticket.status !== "open") return closed();
    if (!ticket.claimed_by) return deny("This ticket is not claimed.");
    if (ticket.claimed_by === member.id || isTicketAdmin(member, guild)) return OK;
    return deny(`This ticket is claimed by <@${ticket.claimed_by}>. Only they or a Ticket Admin can unclaim it.`);
}

export function canTakeover(member: AccessMember, guild: GuildAccess, type: TypeAccess, ticket: TicketAccess): AccessResult {
    if (ticket.status !== "open") return closed();
    if (!ticket.claimed_by) return deny("This ticket is not claimed. Use Claim instead.");
    if (ticket.claimed_by === member.id) return deny("You already handle this ticket.");
    return isStaffFor(member, guild, type) ? OK : deny("Only staff of this ticket type can take it over.");
}

export function canManage(member: AccessMember, guild: GuildAccess, type: TypeAccess, ticket: TicketAccess): AccessResult {
    if (ticket.status !== "open") return closed();
    return isStaffFor(member, guild, type) ? OK : deny("Only staff of this ticket type can manage it.");
}

/** Who may close it. A closed ticket is not refused: one whose channel is still there has its channel deleted. */
export function canClose(member: AccessMember, guild: GuildAccess, type: TypeAccess, ticket: TicketAccess): AccessResult {
    if (isTicketAdmin(member, guild)) return OK;
    if (ticket.claimed_by) {
        if (ticket.claimed_by === member.id) return OK;
        return deny(`This ticket is claimed by <@${ticket.claimed_by}>. Only they or a Ticket Admin can close it.`);
    }
    if (isStaffFor(member, guild, type)) return OK;
    if (member.id === ticket.author_id) {
        return guild.author_can_close ? OK : deny("Only staff of this ticket type or a Ticket Admin can close this ticket.");
    }
    return deny("Only staff of this ticket type, a Ticket Admin or the ticket author can close this ticket.");
}
