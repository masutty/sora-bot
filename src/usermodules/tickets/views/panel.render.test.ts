import { describe, expect, test } from "bun:test";
import { openCustomId, pickCustomId } from "../constants/ids.constants";
import type { PanelEntryRow, PanelRow, TypeRow } from "../types";
import { buildPanelPayload, capacity, EMPTY_PANEL_TEXT, measure, type VisibleEntry, visibleEntries } from "./panel.render";

const panel = (over: Partial<PanelRow> = {}): PanelRow => ({
    id: 7,
    guild_id: "1",
    name: "Support",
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
    guild_id: "1",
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

const entry = (typeId: number, over: Partial<PanelEntryRow> = {}): PanelEntryRow => ({
    panel_id: 7,
    type_id: typeId,
    position: typeId,
    label: null,
    emoji: null,
    style: null,
    group_key: null,
    ...over,
});

const visible = (n: number, over: Partial<VisibleEntry> = {}): VisibleEntry[] =>
    Array.from({ length: n }, (_, i) => ({
        typeId: i + 1,
        label: `Type ${i + 1}`,
        emoji: null,
        style: "primary" as const,
        description: null,
        groupKey: null,
        ...over,
    }));

const json = (p: PanelRow, v: VisibleEntry[]) => buildPanelPayload(p, v).components.map((c) => c.toJSON());
// biome-ignore lint/suspicious/noExplicitAny: walking raw component JSON
const find = (node: any, type: number, out: any[] = []): any[] => {
    if (Array.isArray(node)) for (const n of node) find(n, type, out);
    else if (node && typeof node === "object") {
        if (node.type === type) out.push(node);
        for (const v of Object.values(node)) find(v, type, out);
    }
    return out;
};
const BUTTON = 2;
const SELECT = 3;
const SECTION = 9;
const TEXT = 10;
const SEPARATOR = 14;
const GALLERY = 12;
const ROW = 1;

describe("visibleEntries", () => {
    test("drops disabled and missing types, orders by position, applies overrides", () => {
        const types = [type(1, { emoji: "🛠️", description: "Help" }), type(2, { enabled: false }), type(3)];
        const entries = [
            entry(3, { position: 0 }),
            entry(1, { position: 2, label: "Custom", emoji: "<:x:123456789012345678>", style: "danger" }),
            entry(2),
            entry(9),
        ];
        const out = visibleEntries(entries, types);
        expect(out.map((e) => e.typeId)).toEqual([3, 1]);
        expect(out[1]).toMatchObject({ label: "Custom", emoji: "<:x:123456789012345678>", style: "danger", description: "Help" });
        expect(out[0]).toMatchObject({ label: "Type 3", emoji: null, style: "primary" });
    });

    test("falls back to the type emoji", () => {
        expect(visibleEntries([entry(1)], [type(1, { emoji: "🛠️" })])[0]?.emoji).toBe("🛠️");
    });
});

describe("layouts", () => {
    test("no visible type gives one line and no components to click", () => {
        const [c] = json(panel(), []);
        expect(c).toMatchObject({ type: TEXT, content: EMPTY_PANEL_TEXT });
        expect(find(c, BUTTON)).toHaveLength(0);
        expect(find(c, SELECT)).toHaveLength(0);
    });

    test("classic: header, list text, buttons in rows of 5", () => {
        const v = visible(7, { emoji: "🛠️", description: "Help" });
        const c = json(panel({ title: "Hello", body: "Pick one" }), v);
        const texts = find(c, TEXT).map((t) => t.content);
        expect(texts[0]).toBe("## Hello\nPick one");
        expect(texts[1]).toContain("🛠️ **Type 1** - Help");
        expect(find(c, ROW).map((r) => r.components.length)).toEqual([5, 2]);
        expect(find(c, BUTTON)[0]).toMatchObject({ custom_id: openCustomId(7, 1), label: "Type 1", style: 1, emoji: { name: "🛠️" } });
    });

    test("classic: custom emoji and button style", () => {
        const c = json(panel(), visible(1, { emoji: "<a:wave:123456789012345678>", style: "danger" }));
        expect(find(c, BUTTON)[0]).toMatchObject({ style: 4, emoji: { name: "wave", id: "123456789012345678", animated: true } });
    });

    test("inline: one section per type with an Open accessory", () => {
        const c = json(panel({ layout: "inline" }), visible(3, { description: "d" }));
        const sections = find(c, SECTION);
        expect(sections).toHaveLength(3);
        expect(sections[1].accessory).toMatchObject({ type: BUTTON, label: "Open", custom_id: openCustomId(7, 2) });
        expect(find(c, SEPARATOR)).toHaveLength(0);
    });

    test("inline: dividers go between rows", () => {
        const c = json(panel({ layout: "inline", dividers: true }), visible(3));
        expect(find(c, SEPARATOR).length).toBeGreaterThanOrEqual(3);
    });

    test("select: one select, value = typeId, no buttons", () => {
        const c = json(panel({ layout: "select" }), visible(3, { emoji: "🛠️", description: "d" }));
        const [select] = find(c, SELECT);
        expect(select.custom_id).toBe(pickCustomId(7));
        expect(select.options.map((o: { value: string }) => o.value)).toEqual(["1", "2", "3"]);
        expect(select.options[0]).toMatchObject({ label: "Type 1", description: "d", emoji: { name: "🛠️" } });
        expect(find(c, BUTTON)).toHaveLength(0);
    });

    test("single: exactly one button", () => {
        const c = json(panel({ layout: "single" }), visible(1));
        expect(find(c, BUTTON)).toHaveLength(1);
    });

    test("compact: title and buttons only", () => {
        const c = json(panel({ layout: "compact" }), visible(6));
        expect(find(c, BUTTON)).toHaveLength(6);
        expect(find(c, TEXT)).toHaveLength(1);
    });

    test("grouped: group titles, large dividers, ungrouped last in Other", () => {
        const v = visible(4);
        v[0] = { ...v[0], groupKey: "a" } as VisibleEntry;
        v[1] = { ...v[1], groupKey: "b" } as VisibleEntry;
        v[2] = { ...v[2], groupKey: "gone" } as VisibleEntry;
        const groups = [
            { key: "a", title: "Alpha", style: "classic" as const },
            { key: "b", title: "Beta", style: "inline" as const },
            { key: "empty", title: "Empty", style: "classic" as const },
        ];
        const c = json(panel({ layout: "grouped", groups }), v);
        const texts = find(c, TEXT).map((t) => t.content as string);
        expect(texts.filter((t) => t.startsWith("###"))).toEqual(["### Alpha", "### Beta", "### Other"]);
        expect(find(c, SEPARATOR).filter((s) => s.spacing === 2)).toHaveLength(2);
        expect(find(c, SECTION)).toHaveLength(1);
        expect(find(c, BUTTON)).toHaveLength(4);
    });

    test("grouped: no heading for ungrouped entries when no group is shown", () => {
        const c = json(panel({ layout: "grouped" }), visible(2));
        expect(find(c, TEXT).some((t) => t.content.startsWith("###"))).toBe(false);
    });

    test("banner, thumbnail, color and footer", () => {
        const p = panel({
            banner_url: "https://x.test/b.png",
            thumbnail_url: "https://x.test/t.png",
            color: 0xff0000,
            footer: "Bye",
            layout: "compact",
        });
        const [c] = json(p, visible(1));
        expect(c).toMatchObject({ accent_color: 0xff0000 });
        // biome-ignore lint/suspicious/noExplicitAny: raw JSON
        const kids = (c as any).components;
        expect(kids[0].type).toBe(GALLERY);
        expect(kids[1].type).toBe(SECTION);
        expect(kids[1].accessory.media.url).toBe("https://x.test/t.png");
        expect(kids.at(-1).content).toBe("-# Bye");
    });

    test("dividers option adds a divider under the header", () => {
        expect(find(json(panel({ dividers: true }), visible(2)), SEPARATOR)).toHaveLength(1);
        expect(find(json(panel(), visible(2)), SEPARATOR)).toHaveLength(0);
    });
});

describe("capacity", () => {
    test("measure counts nested components and text", () => {
        const m = measure(json(panel({ layout: "compact" }), visible(6)));
        // container + text + 2 rows + 6 buttons
        expect(m.components).toBe(10);
    });

    test("classic with 25 buttons fits (1 + 1 + 1 + 5 rows + 25 = 33)", () => {
        expect(capacity(panel(), visible(25))).toEqual({ ok: true });
    });

    test("classic overflows at 40 components and suggests select", () => {
        const r = capacity(panel(), visible(26));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.suggest).toBe("split");
        const extras = panel({ banner_url: "https://x.test/b.png", thumbnail_url: "https://x.test/t.png", footer: "f", dividers: true });
        expect(capacity(extras, visible(25))).toEqual({ ok: true });
        const groups = [1, 2, 3, 4, 5].map((k) => ({ key: `g${k}`, title: `G${k}`, style: "classic" as const }));
        const grouped = visible(25).map((e, i) => ({ ...e, groupKey: `g${(i % 5) + 1}` }));
        expect(capacity(panel({ layout: "grouped", groups }), grouped)).toMatchObject({ ok: false, suggest: "select" });
    });

    test("inline overflows early and suggests select when <= 25 types", () => {
        const p = panel({ layout: "inline" });
        expect(capacity(p, visible(12)).ok).toBe(true);
        const r = capacity(p, visible(13));
        expect(r).toMatchObject({ ok: false, suggest: "select" });
    });

    test("above 25 types nothing fits one message: suggest split", () => {
        expect(capacity(panel({ layout: "compact" }), visible(26))).toMatchObject({ ok: false, suggest: "split" });
        expect(capacity(panel({ layout: "inline" }), visible(30))).toMatchObject({ ok: false, suggest: "split" });
    });

    test("select holds 25 options, not 26", () => {
        expect(capacity(panel({ layout: "select" }), visible(25))).toEqual({ ok: true });
        expect(capacity(panel({ layout: "select" }), visible(26))).toMatchObject({ ok: false, suggest: "split" });
    });

    test("single needs exactly one type", () => {
        const p = panel({ layout: "single" });
        expect(capacity(p, visible(1))).toEqual({ ok: true });
        expect(capacity(p, visible(0))).toMatchObject({ ok: false, suggest: "classic" });
        expect(capacity(p, visible(2))).toMatchObject({ ok: false, suggest: "classic" });
        expect(capacity(p, visible(30))).toMatchObject({ ok: false, suggest: "split" });
    });

    test("text over 4000 characters is refused", () => {
        const r = capacity(panel({ body: "x".repeat(4000) }), visible(3));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toContain("characters");
        const many = capacity(panel({ layout: "inline", body: "x".repeat(3900) }), visible(12, { description: "y".repeat(100) }));
        expect(many.ok).toBe(false);
        if (!many.ok) expect(many.reason).toContain("characters");
    });

    test("no visible types is fine for a non-single layout", () => {
        expect(capacity(panel(), [])).toEqual({ ok: true });
    });
});
