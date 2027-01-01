import { expect, test } from "bun:test";
import { type Message, MessageFlags, type ModalSubmitInteraction } from "discord.js";
import { cooldownStore } from "../limits/cooldown-store";
import { buildModal, createDiscordTransport } from "./discord-transport";
import { deliverModal } from "./modal-waits";
import { hasLiveView } from "./orphan-click";
import type { ComponentEvent } from "./view-engine";

/** Just the Message members the transport touches; `edit` records (or 404s, like an ephemeral message would). */
function fakeMessage(opts: { ephemeral?: boolean } = {}) {
    const edits: unknown[] = [];
    const message = {
        id: "m1",
        flags: { has: (f: number) => f === MessageFlags.Ephemeral && (opts.ephemeral ?? false) },
        edit: async (p: unknown) => {
            if (opts.ephemeral) throw new Error("Unknown Message");
            edits.push(p);
        },
    };
    return { message: message as unknown as Message, edits };
}

function seeded() {
    const calls: { message: Message; payload: unknown }[] = [];
    return { calls, editMessage: async (message: Message, payload: unknown) => void calls.push({ message, payload }) };
}

type Fn = (...args: unknown[]) => Promise<unknown>;

function click(overrides: Record<string, Fn> = {}) {
    const calls: string[] = [];
    const rec =
        (name: string): Fn =>
        async () =>
            void calls.push(name);
    const raw = {
        user: { id: "u1" },
        update: rec("update"),
        deferUpdate: rec("deferUpdate"),
        editReply: rec("editReply"),
        reply: rec("reply"),
        followUp: rec("followUp"),
        showModal: rec("showModal"),
        ...overrides,
    };
    const e: ComponentEvent = { kind: "component", customId: "v:1:k", userId: "u1", values: [], raw };
    return { e, calls };
}

const spec = { title: "t", fields: [{ key: "a", label: "A" }] };

test("the message counts as a live View from listen until close", () => {
    const message = {
        id: "m-transport",
        flags: { has: () => false },
        createMessageComponentCollector: () => ({ on: () => {}, stop: () => {} }),
    } as unknown as Message;
    const t = createDiscordTransport(message);
    t.listen(async () => {});
    expect(hasLiveView("m-transport")).toBe(true);
    t.close();
    expect(hasLiveView("m-transport")).toBe(false);
});

test("buildModal: text goes first as a TextDisplay, then each field as a labelled input", () => {
    const json = buildModal({ title: "t", text: "Hello", fields: [{ key: "a", label: "A", value: "1" }] }, "v:1:m").toJSON();
    expect(json.components[0]).toMatchObject({ type: 10, content: "Hello" });
    expect(json.components[1]).toMatchObject({ type: 18, label: "A", component: { custom_id: "a", value: "1" } });
});

test("buildModal: without text, fields stay plain action-row inputs", () => {
    const json = buildModal(spec, "v:1:m").toJSON();
    expect(json.components).toHaveLength(1);
    expect(json.components[0]).toMatchObject({ type: 1, components: [{ custom_id: "a", label: "A" }] });
});

test("ephemeral View, no clicks yet: render(null) (e.g. expiry) goes through the seeded editor", async () => {
    const { message } = fakeMessage({ ephemeral: true });
    const editor = seeded();
    const t = createDiscordTransport(message, { editMessage: editor.editMessage });
    await t.render(null, { content: "expired" });
    expect(editor.calls).toEqual([{ message, payload: { content: "expired" } }]);
});

test("ephemeral View, first click gets a notify then a redraw: the redraw uses the seeded editor, not message.edit", async () => {
    const { message } = fakeMessage({ ephemeral: true });
    const editor = seeded();
    const t = createDiscordTransport(message, { editMessage: editor.editMessage });
    const { e, calls } = click();
    await t.notify(e, "invalid");
    await t.render(e, { content: "again" });
    expect(calls).toEqual(["reply"]);
    expect(editor.calls).toHaveLength(1);
});

test("ephemeral View: a newer click token that edits the message wins over the seeded editor", async () => {
    const { message } = fakeMessage({ ephemeral: true });
    const editor = seeded();
    const t = createDiscordTransport(message, { editMessage: editor.editMessage });
    const first = click();
    await t.render(first.e, { content: "a" });
    await t.render(null, { content: "b" });
    expect(first.calls).toEqual(["update", "editReply"]);
    expect(editor.calls).toHaveLength(0);
});

test("non-ephemeral View: render(null) edits the message itself (no token expiry)", async () => {
    const { message, edits } = fakeMessage();
    const editor = seeded();
    const t = createDiscordTransport(message, { editMessage: editor.editMessage });
    await t.render(null, { content: "x" });
    expect(edits).toEqual([{ content: "x" }]);
    expect(editor.calls).toHaveLength(0);
});

