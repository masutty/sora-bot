import { expect, test } from "bun:test";
import { createFakeViewTransport, type GuildCommandContext, type ViewDefinition } from "@/define";
import type { ActionService } from "../services/ticket-actions.service";
import { type GuildRow, type TicketRow, TicketsError, type TypeRow } from "../types";
import { buildTicketOptions, runTicket, type TicketCommandDeps } from "./ticket.command";

const guildRow = (over: Partial<GuildRow> = {}) =>
    ({
        guild_id: "g1",
        admin_role_ids: ["admin"],
        staff_role_ids: ["staff"],
        author_can_close: true,
        log_channel_id: "log",
        log_events: ["close"],
        ...over,
    }) as unknown as GuildRow;
const ticketRow = (over: Partial<TicketRow> = {}) =>
    ({
        id: 9,
        guild_id: "g1",
        number: 4,
        status: "open",
        author_id: "author",
        claimed_by: null,
        type_id: 1,
        type_name: "Billing",
        ...over,
    }) as TicketRow;
const typeRow = (id: number, over: Partial<TypeRow> = {}) =>
    ({ id, guild_id: "g1", name: `Type ${id}`, enabled: true, staff_role_ids: [], ...over }) as unknown as TypeRow;

interface Opts {
    sub: string | null;
    roles?: string[];
    administrator?: boolean;
    ticket?: TicketRow | null;
    types?: TypeRow[];
    args?: Record<string, string>;
    user?: string | null;
    /** A server with nothing set opens the setup from settings. */
    empty?: boolean;
}

function setup(opts: Opts) {
    const calls: string[] = [];
    const log: { name: string; input: unknown }[] = [];
    const replies: { payload: unknown; opts: unknown }[] = [];
    const opened: unknown[] = [];
    const ok = (name: string) => async (input: unknown) => {
        log.push({ name, input });
        return { ok: true, ticket: { type_name: "Type 2" }, unclaimedId: null, finish: async () => void calls.push(`finish:${name}`) };
    };
    const service = {
        claim: ok("claim"),
        unclaim: ok("unclaim"),
        takeover: ok("takeover"),
        close: ok("close"),
        addMember: ok("add"),
        removeMember: ok("remove"),
        setPriority: ok("priority"),
        transfer: ok("transfer"),
    } as unknown as ActionService;
    const deps: TicketCommandDeps = {
        ticketByChannel: async () => (opts.ticket === undefined ? ticketRow() : opts.ticket),
        getGuild: async () => guildRow(),
        getType: async (id) => typeRow(id),
        listTypes: async () => opts.types ?? [typeRow(1), typeRow(2), typeRow(3, { enabled: false })],
        service,
        openSetup: async () => void calls.push("setup"),
        openSettings: async () => void calls.push("settings"),
        isSetUp: async () => !opts.empty,
    };
    const args = opts.args ?? {};
    const roles = opts.roles ?? [];
    const ctx = {
        client: {},
        guild: { id: "g1" },
        user: { id: "actor" },
        member: { roles: { cache: new Map(roles.map((r) => [r, true])) }, permissions: { has: () => opts.administrator ?? false } },
        args: {
            getSubcommand: () => opts.sub,
            getString: (n: string) => args[n] ?? null,
            getUser: async () => (opts.user === null ? null : { id: opts.user ?? "target" }),
        },
        raw: { kind: "prefix", message: { channelId: "c1" } },
        defer: async () => void calls.push("defer"),
        reply: async (payload: unknown, o: unknown) => void replies.push({ payload, opts: o }),
        open: async (...x: unknown[]) => void opened.push(x),
        replyUsage: async () => void calls.push("usage"),
    } as unknown as GuildCommandContext;
    return { ctx, deps, calls, log, replies, opened };
}

const text = (payload: unknown) => JSON.stringify((payload as { components: { toJSON(): unknown }[] }).components.map((c) => c.toJSON()));

test("/ticket has every subcommand and no default member permissions", () => {
    const json = buildTicketOptions().setName("ticket").setDescription("t").toJSON();
    expect(json.options?.map((o) => o.name)).toEqual([
        "setup",
        "settings",
        "add",
        "remove",
        "claim",
        "unclaim",
        "takeover",
        "close",
        "transfer",
    ]);
    expect(json.default_member_permissions).toBeUndefined();
});

for (const sub of ["setup", "settings"]) {
    test(`${sub} is refused for a member who is not a Ticket Admin`, async () => {
        const t = setup({ sub, roles: ["staff"] });
        const err = await runTicket(t.ctx, t.deps).catch((e) => e);
        expect(err).toBeInstanceOf(TicketsError);
        expect(err.message).toBe("Only Ticket Admins can use this.");
        expect(t.calls).toEqual([]);
    });
    test(`${sub} opens for an admin role and for Administrator`, async () => {
        const a = setup({ sub, roles: ["admin"] });
        await runTicket(a.ctx, a.deps);
        const b = setup({ sub, administrator: true });
        await runTicket(b.ctx, b.deps);
        expect(a.calls).toEqual(["defer", sub]);
        expect(b.calls).toEqual(["defer", sub]);
    });
}

for (const sub of ["add", "remove", "claim", "unclaim", "takeover", "close", "transfer"]) {
    test(`${sub} outside a ticket channel is refused`, async () => {
        const t = setup({ sub, ticket: null, roles: ["staff"] });
        await expect(runTicket(t.ctx, t.deps)).rejects.toThrow("Use this inside a ticket channel.");
        if (sub === "close") return;
        const closed = setup({ sub, ticket: ticketRow({ status: "closed" as never }), roles: ["staff"] });
        await expect(runTicket(closed.ctx, closed.deps)).rejects.toThrow("Use this inside a ticket channel.");
        expect(t.log).toEqual([]);
    });
}

