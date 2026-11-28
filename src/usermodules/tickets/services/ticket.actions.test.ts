import { describe, expect, test } from "bun:test";
import { PermissionFlagsBits } from "discord.js";
import type { GuildRow, TicketRow, TypeRow } from "../types";
import type { AccessMember } from "./access";
import type { TicketLogEvent } from "./log.service";
import {
    addMember,
    claimTicket,
    closeTicket,
    markChannelDeleted,
    removeMember,
    setPriority,
    type TicketActionDeps,
    takeoverTicket,
    transferTicket,
    unclaimTicket,
} from "./ticket.service";
import type { TranscriptMessage } from "./transcript";

const ALL = ((1n << 50n) - 1n) & ~PermissionFlagsBits.Administrator;
const MB = 1024 * 1024;

const guild = {
    guild_id: "g",
    default_category_id: "cat",
    log_channel_id: "log",
    admin_role_ids: ["admin"],
    staff_role_ids: ["staff"],
    author_can_close: true,
    author_perms: {},
    log_events: ["open", "claim", "unclaim", "takeover", "members", "transfer", "close"],
    dm_transcript: false,
} as unknown as GuildRow;

const typeA = {
    id: 1,
    guild_id: "g",
    name: "Billing",
    enabled: true,
    staff_role_ids: ["billing"],
    category_id: "catA",
    author_perms: null,
} as unknown as TypeRow;
const typeB = {
    id: 2,
    guild_id: "g",
    name: "Bugs",
    enabled: true,
    staff_role_ids: ["bugs"],
    category_id: "catB",
    author_perms: null,
} as unknown as TypeRow;

const member = (id: string, ...roleIds: string[]): AccessMember => ({ id, roleIds, hasAdministrator: false });
const billing = member("b1", "billing");
const bugs = member("g1", "bugs");
const admin = member("adm", "admin");
const outsider = member("x1");
const author = member("auth");

function baseTicket(over: Partial<TicketRow> = {}): TicketRow {
    return {
        id: 7,
        guild_id: "g",
        number: 12,
        channel_id: "chan",
        type_id: 1,
        type_name: "Billing",
        author_id: "auth",
        status: "open",
        claimed_by: null,
        priority: "normal",
        answers: [],
        control_message_id: "ctl",
        opened_at: new Date("2026-01-01T00:00:00Z"),
        closed_at: null,
        closed_by: null,
        close_reason: null,
        ...over,
    };
}

interface Options {
    ticket?: Partial<TicketRow>;
    guild?: Partial<GuildRow>;
    messages?: TranscriptMessage[];
    members?: Record<string, AccessMember>;
    dm?: boolean;
    downloadFails?: boolean;
    editFails?: boolean;
}