test("modal: a showModal failure rejects (the engine logs it) and the click still gets acknowledged", async () => {
    const { message } = fakeMessage();
    const t = createDiscordTransport(message);
    const { e, calls } = click({
        showModal: async () => {
            throw new Error("Invalid Form Body");
        },
    });
    await expect(t.modal(e, spec, "v:1:modal:1", 1_000)).rejects.toThrow("Invalid Form Body");
    expect(calls).toEqual(["deferUpdate"]);
});

test("modal: an invalid spec rejects before showing anything, and the click still gets acknowledged", async () => {
    const { message } = fakeMessage();
    const t = createDiscordTransport(message);
    const { e, calls } = click();
    await expect(t.modal(e, { title: "t", fields: [{ key: "a", label: "A", maxLength: 0 }] }, "v:1:modal:1", 1_000)).rejects.toThrow();
    expect(calls).toEqual(["deferUpdate"]);
});

test("modal: nobody submits in time: resolves null, and the late submit has no taker", async () => {
    const { message } = fakeMessage();
    const t = createDiscordTransport(message);
    expect(await t.modal(click().e, spec, "v:1:modal:1", 1)).toBeNull();
    expect(deliverModal(submitOf("u1"))).toBe(false);
});

test("acknowledge and component notify reject on a Discord error while open, and are swallowed after close", async () => {
    const { message } = fakeMessage();
    const t = createDiscordTransport(message);
    const failing = () =>
        click({
            deferUpdate: async () => {
                throw new Error("Unknown interaction");
            },
            reply: async () => {
                throw new Error("Unknown interaction");
            },
        }).e;
    await expect(t.acknowledge(failing())).rejects.toThrow("Unknown interaction");
    await expect(t.notify(failing(), "x")).rejects.toThrow("Unknown interaction");
    t.close();
    await t.acknowledge(failing());
    await t.notify(failing(), "x");
});

// ─── Checkpoint fix wave ────────────────────────────────────────────────────

const submitOf = (userId: string) =>
    ({ customId: "v:1:modal:1", user: { id: userId }, fields: { getTextInputValue: () => "typed" } }) as unknown as ModalSubmitInteraction;

test("modal: the submit of whoever opened it resolves with the values; someone else's doesn't", async () => {
    const { message } = fakeMessage();
    const t = createDiscordTransport(message);
    const result = t.modal(click().e, spec, "v:1:modal:1", 60_000);
    await new Promise((r) => setImmediate(r));
    expect(deliverModal(submitOf("u2"))).toBe(false);
    expect(deliverModal(submitOf("u1"))).toBe(true);
    expect((await result)?.values).toEqual({ a: "typed" });
});

test("I3. modal: an interaction that can't show one (a modal submit) rejects instead of resolving null, and still gets answered", async () => {
    const { message } = fakeMessage();
    const t = createDiscordTransport(message);
    const { e, calls } = click({ showModal: undefined as unknown as Fn });
    delete (e.raw as { showModal?: unknown }).showModal;
    await expect(t.modal(e, spec, "v:1:modal:1", 1_000)).rejects.toThrow(/modal/);
    expect(calls).toEqual(["deferUpdate"]);
});

test("I2. modal: aborting the signal or closing the transport ends the wait, and the submit has no taker", async () => {
    for (const how of ["abort", "close"]) {
        const t = createDiscordTransport(fakeMessage().message);
        const controller = new AbortController();
        const result = t.modal(click().e, spec, "v:1:modal:1", 60_000, controller.signal);
        await new Promise((r) => setImmediate(r));
        if (how === "abort") controller.abort();
        else t.close();
        expect(await result).toBeNull();
        expect(deliverModal(submitOf("u1"))).toBe(false);
    }
});

test("a View ignores the clicks over the general limit: the router answers those", async () => {
    cooldownStore.clear();
    let collect: (i: unknown) => void = () => {};
    const message = {
        id: "m-flood",
        flags: { has: () => false },
        createMessageComponentCollector: () => ({
            on: (_: string, fn: typeof collect) => {
                collect = fn;
            },
            stop: () => {},
        }),
    } as unknown as Message;
    const t = createDiscordTransport(message);
    let seen = 0;
    t.listen(async () => void seen++);
    for (let i = 0; i < 20; i++) collect({ user: { id: "flooder" }, customId: "v:1:k", isAnySelectMenu: () => false });
    t.close();
    cooldownStore.clear();
    expect(seen).toBe(15);
});
