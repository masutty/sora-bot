import { describe, expect, test } from "bun:test";
import { PermissionFlagsBits as P } from "discord.js";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { defaultGuild } from "../repository/guilds.repository";
import type { PanelService } from "../services/panel.service";
import { defaultPanel } from "../services/setup.service";
import { settings } from "../settings";
import type { GuildRow, PanelRow, TypeRow } from "../types";
import { type SetupDeps, setupView } from "./setup.view";

const OWNER = "owner";

function nodes(payload: ViewPayload): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    const walk = (node: unknown) => {
        if (node === null || typeof node !== "object") return;
        const json = typeof (node as { toJSON?: unknown }).toJSON === "function" ? (node as { toJSON(): unknown }).toJSON() : node;
        if (Array.isArray(json)) return void json.forEach(walk);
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
const byKey = (p: ViewPayload, key: string) => nodes(p).find((n) => typeof n.custom_id === "string" && n.custom_id.endsWith(`:${key}`));

const panel = (id: number, over: Partial<PanelRow> = {}) =>
    ({ id, guild_id: "g1", name: "Support", channel_id: null, message_id: null, ...over }) as PanelRow;
const posted = (id: number, channel: string, over: Partial<PanelRow> = {}) =>
    panel(id, { channel_id: channel, message_id: `m${id}`, ...over });

interface Opts {
    guild?: Partial<GuildRow>;
    panels?: PanelRow[];
    types?: TypeRow[];
    entries?: Record<number, number[]>;
    have?: bigint;
    publishFails?: string;
    /** Channels and roles deleted in Discord. */
    gone?: string[];
}

async function open(opts: Opts = {}, fromSettings = false) {
    let guild: GuildRow = { ...defaultGuild("g1"), ...opts.guild };
    const types = [...(opts.types ?? [])];
    let panels = [...(opts.panels ?? [])];
    const entries: Record<number, number[]> = { ...opts.entries };
    const actor = { ticketAdmin: true, administrator: true, mentionEveryone: true, canSee: (_id: string) => true };
    const writes: unknown[] = [];
    const calls: string[] = [];
    let made = 0;
    const gone = new Set(opts.gone);

    const service = {
        createPanel: async (guildId: string, name: string) => {
            const row = panel(100 + panels.length, { guild_id: guildId, name });
            panels.push(row);
            calls.push(`createPanel ${name}`);
            return { ok: true as const, panel: row };
        },
        publishPanel: async (id: number, channelId: string) => {
            calls.push(`publish ${id} ${channelId}`);
            if (opts.publishFails) return { ok: false as const, reason: opts.publishFails };
            const row = { ...(panels.find((p) => p.id === id) as PanelRow), channel_id: channelId, message_id: "msg" };
            panels = panels.map((p) => (p.id === id ? row : p));
            return { ok: true as const, panel: row };
        },
    } as unknown as PanelService;

    const deps: SetupDeps = {
        guildId: "g1",
        who: async () => actor,
        exists: { channel: (id) => !gone.has(id), role: (id) => !gone.has(id) },
        getGuild: async () => guild,
        upsertGuild: async (_g, patch) => {
            writes.push(patch);
            guild = { ...guild, ...(patch as Partial<GuildRow>) };
            return guild;
        },
        listTypes: async () => types,
        insertType: async (_g, data) => {
            const row = { id: types.length + 1, guild_id: "g1", enabled: true, staff_role_ids: [], category_id: null, ...data };
            types.push({ mention_mode: "staff", mention_role_ids: [], ...row } as unknown as TypeRow);
            calls.push(`insertType ${data.name}`);
            return types.at(-1) as TypeRow;
        },
        listPanels: async () => panels,
        listEntries: async (id) => entries[id] ?? [],
        addEntry: async (panelId, typeId) => {
            entries[panelId] = [...(entries[panelId] ?? []), typeId];
        },
        panels: service,
        probe: {
            botId: "bot",
            channelPerms: async (id) => ({ have: opts.have ?? P.Administrator, name: id }),
            guildPerms: async () => ({ have: opts.have ?? P.Administrator, name: "Guild" }),
            roles: (ids) => ids.map((id) => ({ id, mentionable: false })),
        },
        resyncRoles: async () => void calls.push("resync"),
        createCategory: async () => {
            made++;
            calls.push("createCategory");
            return "newcat";
        },
        createPanelChannel: async () => {
            made++;
            calls.push("createPanelChannel");
            return "newchan";
        },
        createStaffRole: async () => {
            made++;
            return "newrole";
        },
        createLogChannel: async (roleIds) => {
            made++;
            calls.push(`createLog ${roleIds.join(",")}`);
            return "newlog";
        },
        openSettings: async () => void calls.push("openSettings"),
    };

    const fake = createFakeViewTransport();
    const done = fake.run(setupView(deps), { fromSettings }, OWNER);
    await fake.flush();
    const click = (key: string, values?: string[]) => fake.emit(fake.click(key, OWNER, values));
    return {
        fake,
        done,
        click,
        deps,
        actor,
        writes,
        calls,
        gone,
        entries,
        guild: () => guild,
        panels: () => panels,
        types: () => types,
        made: () => made,
        shown: () => text(fake.lastPayload()),
    };
}

describe("ticket setup", () => {
    test("creating each thing saves step by step, then seeds the type and posts the panel", async () => {
        const t = await open();
        expect(t.shown()).toContain("**Setup** 1 of 3");
        expect(byKey(t.fake.lastPayload(), "next")?.disabled).toBe(true);
        await t.click("create-category");
        expect(t.calls).toEqual(["createCategory"]);
        await t.click("create-panelChannel");
        expect(t.writes).toEqual([]);
        expect(byKey(t.fake.lastPayload(), "create-panelChannel")?.disabled).toBe(true);
        await t.click("next");
        expect(t.shown()).toContain("**Setup** 2 of 3");
        await t.click("create-staff");
        await t.click("next");
        await t.click("create-log");
        await t.click("next");

        expect(t.writes).toEqual([{ default_category_id: "newcat" }, { staff_role_ids: ["newrole"] }, { log_channel_id: "newlog" }]);
        expect(t.calls).toEqual([
            "createCategory",
            "createPanelChannel",
            "resync",
            "createLog newrole",
            `insertType ${settings.defaultTypeName}`,
            "createPanel Support",
            "publish 100 newchan",
        ]);
        expect(t.entries[100]).toEqual([1]);
        const done = t.shown();
        expect(done).toContain("## Setup is done");
        expect(done).toContain("✅ **Category** <#newcat>");
        expect(done).toContain("✅ **Panel** posted in <#newchan>");
        expect(done).toContain("✅ **Staff roles** <@&newrole>");
        expect(done).toContain("✅ **Log channel** <#newlog>");
        const link = nodes(t.fake.lastPayload()).find((n) => n.url);
        expect(link?.url).toBe("https://discord.com/channels/g1/newchan/msg");
    });

    test("Create makes only what is empty and a second press makes nothing", async () => {
        const t = await open();
        await t.click("create-panelChannel");
        expect(t.calls).toEqual(["createPanelChannel"]);
        await t.click("panelChannel", []);
        await t.click("create-panelChannel");
        expect(t.made()).toBe(1);
        expect(byKey(t.fake.lastPayload(), "create-panelChannel")?.disabled).toBe(true);
    });

    test("a failed create says so and the step stays", async () => {
        const t = await open();
        t.deps.createCategory = async () => {
            throw new Error("boom");
        };
        await t.click("create-category");
        expect(t.fake.notifies.at(-1)?.content).toBe("I couldn't create it. Try again, or pick one yourself.");
        expect(t.shown()).toContain("**Setup** 1 of 3");
    });

    test("Skip and Back write nothing, and finishing without a channel posts nothing", async () => {
        const t = await open();
        await t.click("category", ["c1"]);
        await t.click("skip");
        await t.click("staff", ["r1"]);
        await t.click("back");
        await t.click("skip");
        await t.click("skip");
        await t.click("skip");
        expect(t.writes).toEqual([]);
        expect(t.calls).toEqual([`insertType ${settings.defaultTypeName}`]);
        expect(t.shown()).toContain("⚠️ **Panel** not posted. Run the setup again and pick a channel, or publish one from settings.");
        expect(t.shown()).toContain("⚠️ **Category** not set, tickets are created outside any category");
        expect(t.shown()).toContain("⚠️ **Staff roles** not set, only Ticket Admins can answer");
        expect(t.shown()).toContain("⚠️ **Log channel** not set");
    });

    const typed = [{ id: 1, enabled: true, staff_role_ids: [], category_id: null, mention_mode: "staff", mention_role_ids: [] }];
    async function finishUnchanged(t: Awaited<ReturnType<typeof open>>) {
        for (let i = 0; i < 3; i++) await t.click("skip");
    }

    test("running again keeps the posted panel and its types", async () => {
        const t = await open({ panels: [posted(1, "c1")], types: typed as unknown as TypeRow[], entries: { 1: [1] } });
        expect(byKey(t.fake.lastPayload(), "panelChannel")?.default_values).toEqual([{ id: "c1", type: "channel" }]);
        await finishUnchanged(t);
        expect(t.calls).toEqual(["publish 1 c1"]);
        expect(t.panels()).toHaveLength(1);
    });

    test("running again with another channel moves the panel instead of making a second one", async () => {
        const t = await open({ panels: [posted(1, "c1")], types: typed as unknown as TypeRow[], entries: { 1: [1] } });
        await t.click("panelChannel", ["c2"]);
        await t.click("next");
        await t.click("skip");
        await t.click("skip");
        expect(t.calls).toEqual(["publish 1 c2"]);
        expect(t.panels()).toHaveLength(1);
    });

    test("picking another panel's channel still moves the setup's own panel", async () => {
        const panels = [posted(1, "c1"), posted(2, "c2", { name: "Billing" })];
        const t = await open({ panels, types: typed as unknown as TypeRow[], entries: { 1: [1], 2: [1] } });
        await t.click("panelChannel", ["c2"]);
        await t.click("next");
        await t.click("skip");
        await t.click("skip");
        expect(t.calls).toEqual(["publish 1 c2"]);
    });

    test("a move that fails says so instead of not posted", async () => {
        const t = await open({ panels: [posted(1, "c1")], entries: { 1: [1] }, publishFails: "I can't post in that channel." });
        await t.click("panelChannel", ["c2"]);
        await t.click("next");
        await t.click("skip");
        await t.click("skip");
        expect(t.shown()).toContain("⚠️ **Panel** I couldn't move it from <#c1>. I can't post in that channel.");
        expect(t.shown()).not.toContain("Members can open tickets now.");
    });

    test("an unposted Support panel from a failed run is reused", async () => {
        const t = await open({ panels: [panel(7)], types: typed as unknown as TypeRow[] });
        await t.click("panelChannel", ["c2"]);
        await t.click("next");
        await t.click("skip");
        await t.click("skip");
        expect(t.calls).toEqual(["publish 7 c2"]);
        expect(t.entries[7]).toEqual([1]);
    });

    test("a refused post is shown on the last screen", async () => {
        const t = await open({ publishFails: "I can't post in that channel." });
        await t.click("panelChannel", ["c2"]);
        await t.click("next");
        await t.click("skip");
        await t.click("skip");
        expect(t.shown()).toContain("⚠️ **Panel** not posted. I can't post in that channel.");
    });

    test("deleted channels and roles read as not set and can be made again", async () => {
        const t = await open({
            guild: { default_category_id: "oldcat", staff_role_ids: ["oldrole"], log_channel_id: "oldlog" },
            panels: [posted(1, "oldchan")],
            types: typed as unknown as TypeRow[],
            entries: { 1: [1] },
            gone: ["oldcat", "oldrole", "oldlog", "oldchan"],
        });
        for (const key of ["category", "panelChannel"]) expect(byKey(t.fake.lastPayload(), key)?.default_values).toBeUndefined();
        expect(byKey(t.fake.lastPayload(), "create-category")?.disabled).toBe(false);
        expect(byKey(t.fake.lastPayload(), "create-panelChannel")?.disabled).toBe(false);
        await finishUnchanged(t);
        expect(t.writes).toEqual([]);
        expect(t.calls).toEqual([]);
        expect(t.shown()).toContain("⚠️ **Category** not set");
        expect(t.shown()).toContain("⚠️ **Panel** not posted.");
        expect(t.shown()).toContain("⚠️ **Staff roles** not set");
        expect(t.shown()).toContain("⚠️ **Log channel** not set");
    });

    test("a panel whose channel is gone is posted again in the new one", async () => {
        const t = await open({
            panels: [posted(1, "oldchan")],
            types: typed as unknown as TypeRow[],
            entries: { 1: [1] },
            gone: ["oldchan"],
        });
        await t.click("create-panelChannel");
        await t.click("next");
        await t.click("skip");
        await t.click("skip");
        expect(t.calls).toEqual(["createPanelChannel", "publish 1 newchan"]);
        expect(t.panels()).toHaveLength(1);
    });

    test("only the owner can use it, and only while they are Ticket Admin", async () => {
        const t = await open();
        await t.fake.emit(t.fake.click("skip", "someone-else"));
        expect(t.shown()).toContain("**Setup** 1 of 3");
        await t.click("skip");
        await t.click("staff", ["g1"]);
        expect(t.fake.notifies.at(-1)?.content).toBe("The everyone role can't be a staff role.");
        t.actor.ticketAdmin = false;
        await t.click("create-staff");
        expect(t.made()).toBe(0);
        expect(t.fake.notifies.at(-1)?.content).toBe("Only Ticket Admins can use this.");
    });

    test("Open settings opens them; from settings the button goes back", async () => {
        const t = await open();
        await finishUnchanged(t);
        await t.click("settings");
        expect(t.calls).toContain("openSettings");
        const child = await open({}, true);
        await finishUnchanged(child);
        expect(byKey(child.fake.lastPayload(), "close")).toBeUndefined();
        await child.click("settings");
        expect(child.calls).not.toContain("openSettings");
        expect(await child.done).toBeUndefined();
    });

    test("the largest last screen stays within Discord's limits", async () => {
        const many = (prefix: string) => Array.from({ length: 25 }, (_, i) => `${prefix}00000000000000000${i}`);
        const types = Array.from({ length: settings.maxTypes }, (_, i) => ({
            id: i + 1,
            enabled: true,
            category_id: `${i}9999999999999999999`,
            staff_role_ids: many("1"),
            mention_mode: "roles",
            mention_role_ids: many("2"),
        }));
        const t = await open({
            have: P.ViewChannel,
            guild: { staff_role_ids: many("3"), admin_role_ids: many("4"), log_channel_id: "12345678901234567890" },
            types: types as unknown as TypeRow[],
            publishFails: "x".repeat(300),
        });
        await t.click("panelChannel", ["12345678901234567891"]);
        await t.click("next");
        await t.click("skip");
        await t.click("skip");
        const p = t.fake.lastPayload();
        expect(text(p)).toContain("## Setup is done");
        expect(nodes(p).length).toBeLessThanOrEqual(40);
        expect(text(p).length).toBeLessThanOrEqual(4000);
    });
});

test("the default panel is a posted one before any unposted Support", () => {
    const panels = [panel(1), posted(2, "c1", { name: "Billing" }), posted(3, "c2")];
    const all = { channel: () => true, role: () => true };
    const noC1 = { channel: (id: string) => id !== "c1", role: () => true };
    // "Support" keeps its place with its channel gone; without one, a panel still up wins over an older dead one.
    expect(defaultPanel([posted(1, "c1"), posted(2, "c2", { name: "Billing" })], noC1)?.id).toBe(1);
    expect(defaultPanel([posted(1, "c1", { name: "Sales" }), posted(2, "c2", { name: "Billing" })], noC1)?.id).toBe(2);
    expect(defaultPanel(panels, all)?.id).toBe(3);
    expect(defaultPanel(panels.slice(0, 2), all)?.id).toBe(2);
    expect(defaultPanel([panel(1, { name: "Billing" })], all)).toBeNull();
});

test("the setup refuses channels the admin can't see and roles they can't mention", async () => {
    const t = await open();
    t.actor.canSee = (id) => id !== "hidden";
    t.actor.mentionEveryone = false;
    await t.click("category", ["hidden"]);
    await t.click("panelChannel", ["hidden"]);
    expect(byKey(t.fake.lastPayload(), "next")?.disabled).toBe(true);
    await t.click("category", ["cat1"]);
    await t.click("panelChannel", ["chan1"]);
    await t.click("next");
    await t.click("staff", ["closed"]);
    await t.click("next");
    expect(t.writes).toEqual([{ default_category_id: "cat1" }]);
});
