import { expect, test } from "bun:test";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import type { PanelEntryRow, PanelGroup, PanelRow, TypeRow } from "../types";
import { panelJson, visibleEntries } from "./panel.render";
import { type PanelManagerDeps, panelManagerView } from "./panel-manager.view";

const OWNER = "owner";

/** Every node of the message as plain JSON, depth-first. */
function nodes(payload: ViewPayload): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    const walk = (node: unknown) => {
        if (node === null || typeof node !== "object") return;
        const json = typeof (node as { toJSON?: unknown }).toJSON === "function" ? (node as { toJSON(): unknown }).toJSON() : node;
        if (Array.isArray(json)) {
            for (const child of json) walk(child);
            return;
        }
        const obj = json as Record<string, unknown>;
        if (typeof obj.type === "number") out.push(obj);
        walk(obj.components);
        walk(obj.accessory);
    };
    walk(payload.components);
    return out;
}

const text = (p: ViewPayload) =>
    nodes(p)
        .map((n) => (typeof n.content === "string" ? n.content : ""))
        .join("\n");
const last = (t: ReturnType<typeof setup>) => t.fake.notifies.at(-1)?.content;
const has = (p: ViewPayload, key: string) => nodes(p).some((n) => typeof n.custom_id === "string" && n.custom_id.endsWith(`:${key}`));

const panel = (id: number, over: Partial<PanelRow> = {}): PanelRow => ({
    id,
    guild_id: "g1",
    name: `Panel ${id}`,
    layout: "classic",
    title: null,
    body: null,
    banner_url: null,
    thumbnail_url: null,
    color: null,
    footer: null,
    dividers: false,
    groups: [],
    channel_id: null,
    message_id: null,
    posted_message: null,
    created_at: new Date(0),
    ...over,
});

const type = (id: number, over: Partial<TypeRow> = {}): TypeRow => ({
    id,
    guild_id: "g1",
    position: id,
    name: `Type ${id}`,
    emoji: null,
    description: null,
    color: null,
    enabled: true,
    staff_role_ids: [],
    category_id: null,
    author_perms: null,
    questions: [],
    confirm_open: true,
    welcome_message: null,
    mention_mode: "staff",
    mention_role_ids: [],
    ...over,
});

const entry = (panelId: number, typeId: number, over: Partial<PanelEntryRow> = {}): PanelEntryRow => ({
    panel_id: panelId,
    type_id: typeId,
    position: typeId,
    label: null,
    emoji: null,
    style: null,
    group_key: null,
    ...over,
});

