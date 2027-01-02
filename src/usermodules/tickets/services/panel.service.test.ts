import { describe, expect, test } from "bun:test";
import { PermissionFlagsBits as P } from "discord.js";
import { settings } from "../settings";
import type { PanelEntryRow, PanelRow, TypeRow } from "../types";
import { panelStatus, visibleEntries } from "../views/panel.render";
import { type PanelDeps, PublishError, panelService } from "./panel.service";

const type = (id: number, over: Partial<TypeRow> = {}): TypeRow => ({
    id,
    guild_id: "g",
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

const GOOD = P.ViewChannel | P.SendMessages | P.EmbedLinks;

function setup(opts: { types?: TypeRow[]; perms?: bigint | null; editResult?: "ok" | "gone" } = {}) {
    const panels = new Map<number, PanelRow>();
    const entries: PanelEntryRow[] = [];
    const calls: string[] = [];
    let nextId = 1;
    let nextMsg = 1;
    const types = opts.types ?? [type(1), type(2)];
    const deps: PanelDeps = {
        store: {
            async getPanel(id) {
                return panels.get(id) ?? null;
            },
            async listPanels(guildId) {
                return [...panels.values()].filter((p) => p.guild_id === guildId);
            },
            async countPanels(guildId) {
                return [...panels.values()].filter((p) => p.guild_id === guildId).length;
            },
            async insertPanel(guildId, name, data = {}) {
                const row: PanelRow = {
                    id: nextId++,
                    guild_id: guildId,
                    name,
                    layout: data.layout ?? "classic",
                    title: data.title ?? null,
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
                };
                panels.set(row.id, row);
                return row;
            },
            async updatePanel(id, patch) {
                const current = panels.get(id);
                if (!current) return null;
                const next = { ...current, ...patch } as PanelRow;
                panels.set(id, next);
                return next;
            },
            async deletePanel(id) {
                return panels.delete(id);
            },
            async duplicatePanel(id, name) {
                const source = panels.get(id);
                if (!source) return null;
                const copy: PanelRow = { ...source, id: nextId++, name, channel_id: null, message_id: null, posted_message: null };
                panels.set(copy.id, copy);
                for (const e of entries.filter((x) => x.panel_id === id)) entries.push({ ...e, panel_id: copy.id });
                return copy;
            },
            async listEntries(panelId) {
                return entries.filter((e) => e.panel_id === panelId);
            },
            async addEntry(panelId, typeId) {
                const e: PanelEntryRow = {
                    panel_id: panelId,
                    type_id: typeId,
                    position: entries.filter((x) => x.panel_id === panelId).length,
                    label: null,
                    emoji: null,
                    style: null,
                    group_key: null,
                };
                entries.push(e);
                return e;
            },
            async listPanelsForType(typeId) {
                const ids = new Set(entries.filter((e) => e.type_id === typeId).map((e) => e.panel_id));
                return [...panels.values()].filter((p) => ids.has(p.id));
            },
        },
        async listTypes() {
            return types;
        },
        async send(channelId, payload) {
            const id = `m${nextMsg++}`;
            calls.push(`send:${channelId}:${id}:${payload.flags}`);
            return id;
        },
        async edit(channelId, messageId) {
            calls.push(`edit:${channelId}:${messageId}`);
            return opts.editResult ?? "ok";
        },
        async exists() {
            return opts.editResult !== "gone";
        },
        async remove(channelId, messageId) {
            calls.push(`remove:${channelId}:${messageId}`);
        },
        async channelPerms() {
            return opts.perms === null ? null : { have: opts.perms ?? GOOD, name: "panels" };
        },
    };
    const service = panelService(deps);
    const add = async (panel: PanelRow, typeId: number) => void (await deps.store.addEntry(panel.id, typeId));
    return { service, deps, panels, entries, calls, add };
}

const mk = async (s: ReturnType<typeof setup>, over: Partial<PanelRow> = {}) => {
    const r = await s.service.createPanel("g", "Support");
    if (!r.ok) throw new Error("create failed");
    if (Object.keys(over).length) Object.assign(s.panels.get(r.panel.id) as PanelRow, over);
    return s.panels.get(r.panel.id) as PanelRow;
};

describe("createPanel / duplicatePanel", () => {
    test("creates a panel", async () => {
        const s = setup();
        const r = await s.service.createPanel("g", "A");
        expect(r.ok && r.panel.name).toBe("A");
    });

    test("refuses past maxPanels", async () => {
        const s = setup();
        for (let i = 0; i < settings.maxPanels; i++) await s.service.createPanel("g", `P${i}`);
        const r = await s.service.createPanel("g", "extra");
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toContain(String(settings.maxPanels));
    });

    test("duplicates with entries, unposted, and respects the cap", async () => {
        const s = setup();
        const p = await mk(s, { channel_id: "c", message_id: "m" });
        await s.add(p, 1);
        const r = await s.service.duplicatePanel(p.id);
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.panel.name).toBe("Support (copy)");
            expect(r.panel.message_id).toBeNull();
            expect(s.entries.filter((e) => e.panel_id === r.panel.id)).toHaveLength(1);
        }
        expect((await s.service.duplicatePanel(999)).ok).toBe(false);
        for (let i = s.panels.size; i < settings.maxPanels; i++) await s.service.createPanel("g", `P${i}`);
        expect((await s.service.duplicatePanel(p.id)).ok).toBe(false);
    });
});

