import { expect, test } from "bun:test";
import {
    type AccessMember,
    canClaim,
    canClose,
    canManage,
    canTakeover,
    canUnclaim,
    effectiveStaffRoles,
    isStaffFor,
    isTicketAdmin,
} from "./access";

const guild = { admin_role_ids: ["admin"], staff_role_ids: ["staff"], author_can_close: true };
const type = { staff_role_ids: ["billing"] };
const noType = { staff_role_ids: [] as string[] };
const member = (id: string, roles: string[] = [], admin = false): AccessMember => ({ id, roleIds: roles, hasAdministrator: admin });
const ticket = (over: Partial<{ status: "open" | "closed"; claimed_by: string | null }> = {}) => ({
    status: "open" as const,
    author_id: "author",
    claimed_by: null,
    ...over,
});

test("admin by role or Administrator", () => {
    expect(isTicketAdmin(member("a", ["admin"]), guild)).toBe(true);
    expect(isTicketAdmin(member("a", [], true), guild)).toBe(true);
    expect(isTicketAdmin(member("a", ["staff"]), guild)).toBe(false);
});

test("type staff roles replace the general ones when set", () => {
    expect(effectiveStaffRoles(guild, type)).toEqual(["billing"]);
    expect(effectiveStaffRoles(guild, noType)).toEqual(["staff"]);
    expect(effectiveStaffRoles(guild, null)).toEqual(["staff"]);
    expect(isStaffFor(member("a", ["staff"]), guild, type)).toBe(false);
    expect(isStaffFor(member("a", ["billing"]), guild, type)).toBe(true);
    expect(isStaffFor(member("a", ["admin"]), guild, type)).toBe(true);
});

test("claim needs staff of the type and an unclaimed open ticket", () => {
    expect(canClaim(member("s", ["billing"]), guild, type, ticket())).toEqual({ ok: true });
    expect(canClaim(member("s", ["staff"]), guild, type, ticket()).ok).toBe(false);
    const lost = canClaim(member("s", ["billing"]), guild, type, ticket({ claimed_by: "x" }));
    expect(lost).toEqual({ ok: false, reason: "<@x> claimed this ticket first. Use Take over if you want it." });
    expect(canClaim(member("s", ["billing"]), guild, type, ticket({ status: "closed" })).ok).toBe(false);
});

test("unclaim is for the claimer or an admin", () => {
    const t = ticket({ claimed_by: "x" });
    expect(canUnclaim(member("x"), guild, t).ok).toBe(true);
    expect(canUnclaim(member("a", ["admin"]), guild, t).ok).toBe(true);
    expect(canUnclaim(member("s", ["staff"]), guild, t).ok).toBe(false);
    expect(canUnclaim(member("x"), guild, ticket()).ok).toBe(false);
});

test("takeover is for other staff of a claimed ticket", () => {
    const t = ticket({ claimed_by: "x" });
    expect(canTakeover(member("s", ["billing"]), guild, type, t).ok).toBe(true);
    expect(canTakeover(member("x", ["billing"]), guild, type, t).ok).toBe(false);
    expect(canTakeover(member("s", ["staff"]), guild, type, t).ok).toBe(false);
    expect(canTakeover(member("s", ["billing"]), guild, type, ticket()).ok).toBe(false);
});

test("manage is for staff of the type", () => {
    expect(canManage(member("s", ["billing"]), guild, type, ticket()).ok).toBe(true);
    expect(canManage(member("author"), guild, type, ticket()).ok).toBe(false);
    expect(canManage(member("s", ["billing"]), guild, type, ticket({ status: "closed" })).ok).toBe(false);
});

test("unclaimed ticket: staff, admin and author can close", () => {
    expect(canClose(member("s", ["billing"]), guild, type, ticket()).ok).toBe(true);
    expect(canClose(member("a", ["admin"]), guild, type, ticket()).ok).toBe(true);
    expect(canClose(member("author"), guild, type, ticket()).ok).toBe(true);
    expect(canClose(member("rando"), guild, type, ticket()).ok).toBe(false);
});

test("author cannot close when the server forbids it", () => {
    const g = { ...guild, author_can_close: false };
    expect(canClose(member("author"), g, type, ticket()).ok).toBe(false);
    expect(canClose(member("s", ["billing"]), g, type, ticket()).ok).toBe(true);
});

test("claimed ticket: only the claimer and admins can close, with a reason", () => {
    const t = ticket({ claimed_by: "x" });
    expect(canClose(member("x"), guild, type, t).ok).toBe(true);
    expect(canClose(member("a", ["admin"]), guild, type, t).ok).toBe(true);
    const author = canClose(member("author"), guild, type, t);
    expect(author).toEqual({ ok: false, reason: "This ticket is claimed by <@x>. Only they or a Ticket Admin can close it." });
    expect(canClose(member("s", ["billing"]), guild, type, t).ok).toBe(false);
});

test("closed tickets refuse every other action", () => {
    const t = ticket({ status: "closed" });
    for (const check of [canClaim, canTakeover, canManage])
        expect(check(member("a", ["admin"]), guild, type, t)).toEqual({ ok: false, reason: "This ticket is closed." });
});

test("closing a closed ticket again is checked like any close: its channel may still be there", () => {
    const t = ticket({ status: "closed" });
    expect(canClose(member("a", ["admin"]), guild, type, t).ok).toBe(true);
    expect(canClose(member("x"), guild, type, t).ok).toBe(false);
});