function setup(seed: { panels?: PanelRow[]; types?: TypeRow[]; entries?: PanelEntryRow[] } = {}) {
    const db = { panels: seed.panels ?? [], types: seed.types ?? [], entries: seed.entries ?? [] };
    const calls: string[] = [];
    const actor = { ticketAdmin: true, administrator: true, canSee: (_id: string) => true, mentionEveryone: true };
    let nextId = 100;
    const gone = new Set<string>();
    /** Panels whose message someone deleted. */
    const deleted = new Set<number>();
    const deps: PanelManagerDeps = {
        guildId: "g1",
        who: async () => actor,
        exists: { channel: (id) => !gone.has(id), role: (id) => !gone.has(id) },
        listTypes: async () => db.types,
        store: {
            listPanels: async () => db.panels,
            updatePanel: async (id, patch) => {
                db.panels = db.panels.map((p) => (p.id === id ? { ...p, ...patch } : p));
                return db.panels.find((p) => p.id === id) ?? null;
            },
            listGuildEntries: async () => [...db.entries].sort((a, b) => a.position - b.position),
            addEntry: async (panelId, typeId) => {
                const row = entry(panelId, typeId, { position: db.entries.length + 10 });
                db.entries.push(row);
                return row;
            },
            updateEntry: async (panelId, typeId, patch) => {
                db.entries = db.entries.map((e) => (e.panel_id === panelId && e.type_id === typeId ? { ...e, ...patch } : e));
                return db.entries.find((e) => e.panel_id === panelId && e.type_id === typeId) ?? null;
            },
            removeEntry: async (panelId, typeId) => {
                db.entries = db.entries.filter((e) => !(e.panel_id === panelId && e.type_id === typeId));
                return true;
            },
            moveEntry: async (_panelId, typeId, step) => {
                calls.push(`move ${typeId} ${step}`);
                return true;
            },
        },
        service: {
            messageGone: async (id) => deleted.has(id),
            channelProblem: async (channelId) => (channelId === "bad" ? "I can't post in that channel." : null),
            createPanel: async (guildId, name) => {
                const row = panel(nextId++, { name, guild_id: guildId });
                db.panels.push(row);
                return { ok: true, panel: row };
            },
            duplicatePanel: async (id) => {
                const row = panel(nextId++, { name: "Copy" });
                db.panels.push(row);
                calls.push(`duplicate ${id}`);
                return { ok: true, panel: row };
            },
            deletePanel: async (id) => {
                calls.push(`delete ${id}`);
                db.panels = db.panels.filter((p) => p.id !== id);
                return true;
            },
            updatePanel: async (id) => {
                calls.push(`update ${id}`);
                return { ok: false, gone: true, reason: "The panel message was deleted. Repost it to bring it back." };
            },
            publishPanel: async (id, channelId) => {
                calls.push(`publish ${id} ${channelId}`);
                if (channelId === "bad") return { ok: false, reason: "I can't post in that channel." };
                db.panels = db.panels.map((p) => (p.id === id ? { ...p, channel_id: channelId, message_id: "m1" } : p));
                return { ok: true, panel: db.panels.find((p) => p.id === id) as PanelRow };
            },
            movePanel: async (id, channelId) => {
                calls.push(`move-panel ${id} ${channelId}`);
                return { ok: true, panel: db.panels.find((p) => p.id === id) as PanelRow };
            },
            setLayout: async (id, layout) => {
                calls.push(`layout ${layout}`);
                db.panels = db.panels.map((p) => (p.id === id ? { ...p, layout } : p));
                return { ok: true, panel: db.panels.find((p) => p.id === id) as PanelRow, capacity: { ok: true } };
            },
            onePanelPerType: async (_guildId, channelId) => ({
                ok: true,
                panels: [panel(500, { name: "Type 1" })],
                failed: [{ typeName: "Type 2", reason: `Nope in ${channelId}.` }],
            }),
        },
    };
    const fake = createFakeViewTransport();
    const modal = (values: Record<string, string>) => {
        fake.modalResult = async () => ({ values, ack: fake.modalSubmit(OWNER) });
    };
    return { deps, db, calls, fake, modal, actor, gone, deleted };
}

const start = async (t: ReturnType<typeof setup>) => {
    const done = t.fake.run(panelManagerView(t.deps), undefined, OWNER);
    await t.fake.flush();
    return { done };
};

/** A control behind More options, from the editor or from there. */
async function inMore(t: ReturnType<typeof setup>, key: string, values?: string[]) {
    if (!has(t.fake.lastPayload(), key)) await t.fake.emit(t.fake.click("more", OWNER));
    await t.fake.emit(t.fake.click(key, OWNER, values));
}

test("an empty server shows No panels yet; New panel creates one and opens its editor", async () => {
    const t = setup();
    await start(t);
    expect(text(t.fake.lastPayload())).toContain("No panels yet.");
    t.modal({ name: "Support" });
    await t.fake.emit(t.fake.click("newPanel", OWNER));
    expect(t.db.panels).toHaveLength(1);
    expect(text(t.fake.lastPayload())).toContain("## Support");
    expect(has(t.fake.lastPayload(), "content")).toBe(true);
});

test("the list paginates by settings.listPerPage and Back ends the view", async () => {
    const t = setup({ panels: Array.from({ length: 7 }, (_, i) => panel(i + 1)) });
    const { done } = await start(t);
    expect(text(t.fake.lastPayload())).toContain("Panel 5");
    expect(text(t.fake.lastPayload())).not.toContain("Panel 6");
    await t.fake.emit(t.fake.click("next", OWNER));
    expect(text(t.fake.lastPayload())).toContain("Panel 6");
    await t.fake.emit(t.fake.click("exit", OWNER));
    expect(await done).toBeUndefined();
});

