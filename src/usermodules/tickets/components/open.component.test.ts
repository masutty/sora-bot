import { beforeEach, expect, test } from "bun:test";
import { MessageFlags, TextDisplayBuilder } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { cooldownStore } from "@/core/limits/cooldown-store";
import type { OpenInput, OpenResult } from "../services/ticket.service";
import type { Question, TypeRow } from "../types";
import { confirmComponent, type OpenComponentDeps, openComponent, pickComponent } from "./open.component";

beforeEach(() => cooldownStore.clear());

const question = (label: string, extra: Partial<Question> = {}): Question => ({ label, required: true, long: false, ...extra });
const type = (extra: Partial<TypeRow> = {}) =>
    ({
        id: 3,
        guild_id: "g",
        name: "Billing",
        emoji: null,
        enabled: true,
        confirm_open: false,
        questions: [],
        ...extra,
    }) as unknown as TypeRow;

const text = (arg: unknown) => JSON.stringify((arg as { components: { toJSON(): unknown }[] }).components.map((c) => c.toJSON()));

function setup(
    opts: {
        type?: TypeRow | null;
        result?: OpenResult;
        submit?: boolean;
        panel?: boolean;
        editFails?: boolean;
        updateFails?: boolean;
    } = {},
) {
    const calls: [string, unknown][] = [];
    const opened: OpenInput[] = [];
    const panelComponents = [new TextDisplayBuilder().setContent("PANEL")];
    const deps: OpenComponentDeps = {
        getType: async () => (opts.type === undefined ? type() : opts.type),
        panelMessage: async () => (opts.panel === false ? null : { components: panelComponents, allowedMentions: { parse: [] } }),
        open: async (_c, input) => {
            opened.push(input);
            return opts.result ?? { ok: true, channelId: "chan", ticketId: 1, number: 7 };
        },
        waitForModal: async () => (opts.submit === false ? null : (submit as never)),
    };
    const rec = (name: string) => async (arg?: unknown) => void calls.push([name, arg]);
    const update = (name: string) => async (arg: unknown) => {
        calls.push([name, arg]);
        if (opts.updateFails) throw new Error("Invalid Form Body");
    };
    const submit = {
        customId: "",
        user: { id: "u" },
        guildId: "g",
        fields: { getTextInputValue: (id: string) => (id === "q0" ? " my invoice " : "   ") },
        deferReply: rec("submit.deferReply"),
        editReply: rec("submit.editReply"),
        followUp: rec("submit.followUp"),
        update: update("submit.update"),
        deferUpdate: rec("submit.deferUpdate"),
    };
    const interaction = {
        id: "click1",
        guildId: "g",
        user: { id: "u", username: "una" },
        values: ["3"],
        isButton: () => true,
        isStringSelectMenu: () => true,
        reply: rec("reply"),
        update: update("update"),
        deferUpdate: rec("deferUpdate"),
        deferReply: rec("deferReply"),
        editReply: rec("editReply"),
        followUp: rec("followUp"),
        message: {
            edit: async (arg: unknown) => {
                calls.push(["message.edit", arg]);
                if (opts.editFails) throw new Error("gone");
            },
        },
        showModal: async (m: { custom_id: string }) => {
            submit.customId = m.custom_id;
            calls.push(["showModal", m]);
        },
    };
    return { deps, interaction, calls, opened, panelComponents };
}

const names = (calls: [string, unknown][]) => calls.map(([n]) => n);

test("button without questions defers privately, opens, and edits in the channel link", async () => {
    const { deps, interaction, calls, opened } = setup();
    await openComponent(deps).handle(interaction as never, ["5", "3"], {} as BotClient);
    expect(names(calls)).toEqual(["deferReply", "editReply"]);
    expect(opened).toEqual([{ guildId: "g", member: { id: "u", username: "una" }, typeId: 3, answers: [] }]);
    expect(text(calls[1][1])).toContain("<#chan>");
});

test("button with questions shows a unique modal, then opens with the answers and skips empty optional ones", async () => {
    const t = type({
        name: "B".repeat(60),
        questions: [question("What", { long: true, placeholder: "p" }), question("Other", { required: false })],
    });
    const { deps, interaction, calls, opened } = setup({ type: t });
    await openComponent(deps).handle(interaction as never, ["5", "3"], {} as BotClient);
    expect(names(calls)).toEqual(["showModal", "submit.deferReply", "submit.editReply"]);
    const modal = calls[0][1] as { custom_id: string; title: string; components: { component: { style: number } }[] };
    expect(modal.custom_id).toContain("click1");
    expect(modal.title).toHaveLength(45);
    expect(modal.components[0]?.component.style).toBe(2);
    expect(opened[0]?.answers).toEqual([{ label: "What", value: "my invoice" }]);
});