describe("deletePanel", () => {
    test("removes the posted message and the row", async () => {
        const s = setup();
        const p = await mk(s, { channel_id: "c", message_id: "m" });
        expect(await s.service.deletePanel(p.id)).toBe(true);
        expect(s.calls).toEqual(["remove:c:m"]);
        expect(s.panels.size).toBe(0);
    });

    test("deletes the row even when the message removal fails", async () => {
        const s = setup();
        const p = await mk(s, { channel_id: "c", message_id: "m" });
        s.deps.remove = async () => {
            throw new Error("boom");
        };
        expect(await s.service.deletePanel(p.id)).toBe(true);
        expect(s.panels.size).toBe(0);
        expect(await s.service.deletePanel(p.id)).toBe(false);
    });
});

describe("publishPanel", () => {
    test("posts with the V2 flag and stores the ids", async () => {
        const s = setup();
        const p = await mk(s);
        await s.add(p, 1);
        const r = await s.service.publishPanel(p.id, "c1");
        expect(r.ok).toBe(true);
        expect(s.calls[0]).toBe(`send:c1:m1:${1 << 15}`);
        expect(s.panels.get(p.id)).toMatchObject({ channel_id: "c1", message_id: "m1" });
    });

    test("refuses a panel without visible types", async () => {
        const s = setup({ types: [type(1, { enabled: false })] });
        const p = await mk(s);
        await s.add(p, 1);
        const r = await s.service.publishPanel(p.id, "c1");
        expect(r.ok).toBe(false);
        expect(s.calls).toEqual([]);
    });

    test("refuses over capacity with a suggestion", async () => {
        const many = Array.from({ length: 12 }, (_, i) => type(i + 1));
        const s = setup({ types: many });
        const p = await mk(s, { layout: "inline", dividers: true });
        for (const t of many) await s.add(p, t.id);
        const r = await s.service.publishPanel(p.id, "c1");
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.suggest).toBe("select");
            expect(r.reason.length).toBeGreaterThan(0);
        }
        expect(s.calls).toEqual([]);
    });

    test("names the missing channel permissions", async () => {
        const s = setup({ perms: P.ViewChannel });
        const p = await mk(s);
        await s.add(p, 1);
        const r = await s.service.publishPanel(p.id, "c1");
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toBe("I need **Send Messages** and **Embed Links** in **#panels** to post panels.");
    });

    test("refuses an unknown channel and a Discord failure", async () => {
        const s = setup({ perms: null });
        const p = await mk(s);
        await s.add(p, 1);
        expect((await s.service.publishPanel(p.id, "c1")).ok).toBe(false);
        const t = setup();
        const q = await mk(t);
        await t.add(q, 1);
        t.deps.send = async () => {
            throw new PublishError("I can't post in that channel.");
        };
        const r = await t.service.publishPanel(q.id, "c1");
        expect(r).toEqual({ ok: false, reason: "I can't post in that channel." });
        expect(t.panels.get(q.id)?.message_id).toBeNull();
    });

    test("edits in place in the same channel, reposts when the message is gone", async () => {
        const s = setup();
        const p = await mk(s, { channel_id: "c1", message_id: "old" });
        await s.add(p, 1);
        await s.service.publishPanel(p.id, "c1");
        expect(s.calls).toEqual(["edit:c1:old"]);

        const g = setup({ editResult: "gone" });
        const q = await mk(g, { channel_id: "c1", message_id: "old" });
        await g.add(q, 1);
        const r = await g.service.publishPanel(q.id, "c1");
        expect(r.ok).toBe(true);
        expect(g.panels.get(q.id)?.message_id).toBe("m1");
    });
});