test("add and remove call the service with the chosen member and answer privately", async () => {
    const t = setup({ sub: "add", roles: ["staff"] });
    await runTicket(t.ctx, t.deps);
    expect(t.log).toEqual([{ name: "add", input: { ticketId: 9, actor: expect.anything(), userId: "target" } }]);
    expect(text(t.replies[0]?.payload)).toContain("Added <@target>.");
    expect(t.replies[0]?.opts).toEqual({ ephemeral: true });

    const r = setup({ sub: "remove", roles: ["staff"] });
    await runTicket(r.ctx, r.deps);
    expect(r.log[0]?.name).toBe("remove");
    expect(text(r.replies[0]?.payload)).toContain("Removed <@target>.");
});

test("a service refusal is shown as is", async () => {
    const t = setup({ sub: "claim", roles: ["staff"] });
    t.deps.service.claim = async () => ({ ok: false, reason: "Already claimed." });
    await runTicket(t.ctx, t.deps);
    expect(text(t.replies[0]?.payload)).toContain("Already claimed.");
});

test("claim and unclaim answer with one private line", async () => {
    const c = setup({ sub: "claim", roles: ["staff"] });
    await runTicket(c.ctx, c.deps);
    expect(text(c.replies[0]?.payload)).toContain("You claimed this ticket.");
    const u = setup({ sub: "unclaim", roles: ["staff"] });
    await runTicket(u.ctx, u.deps);
    expect(text(u.replies[0]?.payload)).toContain("You released this ticket.");
});

test("takeover asks for a confirm and does nothing for an unclaimed ticket", async () => {
    const t = setup({ sub: "takeover", roles: ["staff"], ticket: ticketRow({ claimed_by: "other" }) });
    await runTicket(t.ctx, t.deps);
    expect(t.opened).toHaveLength(1);
    expect(t.log).toEqual([]);
    const unclaimed = setup({ sub: "takeover", roles: ["staff"] });
    await expect(runTicket(unclaimed.ctx, unclaimed.deps)).rejects.toBeInstanceOf(TicketsError);
    expect(unclaimed.opened).toEqual([]);
});

test("close without a reason asks for a confirm, with a reason it closes directly", async () => {
    const ask = setup({ sub: "close", roles: ["staff"] });
    await runTicket(ask.ctx, ask.deps);
    expect(ask.opened).toHaveLength(1);
    expect(ask.log).toEqual([]);

    const direct = setup({ sub: "close", roles: ["staff"], args: { reason: " done " } });
    await runTicket(direct.ctx, direct.deps);
    expect(direct.opened).toEqual([]);
    expect(direct.log).toEqual([{ name: "close", input: { ticketId: 9, actor: expect.anything(), reason: "done", deferDelete: true } }]);
    expect(text(direct.replies[0]?.payload)).toContain("Ticket #4 closed.");
});

test("the close confirm is red and says what happens to the channel and the transcript", async () => {
    const t = setup({ sub: "close", roles: ["staff"] });
    await runTicket(t.ctx, t.deps);
    const fake = createFakeViewTransport();
    void fake.run((t.opened[0] as unknown[])[0] as ViewDefinition<unknown, unknown, undefined>, undefined);
    await fake.flush();
    const json = text(fake.lastPayload());
    expect(json).toContain("This channel is deleted for good. The transcript goes to the log channel.");
    expect(json).toMatch(/"label":"Close","style":4|"style":4[^}]*"label":"Close"/);
});

test("closing a closed ticket whose channel is still there reaches the service", async () => {
    const t = setup({ sub: "close", roles: ["staff"], args: { reason: "x" }, ticket: ticketRow({ status: "closed" }) });
    await runTicket(t.ctx, t.deps);
    expect(t.log).toHaveLength(1);
});

test("close with a reason deletes the channel after the answer", async () => {
    const t = setup({ sub: "close", roles: ["staff"], args: { reason: "done" } });
    t.ctx.reply = async () => {
        t.calls.push("reply");
        return undefined as never;
    };
    await runTicket(t.ctx, t.deps);
    expect(t.calls).toEqual(["defer", "reply", "finish:close"]);
});

test("setup and settings work by slash and by prefix", async () => {
    const { default: command } = await import("./ticket.command");
    expect(command.subcommandModes).toBeUndefined();
    expect(command.modes).toBeUndefined();
});

test("settings opens the setup when the server has nothing set", async () => {
    const t = setup({ sub: "settings", administrator: true, empty: true });
    await runTicket(t.ctx, t.deps);
    expect(t.calls).toEqual(["defer", "setup"]);
});

test("close with a reason survives a failed reply after the channel is gone", async () => {
    const t = setup({ sub: "close", roles: ["staff"], args: { reason: "done" } });
    t.ctx.reply = async () => {
        throw new Error("Unknown Channel");
    };
    await runTicket(t.ctx, t.deps);
    expect(t.log).toHaveLength(1);
});

test("close without a reason is refused before the confirm when the member cannot close", async () => {
    const t = setup({ sub: "close", roles: [] });
    await expect(runTicket(t.ctx, t.deps)).rejects.toBeInstanceOf(TicketsError);
    expect(t.opened).toEqual([]);
});

test("transfer opens the select and refuses when no other type is enabled", async () => {
    const t = setup({ sub: "transfer", roles: ["staff"] });
    await runTicket(t.ctx, t.deps);
    expect(t.opened).toHaveLength(1);
    const alone = setup({ sub: "transfer", roles: ["staff"], types: [typeRow(1), typeRow(3, { enabled: false })] });
    await expect(runTicket(alone.ctx, alone.deps)).rejects.toThrow("no other ticket type");
    expect(alone.opened).toEqual([]);
});