test("a dismissed modal opens nothing", async () => {
    const { deps, interaction, calls, opened } = setup({ type: type({ questions: [question("What")] }), submit: false });
    await openComponent(deps).handle(interaction as never, ["5", "3"], {} as BotClient);
    expect(names(calls)).toEqual(["showModal"]);
    expect(opened).toEqual([]);
});

test("a refusal from the service is shown as is", async () => {
    const { deps, interaction, calls } = setup({ result: { ok: false, reason: "You already have 1 open ticket: <#x>." } });
    await openComponent(deps).handle(interaction as never, ["5", "3"], {} as BotClient);
    expect(text(calls[1][1])).toContain("You already have 1 open ticket");
});

test("a disabled or deleted type gets a private notice and nothing opens", async () => {
    for (const t of [null, type({ enabled: false })]) {
        const { deps, interaction, calls, opened } = setup({ type: t });
        await openComponent(deps).handle(interaction as never, ["5", "3"], {} as BotClient);
        expect(names(calls)).toEqual(["reply"]);
        const reply = calls[0][1] as { flags: number };
        expect(reply.flags & MessageFlags.Ephemeral).toBeTruthy();
        expect(reply.flags & MessageFlags.IsComponentsV2).toBeTruthy();
        expect(text(reply)).toContain("This ticket type is no longer available.");
        expect(opened).toEqual([]);
    }
});

test("select resets the panel message first, then answers with a private follow-up", async () => {
    const { deps, interaction, calls, panelComponents } = setup();
    await pickComponent(deps).handle(interaction as never, ["5"], {} as BotClient);
    expect(names(calls)).toEqual(["update", "followUp"]);
    expect((calls[0][1] as { components: unknown }).components).toBe(panelComponents);
    expect((calls[1][1] as { flags: number }).flags & MessageFlags.Ephemeral).toBeTruthy();
    expect(text(calls[1][1])).toContain("<#chan>");
});

test("select with a form updates the panel on the modal submit and follows up privately", async () => {
    const { deps, interaction, calls } = setup({ type: type({ questions: [question("What")] }) });
    await pickComponent(deps).handle(interaction as never, ["5"], {} as BotClient);
    expect(names(calls)).toEqual(["showModal", "message.edit", "submit.update", "submit.followUp"]);
});

test("select with a form resets the panel right after the modal opens, even when the modal is dismissed", async () => {
    const { deps, interaction, calls, panelComponents, opened } = setup({ type: type({ questions: [question("What")] }), submit: false });
    await pickComponent(deps).handle(interaction as never, ["5"], {} as BotClient);
    expect(names(calls)).toEqual(["showModal", "message.edit"]);
    expect((calls[1][1] as { components: unknown }).components).toBe(panelComponents);
    expect(opened).toEqual([]);
});

test("a failed panel reset does not stop the ticket from opening", async () => {
    const { deps, interaction, calls, opened } = setup({ type: type({ questions: [question("What")] }), editFails: true });
    await pickComponent(deps).handle(interaction as never, ["5"], {} as BotClient);
    expect(names(calls)).toContain("submit.followUp");
    expect(opened).toHaveLength(1);
});

test("a button with a form does not touch the panel message", async () => {
    const { deps, interaction, calls } = setup({ type: type({ questions: [question("What")] }) });
    await openComponent(deps).handle(interaction as never, ["5", "3"], {} as BotClient);
    expect(names(calls)).not.toContain("message.edit");
});

test("a panel Discord refuses to take back still opens the ticket, with or without a form", async () => {
    for (const questions of [[], [question("What")]]) {
        const { deps, interaction, calls, opened } = setup({ type: type({ questions }), updateFails: true });
        await pickComponent(deps).handle(interaction as never, ["5"], {} as BotClient);
        expect(
            names(calls)
                .slice(-3)
                .map((n) => n.replace("submit.", "")),
        ).toEqual(["update", "deferUpdate", "followUp"]);
        expect(opened).toHaveLength(1);
    }
});

test("the button and the select share one cooldown, and a select over it is still reset", async () => {
    cooldownStore.clear();
    const button = setup();
    for (let i = 0; i < 2; i++) await openComponent(button.deps).handle(button.interaction as never, ["5", "3"], {} as BotClient);
    const select = setup();
    await pickComponent(select.deps).handle(select.interaction as never, ["5"], {} as BotClient);
    expect([button.opened.length, select.opened.length]).toEqual([2, 0]);
    expect(names(select.calls)).toEqual(["update", "followUp"]);
    expect(text(select.calls[1][1])).toContain("You just used this. Try again in");
});