function setup(opts: Options = {}) {
    const state = { ticket: baseTicket(opts.ticket) };
    const g = { ...guild, ...opts.guild } as GuildRow;
    const order: string[] = [];
    const logs: TicketLogEvent[] = [];
    const events: { ticketId?: number; kind: string; actorId?: string | null; targetId?: string | null }[] = [];
    const overwriteCalls: { remove: string[]; set: string[] }[] = [];
    const parents: (string | null)[] = [];
    const notices: string[] = [];
    const edits: string[] = [];
    const dms: { userId: string; files: string[] }[] = [];
    const members: Record<string, AccessMember> = { b1: billing, g1: bugs, adm: admin, ...opts.members };

    const deps = {
        locks: new Set<string>(),
        getGuild: async () => g,
        isConfigured: async () => true,
        getType: async (id: number) => [typeA, typeB].find((t) => t.id === id) ?? null,
        listOpenByAuthor: async () => [],
        allocateNumber: async () => 1,
        insertTicket: async () => state.ticket,
        insertEvent: async (e: { ticketId?: number; kind: string; actorId?: string | null; targetId?: string | null }) =>
            void events.push(e),
        setControlMessage: async () => undefined,
        guildInfo: async () => ({ name: "Srv", botId: "bot" }),
        inspectTarget: async (_g: string, categoryId: string | null) => ({ bits: ALL, where: "Tickets", parentId: categoryId }),
        createChannel: async () => "chan",
        deleteChannel: async (id: string) => void order.push(`delete:${id}`),
        sendMessage: async () => "msg",
        log: async (_g: GuildRow, e: TicketLogEvent) => {
            order.push(`log:${e.kind}`);
            logs.push(e);
        },
        getTicket: async () => state.ticket,
        getTicketByChannel: async (id: string) => (state.ticket.channel_id === id ? state.ticket : null),
        claimRow: async (_id: number, userId: string) => {
            if (state.ticket.claimed_by || state.ticket.status !== "open") return null;
            state.ticket = { ...state.ticket, claimed_by: userId };
            return state.ticket;
        },
        unclaimRow: async (_id: number, from: string) => {
            if (state.ticket.claimed_by !== from) return null;
            state.ticket = { ...state.ticket, claimed_by: null };
            return state.ticket;
        },
        takeoverRow: async (_id: number, userId: string, from: string) => {
            if (state.ticket.claimed_by !== from) return null;
            state.ticket = { ...state.ticket, claimed_by: userId };
            return state.ticket;
        },
        closeRow: async (_id: number, by: string | null, reason: string | null) => {
            order.push("closeRow");
            if (state.ticket.status !== "open") return null;
            state.ticket = {
                ...state.ticket,
                status: "closed",
                closed_by: by,
                close_reason: reason,
                closed_at: new Date("2026-01-01T01:30:00Z"),
            };
            return state.ticket;
        },
        updateTicket: async (_id: number, patch: { typeId?: number | null; typeName?: string; priority?: TicketRow["priority"] }) => {
            state.ticket = {
                ...state.ticket,
                ...(patch.typeId !== undefined && { type_id: patch.typeId }),
                ...(patch.typeName !== undefined && { type_name: patch.typeName }),
                ...(patch.priority !== undefined && { priority: patch.priority }),
            };
            return state.ticket;
        },
        listEvents: async () => [
            { kind: "claim" as const, actor_id: "b1" },
            { kind: "takeover" as const, actor_id: "adm" },
        ],
        memberName: async (_g: string, id: string) => id,
        memberAccess: async (_g: string, id: string) => members[id] ?? (id === "inside" ? member("inside") : null),
        editControlMessage: async (_c: string, m: string) => {
            if (opts.editFails) throw new Error("Unknown Message");
            edits.push(m);
        },
        sendNotice: async (_c: string, content: string) => void notices.push(content),
        setParent: async (_c: string, parent: string | null) => void parents.push(parent),
        editOverwrites: async (_c: string, change: { remove: string[]; set: { id: string }[] }) => {
            overwriteCalls.push({ remove: change.remove, set: change.set.map((s) => s.id) });
        },
        fetchMessages: async () => {
            order.push("fetchMessages");
            return opts.messages ?? [];
        },
        download: async (url: string) => (opts.downloadFails ? null : new Uint8Array(Number(url.split("#")[1]))),
        dm: async (userId: string, message: { files: { name: string }[] }) => {
            order.push("dm");
            dms.push({ userId, files: message.files.map((f) => f.name) });
            return opts.dm ?? true;
        },
    } as unknown as TicketActionDeps;
    return { deps, state, order, logs, events, overwriteCalls, parents, notices, edits, dms };
}

const msg = (id: string, attachments: { id: string; name: string; size: number }[] = []): TranscriptMessage => ({
    id,
    authorId: "auth",
    authorName: "Ann",
    avatarUrl: null,
    createdAt: new Date("2026-01-01T00:10:00Z"),
    content: "hi",
    attachments: attachments.map((a) => ({ ...a, url: `https://cdn.test/${a.name}#${a.size}` })),
    embeds: [],
});

