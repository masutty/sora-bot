import { expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import type { ActionService } from "../services/ticket-actions.service";
import type { GuildRow, TicketRow, TypeRow } from "../types";
import { type TicketActionsDeps, ticketActionsComponent } from "./ticket-actions.component";

const NOW = 1_000_000;
const guild = {
    guild_id: "g",
    admin_role_ids: ["admin"],
    staff_role_ids: ["staff"],
    author_can_close: true,
    log_events: [],
    log_channel_id: null,
} as unknown as GuildRow;
const typeA = { id: 1, guild_id: "g", name: "Billing", enabled: true, staff_role_ids: [] } as unknown as TypeRow;
const typeB = { id: 2, guild_id: "g", name: "Bugs", enabled: true, staff_role_ids: [] } as unknown as TypeRow;
const ticketRow = (extra: Partial<TicketRow> = {}) =>
    ({
        id: 9,
        guild_id: "g",
        number: 4,
        status: "open",
        author_id: "auth",
        claimed_by: null,
        type_id: 1,
        type_name: "Billing",
        priority: "normal",
        ...extra,
    }) as TicketRow;

const text = (arg: unknown) => JSON.stringify((arg as { components: { toJSON(): unknown }[] }).components.map((c) => c.toJSON()));

interface Opts {
    ticket?: TicketRow;
    roles?: string[];
    age?: number;
    refuse?: string;
    values?: string[];
    select?: "user" | "string" | "button";
    /** Roles at the time the form is submitted. */
    rolesAfter?: string[];
}

async function click(action: string, opts: Opts = {}, arg?: string) {
    const calls: [string, unknown][] = [];
    const service: ActionService = new Proxy({} as ActionService, {
        get: (_t, name: string) => async (input: unknown) => {
            calls.push([`service.${name}`, input]);
            if (opts.refuse) return { ok: false, reason: opts.refuse };
            return { ok: true, ticket: ticketRow(), unclaimedId: null };
        },
    });
    const deps: TicketActionsDeps = {
        now: () => NOW,
        load: async () => ({ ticket: opts.ticket ?? ticketRow(), guild, type: typeA }),
        listTypes: async () => [typeA, typeB],
        service: () => service,
        waitForModal: async () => submit as never,
    };
    const rec = (name: string) => async (arg?: unknown) => void calls.push([name, arg]);
    const kind = opts.select ?? "button";
    const submit = {
        customId: "",
        user: { id: "me" },
        member: { roles: opts.rolesAfter ?? opts.roles ?? [] },
        fields: { getTextInputValue: () => " too slow " },
        deferReply: rec("submit.deferReply"),
        editReply: rec("submit.editReply"),
    };
    const interaction = {
        id: "click1",
        guildId: "g",
        user: { id: "me" },
        member: { roles: opts.roles ?? [] },
        memberPermissions: { has: () => false },
        message: { createdTimestamp: NOW - (opts.age ?? 0) },
        values: opts.values ?? [],
        isButton: () => kind === "button",
        isUserSelectMenu: () => kind === "user",
        isStringSelectMenu: () => kind === "string",
        reply: rec("reply"),
        update: rec("update"),
        deferUpdate: rec("deferUpdate"),
        editReply: rec("editReply"),
        followUp: rec("followUp"),
        showModal: async (m: { custom_id: string }) => {
            submit.customId = m.custom_id;
            calls.push(["showModal", m]);
        },
    };
    await ticketActionsComponent(deps).handle(
        interaction as never,
        arg === undefined ? ["9", action] : ["9", action, arg],
        {} as BotClient,
    );
    return calls;
}

const names = (calls: [string, unknown][]) => calls.map(([n]) => n);

test("claim acknowledges and stays quiet on success", async () => {
    const calls = await click("claim", { roles: ["staff"] });
    expect(names(calls)).toEqual(["deferUpdate", "service.claim"]);
});

test("a refused claim shows the service reason privately", async () => {
    const calls = await click("claim", { roles: ["staff"], refuse: "<@x> claimed this ticket first. Use Take over if you want it." });
    expect(names(calls)).toEqual(["deferUpdate", "service.claim", "followUp"]);
    const reply = calls[2][1] as { flags: number };
    expect(reply.flags).toBe(MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral);
    expect(text(reply)).toContain("claimed this ticket first");
});

test("take over asks first, showing the current claimer, then runs on confirm with that claimer", async () => {
    const ticket = ticketRow({ claimed_by: "old" });
    const ask = await click("takeover", { roles: ["staff"], ticket });
    expect(names(ask)).toEqual(["reply"]);
    expect(text(ask[0][1])).toContain("Currently handled by <@old>.");
    expect(text(ask[0][1])).toContain("tickets:act:9:takeover-yes:old");

    const yes = await click("takeover-yes", { roles: ["staff"], ticket }, "old");
    expect(names(yes)).toEqual(["deferUpdate", "service.takeover", "editReply"]);
    expect((yes[1][1] as { expectedClaimer: string }).expectedClaimer).toBe("old");
});

test("an old take over confirm only says it expired", async () => {
    const calls = await click("takeover-yes", { roles: ["staff"], age: 10 * 60_000 }, "old");
    expect(names(calls)).toEqual(["update"]);
});

test("take over by a non-staff member is refused before the confirm", async () => {
    const calls = await click("takeover", { ticket: ticketRow({ claimed_by: "old" }) });
    expect(names(calls)).toEqual(["reply"]);
    expect(text(calls[0][1])).toContain("Only staff");
});

test("close asks to confirm, closes on confirm, and cancel changes nothing", async () => {
    const ask = await click("close", { roles: ["staff"] });
    expect(names(ask)).toEqual(["reply"]);
    expect(text(ask[0][1])).toContain("tickets:act:9:close-yes");

    const yes = await click("close-yes", { roles: ["staff"] });
    expect(names(yes)).toEqual(["deferUpdate", "service.close", "editReply"]);

    const cancel = await click("cancel");
    expect(names(cancel)).toEqual(["update"]);
});

test("close by someone who may not close is refused with the reason", async () => {
    const calls = await click("close", { ticket: ticketRow({ claimed_by: "other" }), roles: ["staff"] });
    expect(names(calls)).toEqual(["reply"]);
    expect(text(calls[0][1])).toContain("claimed by <@other>");
});

test("close with reason asks in a modal and closes with the typed reason", async () => {
    const calls = await click("reason", { roles: ["staff"] });
    expect(names(calls)).toEqual(["showModal", "submit.deferReply", "service.close", "submit.editReply"]);
    expect((calls[0][1] as { custom_id: string }).custom_id).toContain("click1");
    expect((calls[2][1] as { reason: string }).reason).toBe("too slow");
});

test("close with reason passes on the roles the member has when they submit", async () => {
    const calls = await click("reason", { roles: ["staff"], rolesAfter: [] });
    expect((calls[2][1] as { actor: { roleIds: string[] } }).actor.roleIds).toEqual([]);
});

test("both ways to close say what happens to the channel", async () => {
    const warning = "This channel is deleted for good. No transcript is saved.";
    expect(text((await click("close", { roles: ["staff"] }))[0][1])).toContain(warning);
    expect(JSON.stringify((await click("reason", { roles: ["staff"] }))[0][1])).toContain(warning);
});

test("manage opens a menu for staff and is refused for non-staff", async () => {
    const menu = await click("manage", { roles: ["staff"] });
    expect(names(menu)).toEqual(["reply"]);
    const json = text(menu[0][1]);
    expect(json).toContain("tickets:act:9:add");
    expect(json).toContain("tickets:act:9:remove");
    expect(json).toContain("tickets:act:9:priority");
    expect(json).toContain("tickets:act:9:transfer");
    expect(json).toContain('"value":"2"');
    expect(json).not.toContain('"value":"1"');

    const refused = await click("manage");
    expect(names(refused)).toEqual(["reply"]);
    expect(text(refused[0][1])).toContain("Only staff of this ticket type can manage it.");
});

test("a manage select runs the service and re-renders the menu with the result", async () => {
    const calls = await click("add", { roles: ["staff"], select: "user", values: ["u7"] });
    expect(names(calls)).toEqual(["deferUpdate", "service.addMember", "editReply"]);
    expect(text(calls[2][1])).toContain("Added <@u7>.");

    const priority = await click("priority", { roles: ["staff"], select: "string", values: ["high"] });
    expect((priority[1][1] as { priority: string }).priority).toBe("high");
});