test("a dismissed form costs nothing, and over the limit no form opens", async () => {
    cooldownStore.clear();
    const asks = { type: type({ questions: [question("Invoice")] }) };
    const dismissed = setup({ ...asks, submit: false });
    for (let i = 0; i < 4; i++) await openComponent(dismissed.deps).handle(dismissed.interaction as never, ["5", "3"], {} as BotClient);
    expect(names(dismissed.calls).filter((n) => n === "showModal")).toHaveLength(4);
    const sent = setup(asks);
    for (let i = 0; i < 3; i++) await openComponent(sent.deps).handle(sent.interaction as never, ["5", "3"], {} as BotClient);
    expect(sent.opened).toHaveLength(2);
    expect(names(sent.calls).filter((n) => n === "showModal")).toHaveLength(2);
});

test("with confirmation on, a panel click only asks, privately; the select is reset too", async () => {
    const asks = { type: type({ confirm_open: true, questions: [question("What")] }) };
    const button = setup(asks);
    await openComponent(button.deps).handle(button.interaction as never, ["5", "3"], {} as BotClient);
    expect(names(button.calls)).toEqual(["deferReply", "editReply"]);
    expect(text(button.calls[1][1])).toContain("Do you really want to open this ticket?");
    expect(text(button.calls[1][1])).toContain("tickets:confirm:3:yes");

    const select = setup(asks);
    await pickComponent(select.deps).handle(select.interaction as never, ["5"], {} as BotClient);
    expect(names(select.calls)).toEqual(["update", "followUp"]);
    expect((select.calls[1][1] as { flags: number }).flags & MessageFlags.Ephemeral).toBeTruthy();
    expect([...button.opened, ...select.opened]).toEqual([]);
});

test("asking costs nothing, so the cooldown still allows two tickets", async () => {
    const t = setup({ type: type({ confirm_open: true }) });
    for (let i = 0; i < 5; i++) await openComponent(t.deps).handle(t.interaction as never, ["5", "3"], {} as BotClient);
    for (let i = 0; i < 3; i++) await confirmComponent(t.deps).handle(t.interaction as never, ["3", "yes"], {} as BotClient);
    expect(t.opened).toHaveLength(2);
    expect(text(t.calls.at(-1)?.[1])).toContain("You just used this.");
});

test("Open ticket replaces the question before the ticket opens, then shows the link", async () => {
    const { deps, interaction, calls, opened } = setup({ type: type({ confirm_open: true }) });
    await confirmComponent(deps).handle(interaction as never, ["3", "yes"], {} as BotClient);
    expect(names(calls)).toEqual(["update", "editReply"]);
    expect(text(calls[0][1])).not.toContain("tickets:confirm");
    expect(text(calls[1][1])).toContain("<#chan>");
    expect(opened).toHaveLength(1);
});

test("with a form, it opens after the confirmation, and a dismissed one leaves the question there", async () => {
    const asks = { type: type({ confirm_open: true, questions: [question("What")] }) };
    const sent = setup(asks);
    await confirmComponent(sent.deps).handle(sent.interaction as never, ["3", "yes"], {} as BotClient);
    expect(names(sent.calls)).toEqual(["showModal", "submit.update", "submit.editReply"]);
    expect(sent.opened[0]?.answers).toEqual([{ label: "What", value: "my invoice" }]);

    const dismissed = setup({ ...asks, submit: false });
    await confirmComponent(dismissed.deps).handle(dismissed.interaction as never, ["3", "yes"], {} as BotClient);
    expect(names(dismissed.calls)).toEqual(["showModal"]);
});

test("Cancel opens nothing, and a type disabled meanwhile is refused in place", async () => {
    const no = setup({ type: type({ confirm_open: true }) });
    await confirmComponent(no.deps).handle(no.interaction as never, ["3", "no"], {} as BotClient);
    expect(text(no.calls[0][1])).toContain("No ticket was opened.");
    const off = setup({ type: type({ confirm_open: true, enabled: false }) });
    await confirmComponent(off.deps).handle(off.interaction as never, ["3", "yes"], {} as BotClient);
    expect(names(off.calls)).toEqual(["update"]);
    expect(text(off.calls[0][1])).toContain("no longer available");
    expect([...no.opened, ...off.opened]).toEqual([]);
});