describe("claim", () => {
    test("claims, records the event, refreshes the message and logs", async () => {
        const t = setup();
        const res = await claimTicket(t.deps, { ticketId: 7, actor: billing });
        expect(res.ok).toBe(true);
        expect(t.state.ticket.claimed_by).toBe("b1");
        expect(t.events).toEqual([{ ticketId: 7, kind: "claim", actorId: "b1" }]);
        expect(t.edits).toEqual(["ctl"]);
        expect(t.logs.map((e) => e.kind)).toEqual(["claim"]);
    });

    test("a lost race names the winner", async () => {
        const t = setup();
        const original = t.deps.claimRow;
        t.deps.claimRow = async (id, user) => {
            t.state.ticket = { ...t.state.ticket, claimed_by: "winner" };
            return original(id, user);
        };
        const res = await claimTicket(t.deps, { ticketId: 7, actor: billing });
        expect(res).toEqual({ ok: false, reason: "<@winner> claimed this ticket first. Use Take over if you want it." });
        expect(t.events).toHaveLength(0);
        expect(t.logs).toHaveLength(0);
    });

    test("only staff of the type can claim, and a missing control message is ignored", async () => {
        const denied = setup();
        expect((await claimTicket(denied.deps, { ticketId: 7, actor: bugs })).ok).toBe(false);
        expect(denied.state.ticket.claimed_by).toBeNull();
        const gone = setup({ editFails: true });
        expect((await claimTicket(gone.deps, { ticketId: 7, actor: billing })).ok).toBe(true);
        expect((await claimTicket(setup().deps, { ticketId: 99, actor: billing })).ok).toBe(true);
    });
});

describe("unclaim and takeover", () => {
    test("unclaim is for the claimer or an admin", async () => {
        const t = setup({ ticket: { claimed_by: "b1" } });
        const other = member("b2", "billing");
        expect((await unclaimTicket(t.deps, { ticketId: 7, actor: other })).ok).toBe(false);
        expect((await unclaimTicket(t.deps, { ticketId: 7, actor: admin })).ok).toBe(true);
        expect(t.state.ticket.claimed_by).toBeNull();
        expect(t.events[0]).toMatchObject({ kind: "unclaim", actorId: "adm", targetId: "b1" });
    });

    test("takeover posts the notice and logs", async () => {
        const t = setup({ ticket: { claimed_by: "b1" } });
        const res = await takeoverTicket(t.deps, { ticketId: 7, actor: admin, expectedClaimer: "b1" });
        expect(res.ok).toBe(true);
        expect(t.state.ticket.claimed_by).toBe("adm");
        expect(t.notices).toEqual(["<@adm> took over this ticket from <@b1>."]);
        expect(t.logs[0]).toMatchObject({ kind: "takeover", fromId: "b1" });
    });

    test("takeover is refused when the claimer changed since the confirm", async () => {
        const t = setup({ ticket: { claimed_by: "someone-else" } });
        const res = await takeoverTicket(t.deps, { ticketId: 7, actor: admin, expectedClaimer: "b1" });
        expect(res).toEqual({ ok: false, reason: "This ticket changed hands. <@someone-else> handles it now." });
        expect(t.notices).toHaveLength(0);
    });
});

describe("members and priority", () => {
    test("add sets one member overwrite; an unknown user and the author are refused", async () => {
        const t = setup();
        expect((await addMember(t.deps, { ticketId: 7, actor: billing, userId: "inside" })).ok).toBe(true);
        expect(t.overwriteCalls).toEqual([{ remove: [], set: ["inside"] }]);
        expect(t.logs[0]).toMatchObject({ kind: "members", action: "add", targetId: "inside" });
        expect(await addMember(t.deps, { ticketId: 7, actor: billing, userId: "nobody" })).toEqual({
            ok: false,
            reason: "That user is not in this server.",
        });
        expect((await addMember(t.deps, { ticketId: 7, actor: billing, userId: "auth" })).ok).toBe(false);
    });

    test("remove never touches the author and needs manage access", async () => {
        const t = setup();
        expect(await removeMember(t.deps, { ticketId: 7, actor: billing, userId: "auth" })).toEqual({
            ok: false,
            reason: "The author can't be removed from their ticket.",
        });
        expect((await removeMember(t.deps, { ticketId: 7, actor: author, userId: "inside" })).ok).toBe(false);
        expect((await removeMember(t.deps, { ticketId: 7, actor: billing, userId: "inside" })).ok).toBe(true);
        expect(t.overwriteCalls).toEqual([{ remove: ["inside"], set: [] }]);
        expect(t.events.at(-1)).toMatchObject({ kind: "remove", targetId: "inside" });
    });

    test("priority updates, re-renders and writes an event but no log", async () => {
        const t = setup();
        expect((await setPriority(t.deps, { ticketId: 7, actor: billing, priority: "urgent" })).ok).toBe(true);
        expect(t.state.ticket.priority).toBe("urgent");
        expect(t.events).toHaveLength(1);
        expect(t.edits).toEqual(["ctl"]);
        expect(t.logs).toHaveLength(0);
        expect((await setPriority(t.deps, { ticketId: 7, actor: outsider, priority: "low" })).ok).toBe(false);
    });
});