describe("updatePanel", () => {
    test("edits in place", async () => {
        const s = setup();
        const p = await mk(s, { channel_id: "c1", message_id: "m" });
        await s.add(p, 1);
        expect((await s.service.updatePanel(p.id)).ok).toBe(true);
        expect(s.calls).toEqual(["edit:c1:m"]);
    });

    test("returns gone when the message is missing", async () => {
        const s = setup({ editResult: "gone" });
        const p = await mk(s, { channel_id: "c1", message_id: "m" });
        await s.add(p, 1);
        const r = await s.service.updatePanel(p.id);
        expect(r).toMatchObject({ ok: false, gone: true });
    });

    test("refuses an unposted panel", async () => {
        const s = setup();
        const p = await mk(s);
        expect((await s.service.updatePanel(p.id)).ok).toBe(false);
        expect((await s.service.updatePanel(404)).ok).toBe(false);
    });
});

describe("movePanel", () => {
    test("posts in the new channel, then deletes the old message", async () => {
        const s = setup();
        const p = await mk(s, { channel_id: "c1", message_id: "old" });
        await s.add(p, 1);
        const r = await s.service.movePanel(p.id, "c2");
        expect(r.ok).toBe(true);
        expect(s.calls.map((c) => c.split(":").slice(0, 2).join(":"))).toEqual(["send:c2", "remove:c1"]);
        expect(s.panels.get(p.id)).toMatchObject({ channel_id: "c2", message_id: "m1" });
    });

    test("keeps the old message when the new post is refused", async () => {
        const s = setup({ perms: 0n });
        const p = await mk(s, { channel_id: "c1", message_id: "old" });
        await s.add(p, 1);
        expect((await s.service.movePanel(p.id, "c2")).ok).toBe(false);
        expect(s.calls).toEqual([]);
        expect(s.panels.get(p.id)?.message_id).toBe("old");
    });
});

describe("setLayout", () => {
    test("keeps content and reports capacity", async () => {
        const s = setup();
        const p = await mk(s, { title: "Hello" });
        await s.add(p, 1);
        await s.add(p, 2);
        const ok = await s.service.setLayout(p.id, "select");
        expect(ok.ok && ok.capacity).toEqual({ ok: true });
        expect(ok.ok && ok.panel.title).toBe("Hello");
        const bad = await s.service.setLayout(p.id, "single");
        expect(bad.ok && bad.capacity.ok).toBe(false);
        expect((await s.service.setLayout(404, "classic")).ok).toBe(false);
    });
});

describe("refresh", () => {
    test("edits every posted panel showing the type and skips the others", async () => {
        const s = setup();
        const a = await mk(s, { channel_id: "c1", message_id: "ma" });
        const b = await mk(s, { channel_id: "c1", message_id: "mb" });
        const c = await mk(s);
        const d = await mk(s, { channel_id: "c1", message_id: "md" });
        await s.add(a, 1);
        await s.add(b, 1);
        await s.add(c, 1);
        await s.add(d, 2);
        await s.service.refreshPanelsForType("g", 1);
        expect(s.calls.sort()).toEqual(["edit:c1:ma", "edit:c1:mb"]);
    });

    test("never throws and keeps going after a failure", async () => {
        const s = setup();
        const a = await mk(s, { channel_id: "c1", message_id: "ma" });
        const b = await mk(s, { channel_id: "c1", message_id: "mb" });
        await s.add(a, 1);
        await s.add(b, 1);
        s.deps.edit = async (_c, m) => {
            s.calls.push(`edit:${m}`);
            if (m === "ma") throw new Error("boom");
            return "ok";
        };
        await s.service.refreshPanelsForType("g", 1);
        expect(s.calls).toEqual(["edit:ma", "edit:mb"]);
        s.deps.store.listPanelsForType = async () => {
            throw new Error("db down");
        };
        await s.service.refreshPanelsForType("g", 1);
        s.deps.store.listPanels = async () => {
            throw new Error("db down");
        };
        await s.service.refreshGuildPanels("g");
    });

    test("a panel with nothing to show is edited to the empty line, single layout included", async () => {
        const s = setup({ types: [type(1, { enabled: false })] });
        const single = await mk(s, { channel_id: "c1", message_id: "ms", layout: "single" });
        const classic = await mk(s, { channel_id: "c1", message_id: "mc" });
        await s.add(single, 1);
        await s.add(classic, 1);
        const bodies: string[] = [];
        s.deps.edit = async (_c, m, payload) => {
            bodies.push(`${m}:${JSON.stringify(payload.components)}`);
            return "ok";
        };
        await s.service.refreshGuildPanels("g");
        expect(bodies).toHaveLength(2);
        for (const body of bodies) expect(body).toContain("No ticket types are open right now.");
    });

    test("refreshGuildPanels edits every posted panel of the guild", async () => {
        const s = setup();
        const a = await mk(s, { channel_id: "c1", message_id: "ma" });
        await mk(s);
        await s.add(a, 1);
        await s.service.refreshGuildPanels("g");
        expect(s.calls).toEqual(["edit:c1:ma"]);
    });
});