test("content, images and color modals save; a http link is refused", async () => {
    const t = setup({ panels: [panel(1)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));

    t.modal({ title: "Help", body: "Pick one", footer: "Bye" });
    await t.fake.emit(t.fake.click("content", OWNER));
    expect(t.db.panels[0]).toMatchObject({ title: "Help", body: "Pick one", footer: "Bye" });

    t.modal({ banner: "http://x.test/a.png", thumbnail: "" });
    await inMore(t, "images");
    expect(t.db.panels[0]?.banner_url).toBeNull();
    expect(last(t)).toContain("https://");

    t.modal({ banner: "https://x.test/a.png", thumbnail: "" });
    await inMore(t, "images");
    expect(t.db.panels[0]?.banner_url).toBe("https://x.test/a.png");

    t.modal({ color: "#FF0000" });
    await inMore(t, "color");
    expect(t.db.panels[0]?.color).toBe(0xff0000);
    t.modal({ color: "red" });
    await inMore(t, "color");
    expect(t.db.panels[0]?.color).toBe(0xff0000);
});

test("picking a layout that does not fit shows the reason and the suggestion live", async () => {
    const types = Array.from({ length: 14 }, (_, i) => type(i + 1));
    const t = setup({ panels: [panel(1)], types, entries: types.map((ty) => entry(1, ty.id)) });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    await inMore(t, "layout", ["inline"]);
    expect(t.calls).toContain("layout inline");
    const shown = text(t.fake.lastPayload());
    expect(shown).toContain("⚠️ This panel is too big for one message. Try the **Select** layout.");
    expect(shown).not.toContain("·");
    await inMore(t, "layout", ["select"]);
    expect(text(t.fake.lastPayload())).not.toContain("⚠️");
});

test("the editor stays under the 40 component limit, grouped layout included", async () => {
    const groups: PanelGroup[] = [{ key: "g1", title: "A", style: "classic" }];
    const t = setup({ panels: [panel(1, { layout: "grouped", groups, channel_id: "c1", message_id: "m1" })], types: [type(1)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    const json = nodes(t.fake.lastPayload());
    expect(json.length).toBeLessThanOrEqual(40);
});

test("entries: add types from the select, edit, style, move and remove", async () => {
    const t = setup({ panels: [panel(1)], types: [type(1), type(2, { enabled: false })], entries: [entry(1, 1)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    await t.fake.emit(t.fake.click("entries", OWNER));
    await t.fake.emit(t.fake.click("addType", OWNER, ["2", "999"]));
    expect(t.db.entries.map((e) => e.type_id)).toEqual([1, 2]);
    expect(text(t.fake.lastPayload())).toContain("Disabled");

    await t.fake.emit(t.fake.click("entry:0", OWNER));
    t.modal({ label: "Billing", emoji: "💳" });
    await t.fake.emit(t.fake.click("entryEdit", OWNER));
    expect(t.db.entries[0]).toMatchObject({ label: "Billing", emoji: "💳" });
    t.modal({ label: "Billing", emoji: "card" });
    await t.fake.emit(t.fake.click("entryEdit", OWNER));
    expect(last(t)).toContain("emoji");

    await t.fake.emit(t.fake.click("entryStyle", OWNER, ["danger"]));
    expect(t.db.entries[0]?.style).toBe("danger");
    await t.fake.emit(t.fake.click("entryDown", OWNER));
    expect(t.calls).toContain("move 1 1");
    await t.fake.emit(t.fake.click("entryRemove", OWNER));
    expect(t.db.entries.map((e) => e.type_id)).toEqual([2]);
    expect(has(t.fake.lastPayload(), "addType")).toBe(true);
});

test("groups: add, rename, style, assign an entry, remove frees its entries", async () => {
    const t = setup({ panels: [panel(1, { layout: "grouped" })], types: [type(1)], entries: [entry(1, 1)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    await t.fake.emit(t.fake.click("groups", OWNER));
    t.modal({ title: "Billing" });
    await t.fake.emit(t.fake.click("groupAdd", OWNER));
    expect(t.db.panels[0]?.groups).toEqual([{ key: "g1", title: "Billing", style: "classic" }]);

    await t.fake.emit(t.fake.click("group:0", OWNER));
    t.modal({ title: "Money" });
    await t.fake.emit(t.fake.click("groupRename", OWNER));
    await t.fake.emit(t.fake.click("groupStyle", OWNER, ["inline"]));
    expect(t.db.panels[0]?.groups[0]).toMatchObject({ title: "Money", style: "inline" });

    await t.fake.emit(t.fake.click("back", OWNER));
    await t.fake.emit(t.fake.click("back", OWNER));
    await t.fake.emit(t.fake.click("entries", OWNER));
    await t.fake.emit(t.fake.click("entry:0", OWNER));
    await t.fake.emit(t.fake.click("entryGroup", OWNER, ["g1"]));
    expect(t.db.entries[0]?.group_key).toBe("g1");

    await t.fake.emit(t.fake.click("back", OWNER));
    await t.fake.emit(t.fake.click("back", OWNER));
    await t.fake.emit(t.fake.click("groups", OWNER));
    await t.fake.emit(t.fake.click("group:0", OWNER));
    await t.fake.emit(t.fake.click("groupRemove", OWNER));
    expect(t.db.panels[0]?.groups).toEqual([]);
    expect(t.db.entries[0]?.group_key).toBeNull();
});

test("Preview renders the panel with every control disabled; Back returns to the editor", async () => {
    const t = setup({ panels: [panel(1, { title: "Help" })], types: [type(1)], entries: [entry(1, 1)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    await t.fake.emit(t.fake.click("preview", OWNER));
    const buttons = nodes(t.fake.lastPayload()).filter((n) => n.type === 2 && String(n.custom_id).startsWith("tickets:open:"));
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((b) => b.disabled === true)).toBe(true);
    await t.fake.emit(t.fake.click("back", OWNER));
    expect(has(t.fake.lastPayload(), "content")).toBe(true);
});

test("Preview shows the capacity reason when the panel and the Back row would not fit one message", async () => {
    const types = Array.from({ length: 12 }, (_, i) => type(i + 1));
    const t = setup({
        panels: [panel(1, { layout: "inline", footer: "x" })],
        types,
        entries: types.map((ty) => entry(1, ty.id)),
    });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    await t.fake.emit(t.fake.click("preview", OWNER));
    expect(text(t.fake.lastPayload())).toContain("This panel is too big to preview here. You can still post it.");
    expect(has(t.fake.lastPayload(), "back")).toBe(true);
});

test("Publish asks for a channel, shows refusals as is, then Update reports a deleted message and offers Repost", async () => {
    const t = setup({ panels: [panel(1)], types: [type(1)], entries: [entry(1, 1)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    await t.fake.emit(t.fake.click("publish", OWNER));

    const confirmOff = () => nodes(t.fake.lastPayload()).find((n) => String(n.custom_id).endsWith(":confirmChannel"))?.disabled;
    await t.fake.emit(t.fake.click("channel", OWNER, ["bad"]));
    expect(text(t.fake.lastPayload())).toContain("⚠️ I can't post in that channel.");
    expect(confirmOff()).toBe(true);

    await t.fake.emit(t.fake.click("channel", OWNER, ["c1"]));
    await t.fake.emit(t.fake.click("confirmChannel", OWNER));
    expect(t.db.panels[0]).toMatchObject({ channel_id: "c1", message_id: "m1" });
    expect(last(t)).toBe("Posted in <#c1>.");
    expect(has(t.fake.lastPayload(), "update")).toBe(true);

    await t.fake.emit(t.fake.click("update", OWNER));
    expect(last(t)).toContain("deleted");
    expect(has(t.fake.lastPayload(), "repost")).toBe(true);
    await t.fake.emit(t.fake.click("repost", OWNER));
    expect(t.calls).toContain("publish 1 c1");
    expect(has(t.fake.lastPayload(), "update")).toBe(true);
});

test("Move picks a channel and calls the service", async () => {
    const t = setup({ panels: [panel(1, { channel_id: "c1", message_id: "m1" })] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    await inMore(t, "move");
    await t.fake.emit(t.fake.click("channel", OWNER, ["c2"]));
    await t.fake.emit(t.fake.click("confirmChannel", OWNER));
    expect(t.calls).toContain("move-panel 1 c2");
});

test("One panel per type shows the posted and failed lists", async () => {
    const t = setup({ types: [type(1), type(2)] });
    await start(t);
    await t.fake.emit(t.fake.click("onePerType", OWNER));
    await t.fake.emit(t.fake.click("channel", OWNER, ["c9"]));
    await t.fake.emit(t.fake.click("confirmChannel", OWNER));
    const shown = text(t.fake.lastPayload());
    expect(shown).toContain("**Posted:** 1 in <#c9>");
    expect(shown).toContain("**Type 2:** Nope in c9.");
    await t.fake.emit(t.fake.click("back", OWNER));
    expect(text(t.fake.lastPayload())).toContain("Ticket panels");
});

test("Duplicate opens the copy; Delete asks first and removes the panel", async () => {
    const t = setup({ panels: [panel(1)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    await inMore(t, "duplicate");
    expect(text(t.fake.lastPayload())).toContain("## Copy");

    await inMore(t, "delete");
    expect(t.calls).not.toContain("delete 100");
    await t.fake.emit(t.fake.click("yes", OWNER));
    expect(t.calls).toContain("delete 100");
    expect(text(t.fake.lastPayload())).toContain("Ticket panels");
});

test("opened as a child, Back hands the message back", async () => {
    const t = setup({ panels: [panel(1)] });
    const parent = (await import("@/define")).defineView<{ opened: boolean }, void, void>({
        name: "tickets.test-parent",
        initial: () => ({ opened: false }),
        render: (s, kit) => ({
            content: s.opened ? "back at parent" : "parent",
            components: [kit.row(kit.button("go", (b) => b.setLabel("Go")))],
        }),
        on: {
            go: async (c) => {
                await c.open(panelManagerView(t.deps), undefined);
                c.state.opened = true;
            },
        },
    });
    void t.fake.run(parent, undefined, OWNER);
    await t.fake.flush();
    await t.fake.emit(t.fake.click("go", OWNER));
    const labels = nodes(t.fake.lastPayload())
        .filter((n) => n.type === 2)
        .map((n) => n.label);
    expect(labels).toContain("Back");
    await t.fake.emit(t.fake.click("exit", OWNER));
    expect(t.fake.lastPayload()).toMatchObject({ content: "back at parent" });
});

test("losing Ticket Admin stops changes, the delete confirm included", async () => {
    const t = setup({ panels: [panel(1)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    await inMore(t, "delete");
    t.actor.ticketAdmin = false;
    await t.fake.emit(t.fake.click("yes", OWNER));
    expect(t.calls).not.toContain("delete 1");

    const other = setup({ panels: [panel(1)] });
    await start(other);
    other.actor.ticketAdmin = false;
    other.modal({ name: "Late" });
    await other.fake.emit(other.fake.click("newPanel", OWNER));
    expect(other.db.panels).toHaveLength(1);
    expect(last(other)).toBe("Only Ticket Admins can use this.");
});

test("a panel in a deleted channel reads as not posted", async () => {
    const t = setup({ panels: [panel(1, { channel_id: "dead", message_id: "m1" })] });
    t.gone.add("dead");
    await start(t);
    expect(text(t.fake.lastPayload())).toContain("Not posted");
    await t.fake.emit(t.fake.click("open:0", OWNER));
    expect(has(t.fake.lastPayload(), "publish")).toBe(true);
});

test("a refused link opens the form again with what was typed", async () => {
    const t = setup({ panels: [panel(1)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    t.modal({ banner: "http://x.test/a.png", thumbnail: "" });
    await inMore(t, "images");
    await inMore(t, "images");
    expect(t.fake.modals.at(-1)?.spec.fields.map((f) => f.value)).toEqual(["http://x.test/a.png", undefined]);
});

test("a panel isn't posted in a channel the admin can't see", async () => {
    const t = setup({ panels: [panel(1)], types: [type(1)], entries: [entry(1, 1)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    await t.fake.emit(t.fake.click("publish", OWNER));
    await t.fake.emit(t.fake.click("channel", OWNER, ["c1"]));
    t.actor.canSee = () => false;
    await t.fake.emit(t.fake.click("confirmChannel", OWNER));
    expect(t.db.panels[0]?.channel_id).toBeNull();
});

const buttonOf = (p: ViewPayload, key: string) => nodes(p).find((n) => typeof n.custom_id === "string" && n.custom_id.endsWith(`:${key}`));

test("the status says whether members see the saved panel, in the list and in the editor", async () => {
    const posted = panel(1, { channel_id: "c1", message_id: "m1" });
    posted.posted_message = panelJson(posted, visibleEntries([entry(1, 1)], [type(1)]));
    const t = setup({ panels: [posted, panel(2)], types: [type(1)], entries: [entry(1, 1), entry(2, 1)] });
    await start(t);
    expect(text(t.fake.lastPayload())).toContain("- **Panel 1**\n> `✅ Posted` `🎫 1` <#c1>");
    expect(text(t.fake.lastPayload())).toContain("- **Panel 2**\n> `⚪ Not posted` `🎫 1`");

    await t.fake.emit(t.fake.click("open:0", OWNER));
    expect(text(t.fake.lastPayload())).toContain("Members see the latest version.");
    expect(buttonOf(t.fake.lastPayload(), "update")?.disabled).toBe(true);

    t.modal({ title: "New title" });
    await t.fake.emit(t.fake.click("content", OWNER));
    expect(text(t.fake.lastPayload())).toContain("**Status:** `🟡 Changes not posted` <#c1>");
    expect(buttonOf(t.fake.lastPayload(), "update")?.disabled).toBe(false);

    // Putting it back as it was leaves nothing to post.
    t.modal({ title: "" });
    await t.fake.emit(t.fake.click("content", OWNER));
    expect(text(t.fake.lastPayload())).toContain("`✅ Posted`");
});

test("a message someone deleted shows as soon as the panel is opened", async () => {
    const t = setup({ panels: [panel(1, { channel_id: "c1", message_id: "m1" })], types: [type(1)], entries: [entry(1, 1)] });
    t.deleted.add(1);
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    expect(text(t.fake.lastPayload())).toContain("`❌ Message deleted`");
    expect(has(t.fake.lastPayload(), "repost")).toBe(true);
});

test("a panel that doesn't fit can't be posted", async () => {
    const t = setup({ panels: [panel(1, { layout: "single" })], types: [type(1), type(2)], entries: [entry(1, 1), entry(1, 2)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    expect(buttonOf(t.fake.lastPayload(), "publish")?.disabled).toBe(true);
    expect(text(t.fake.lastPayload())).toContain("⚠️");
});

test("Back from Move returns to More options, and from Publish to the panel", async () => {
    const t = setup({ panels: [panel(1, { channel_id: "c1", message_id: "m1" }), panel(2)], types: [type(1)], entries: [entry(2, 1)] });
    await start(t);
    await t.fake.emit(t.fake.click("open:0", OWNER));
    await inMore(t, "move");
    expect(text(t.fake.lastPayload())).toContain("It is in <#c1> now. That message is deleted after the move.");
    await t.fake.emit(t.fake.click("back", OWNER));
    expect(text(t.fake.lastPayload())).toContain("## Panel 1: more options");
    await t.fake.emit(t.fake.click("back", OWNER));
    await t.fake.emit(t.fake.click("back", OWNER));
    await t.fake.emit(t.fake.click("open:1", OWNER));
    await t.fake.emit(t.fake.click("publish", OWNER));
    await t.fake.emit(t.fake.click("back", OWNER));
    expect(has(t.fake.lastPayload(), "publish")).toBe(true);
});

test("every screen stays within Discord's limits at its largest", async () => {
    const types = Array.from({ length: 25 }, (_, i) => type(i + 1, { name: "n".repeat(80), emoji: "<a:wave:123456789012345678>" }));
    const groups: PanelGroup[] = Array.from({ length: 10 }, (_, i) => ({ key: `g${i + 1}`, title: "t".repeat(80), style: "inline" }));
    const big = panel(1, { name: "p".repeat(100), layout: "grouped", groups, channel_id: "c1", message_id: "m1" });
    const entries = types.slice(0, 12).map((ty) => entry(1, ty.id, { group_key: "g1", label: "l".repeat(80) }));
    const t = setup({ panels: [big, ...Array.from({ length: 24 }, (_, i) => panel(i + 2))], types, entries });
    const fits = () => {
        expect(nodes(t.fake.lastPayload()).length).toBeLessThanOrEqual(40);
        expect(text(t.fake.lastPayload()).length).toBeLessThanOrEqual(4000);
    };
    await start(t);
    fits();
    await t.fake.emit(t.fake.click("open:0", OWNER));
    fits();
    for (const path of [["more"], ["entries", "entry:0"], ["groups", "group:0"]]) {
        for (const key of path) {
            await t.fake.emit(t.fake.click(key, OWNER));
            fits();
        }
        for (const _ of path) await t.fake.emit(t.fake.click("back", OWNER));
    }
});