describe("transfer", () => {
    test("moves the channel without syncing, swaps staff overwrites and unclaims a claimer who is not staff", async () => {
        const t = setup({ ticket: { claimed_by: "b1" } });
        const res = await transferTicket(t.deps, { ticketId: 7, actor: billing, newTypeId: 2 });
        expect(res).toMatchObject({ ok: true, unclaimedId: "b1" });
        expect(t.parents).toEqual(["catB"]);
        const call = t.overwriteCalls[0];
        expect(call?.remove).toEqual(["billing", "staff"].filter((id) => id === "billing"));
        expect(call?.set.sort()).toEqual(["admin", "bugs"]);
        expect(t.state.ticket).toMatchObject({ type_id: 2, type_name: "Bugs", claimed_by: null });
        expect(t.events.map((e) => e.kind)).toEqual(["transfer", "unclaim"]);
        expect(t.logs[0]).toMatchObject({ kind: "transfer", fromTypeName: "Billing", toTypeName: "Bugs", unclaimedId: "b1" });
    });

    test("keeps the claim when the claimer is a Ticket Admin or staff of the new type", async () => {
        const byAdmin = setup({ ticket: { claimed_by: "adm" } });
        expect(await transferTicket(byAdmin.deps, { ticketId: 7, actor: admin, newTypeId: 2 })).toMatchObject({
            ok: true,
            unclaimedId: null,
        });
        expect(byAdmin.state.ticket.claimed_by).toBe("adm");
        const both = setup({ ticket: { claimed_by: "b1" }, members: { b1: member("b1", "billing", "bugs") } });
        await transferTicket(both.deps, { ticketId: 7, actor: billing, newTypeId: 2 });
        expect(both.state.ticket.claimed_by).toBe("b1");
    });

    test("refuses the same type, a disabled type and missing bot permissions", async () => {
        const t = setup();
        expect((await transferTicket(t.deps, { ticketId: 7, actor: billing, newTypeId: 1 })).ok).toBe(false);
        expect(await transferTicket(t.deps, { ticketId: 7, actor: billing, newTypeId: 99 })).toEqual({
            ok: false,
            reason: "This ticket type is no longer available.",
        });
        t.deps.inspectTarget = async () => ({ bits: ALL & ~PermissionFlagsBits.ManageRoles, where: "Bugs", parentId: "catB" });
        expect(await transferTicket(t.deps, { ticketId: 7, actor: billing, newTypeId: 2 })).toEqual({
            ok: false,
            reason: "I need **Manage Roles** in **Bugs** to transfer tickets.",
        });
        expect(t.parents).toHaveLength(0);
    });
});