describe("onePanelPerType", () => {
    test("creates and posts one single panel per enabled type", async () => {
        const s = setup({ types: [type(1, { name: "Bugs" }), type(2, { enabled: false }), type(3, { name: "Help" })] });
        const r = await s.service.onePanelPerType("g", "c1");
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.panels.map((p) => [p.name, p.layout, p.channel_id])).toEqual([
                ["Bugs", "single", "c1"],
                ["Help", "single", "c1"],
            ]);
            expect(r.failed).toEqual([]);
        }
        expect(s.calls.filter((c) => c.startsWith("send"))).toHaveLength(2);
    });

    test("refuses when no type is enabled, the cap would be passed or the channel is unusable", async () => {
        expect((await setup({ types: [] }).service.onePanelPerType("g", "c1")).ok).toBe(false);
        const full = setup();
        for (let i = 0; i < settings.maxPanels - 1; i++) await full.service.createPanel("g", `P${i}`);
        expect((await full.service.onePanelPerType("g", "c1")).ok).toBe(false);
        const noPerms = setup({ perms: P.ViewChannel });
        const r = await noPerms.service.onePanelPerType("g", "c1");
        expect(r.ok).toBe(false);
        expect(noPerms.panels.size).toBe(0);
    });

    test("reports a type that failed and leaves no orphan panel", async () => {
        const s = setup({ types: [type(1, { name: "Bugs" }), type(2, { name: "Help" })] });
        let n = 0;
        s.deps.send = async () => {
            if (n++ === 0) throw new PublishError("I can't post in that channel.");
            return "m9";
        };
        const r = await s.service.onePanelPerType("g", "c1");
        expect(r.ok && r.failed).toEqual([{ typeName: "Bugs", reason: "I can't post in that channel." }]);
        expect(r.ok && r.panels.map((p) => p.name)).toEqual(["Help"]);
        expect(s.panels.size).toBe(1);
    });
});

describe("what members see", () => {
    const shown = async (s: ReturnType<typeof setup>, id: number) => {
        const panel = s.panels.get(id) as PanelRow;
        return panelStatus(panel, visibleEntries(await s.deps.store.listEntries(id), await s.deps.listTypes("g")));
    };

    test("publishing, updating and refreshing remember what was posted; an edit doesn't", async () => {
        const s = setup();
        const p = await mk(s);
        await s.add(p, 1);
        expect(await shown(s, p.id)).toBe("unposted");
        await s.service.publishPanel(p.id, "c1");
        expect(await shown(s, p.id)).toBe("posted");
        await s.deps.store.updatePanel(p.id, { title: "New" });
        expect(await shown(s, p.id)).toBe("changed");
        await s.service.updatePanel(p.id);
        expect(await shown(s, p.id)).toBe("posted");
        await s.add(p, 2);
        expect(await shown(s, p.id)).toBe("changed");
        await s.service.refreshGuildPanels("g");
        expect(await shown(s, p.id)).toBe("posted");
    });

    test("an edit Discord didn't take is not remembered as posted", async () => {
        const s = setup({ editResult: "gone" });
        const p = await mk(s, { channel_id: "c1", message_id: "m" });
        await s.add(p, 1);
        await s.service.updatePanel(p.id);
        await s.service.refreshGuildPanels("g");
        expect(s.panels.get(p.id)?.posted_message).toBeNull();
        expect(await s.service.messageGone(p.id)).toBe(true);
    });

    test("a panel posted before this was kept counts as changed", async () => {
        const s = setup();
        const p = await mk(s, { channel_id: "c1", message_id: "m" });
        await s.add(p, 1);
        expect(await shown(s, p.id)).toBe("changed");
        expect(await s.service.messageGone(p.id)).toBe(false);
    });

    test("channelProblem names what is missing, and is null when the bot can post", async () => {
        expect(await setup().service.channelProblem("c1")).toBeNull();
        expect(await setup({ perms: P.ViewChannel }).service.channelProblem("c1")).toContain("**Send Messages**");
    });
});