describe("close", () => {
    test("runs in order: guarded close, transcript, DM, log, delete", async () => {
        const t = setup({ ticket: { claimed_by: "adm" }, guild: { dm_transcript: true } });
        const res = await closeTicket(t.deps, { ticketId: 7, actor: admin, reason: " done " });
        expect(res).toMatchObject({ ok: true, dmFailed: false });
        expect(t.order).toEqual(["closeRow", "fetchMessages", "dm", "log:close", "delete:chan"]);
        expect(t.dms).toEqual([{ userId: "auth", files: ["ticket-12.html"] }]);
        const log = t.logs[0];
        expect(log).toMatchObject({
            kind: "close",
            closedBy: "adm",
            reason: "done",
            claimChain: ["b1", "adm"],
            durationMs: 90 * 60_000,
            transcript: "ticket-12.html",
        });
        expect(t.events[0]).toMatchObject({ kind: "close", actorId: "adm" });
    });

    test("a failed DM is flagged for the log", async () => {
        const t = setup({ guild: { dm_transcript: true }, dm: false });
        const res = await closeTicket(t.deps, { ticketId: 7, actor: admin });
        expect(res).toMatchObject({ ok: true, dmFailed: true });
        expect(t.logs[0]).toMatchObject({ dmFailed: true });
    });

    test("a second close loses the guarded update and does nothing else", async () => {
        const t = setup();
        t.deps.getTicket = async () => baseTicket();
        t.state.ticket = baseTicket({ status: "closed" });
        const res = await closeTicket(t.deps, { ticketId: 7, actor: admin });
        expect(res).toEqual({ ok: false, reason: "This ticket is closed." });
        expect(t.order).toEqual(["closeRow"]);
    });

    test("claimed tickets can be closed by the claimer and admins only", async () => {
        const t = setup({ ticket: { claimed_by: "b1" } });
        const res = await closeTicket(t.deps, { ticketId: 7, actor: author });
        expect(res.ok).toBe(false);
        expect(t.order).toEqual([]);
    });

    test("no transcript is built when nothing would use it", async () => {
        const t = setup({ guild: { log_channel_id: null } });
        await closeTicket(t.deps, { ticketId: 7, actor: admin });
        expect(t.order).toEqual(["closeRow", "log:close", "delete:chan"]);
        expect(t.logs[0]).toMatchObject({ transcript: undefined, files: undefined });
    });

    test("attachments over the budget stay as original links; the rest are re-uploaded", async () => {
        const messages = [
            msg("1", [{ id: "a", name: "big one.png", size: 5 * MB }]),
            msg("2", [{ id: "b", name: "huge.zip", size: 4 * MB }]),
            msg("3", [{ id: "c", name: "small.txt", size: 2 * MB }]),
        ];
        const t = setup({ messages });
        await closeTicket(t.deps, { ticketId: 7, actor: admin });
        const log = t.logs[0];
        if (log?.kind !== "close") throw new Error("expected a close log");
        expect(log.files?.map((f) => f.name)).toEqual(["ticket-12.html", "1-big_one.png", "2-small.txt"]);
        const html = new TextDecoder().decode(log.files?.[0]?.data);
        expect(html).toContain('href="attachment://1-big_one.png"');
        expect(html).toContain('href="attachment://2-small.txt"');
        expect(html).toContain('<a href="https://cdn.test/huge.zip#4194304">huge.zip</a> (not saved)');
    });

    test("a failed download is marked not saved", async () => {
        const t = setup({ messages: [msg("1", [{ id: "a", name: "a.png", size: 10 }])], downloadFails: true });
        await closeTicket(t.deps, { ticketId: 7, actor: admin });
        const log = t.logs[0];
        if (log?.kind !== "close") throw new Error("expected a close log");
        expect(log.files).toHaveLength(1);
        expect(new TextDecoder().decode(log.files?.[0]?.data)).toContain("(not saved)");
    });

    test("a transcript failure does not stop the close", async () => {
        const t = setup();
        t.deps.fetchMessages = async () => Promise.reject(new Error("boom"));
        const res = await closeTicket(t.deps, { ticketId: 7, actor: admin });
        expect(res.ok).toBe(true);
        expect(t.logs[0]).toMatchObject({ transcript: undefined });
        expect(t.order).toContain("delete:chan");
    });
});

describe("markChannelDeleted", () => {
    test("closes an open ticket with reason Channel deleted, logs it and skips the transcript", async () => {
        const t = setup();
        const closed = await markChannelDeleted(t.deps, "chan");
        expect(closed?.status).toBe("closed");
        expect(t.state.ticket).toMatchObject({ closed_by: null, close_reason: "Channel deleted" });
        expect(t.logs[0]).toMatchObject({ kind: "close", closedBy: null, reason: "Channel deleted" });
        expect(t.order).toEqual(["closeRow", "log:close"]);
        expect(t.events[0]).toMatchObject({ kind: "close", actorId: null });
    });

    test("ignores unknown channels and tickets that are already closed", async () => {
        const t = setup();
        expect(await markChannelDeleted(t.deps, "other")).toBeNull();
        const done = setup({ ticket: { status: "closed" } });
        expect(await markChannelDeleted(done.deps, "chan")).toBeNull();
        expect(done.order).toEqual([]);
    });
});
