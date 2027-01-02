import { expect, test } from "bun:test";
import { PermissionFlagsBits as P } from "discord.js";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { defaultGuild } from "../repository/guilds.repository";
import { settings } from "../settings";
import type { GuildRow, PanelRow, Question, TypeRow } from "../types";
import { parseColor, parseEmoji, parseQuestionText, parseTypeDetails } from "./settings.input";
import { type SettingsDeps, settingsView } from "./settings.view";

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

const question = (label: string, over: Partial<Question> = {}): Question => ({ label, required: true, long: false, ...over });

interface ProbeOptions {
    /** Bot permissions everywhere; Administrator by default. */
    have?: bigint;
    unmentionable?: string[];
}

async function open(seed: TypeRow[] = [type(1)], probe: ProbeOptions = {}) {
    const actor = { ticketAdmin: true, administrator: true, mentionEveryone: true, canSee: (_id: string) => true };
    const panels: Partial<PanelRow>[] = [];
    /** Channels and roles deleted in Discord. */
    const gone = new Set<string>();
    let guild: GuildRow = defaultGuild("g1");
    let types = seed;
    const calls: string[] = [];
    const opened: string[] = [];
    const resyncs: string[] = [];
    const deps: SettingsDeps = {
        guildId: "g1",
        who: async () => actor,
        exists: { channel: (id) => !gone.has(id), role: (id) => !gone.has(id) },
        listPanels: async () => [...panels] as PanelRow[],
        getGuild: async () => guild,
        upsertGuild: async (_g, patch) => {
            guild = { ...guild, ...(patch as Partial<GuildRow>) };
            return guild;
        },
        listTypes: async () => types,
        insertType: async (_g, data) => {
            const row = type(Math.max(0, ...types.map((t) => t.id)) + 1, data);
            types = [...types, row];
            return row;
        },
        updateType: async (id, patch) => {
            types = types.map((t) => (t.id === id ? { ...t, ...patch } : t));
            return types.find((t) => t.id === id) ?? null;
        },
        deleteType: async (id) => {
            calls.push(`delete ${id}`);
            types = types.filter((t) => t.id !== id);
            return true;
        },
        moveType: async (_g, id, dir) => {
            calls.push(`move ${id} ${dir}`);
            const i = types.findIndex((t) => t.id === id);
            const next = [...types];
            [next[i], next[i + dir]] = [next[i + dir] as TypeRow, next[i] as TypeRow];
            types = next;
            return true;
        },
        duplicateType: async (id, name) => {
            const source = types.find((t) => t.id === id) as TypeRow;
            const row = { ...source, id: Math.max(...types.map((t) => t.id)) + 1, name };
            types = [...types, row];
            return row;
        },
        panels: {
            refreshPanelsForType: async (_g, typeId) => void calls.push(`refresh ${typeId}`),
            refreshGuildPanels: async () => void calls.push("refreshAll"),
        },
        probe: {
            botId: "bot",
            channelPerms: async (id) => ({ have: probe.have ?? P.Administrator, name: id }),
            guildPerms: async () => ({ have: probe.have ?? P.Administrator, name: "Guild" }),
            roles: (ids) => ids.map((id) => ({ id, mentionable: !probe.unmentionable?.includes(id) })),
        },
        resyncRoles: async (id) => void resyncs.push(id),
        openPanels: async () => void opened.push("panels"),
        openSetup: async () => void opened.push("setup"),
    };
    const fake = createFakeViewTransport();
    void fake.run(settingsView(deps), undefined, OWNER);
    await fake.flush();
    return { fake, guild: () => guild, types: () => types, calls, opened, resyncs, actor, panels, gone };
}

type Fake = Awaited<ReturnType<typeof open>>["fake"];

async function submit(fake: Fake, key: string, values: Record<string, string>) {
    fake.modalResult = async () => ({ values, ack: fake.modalSubmit(OWNER) });
    await fake.emit(fake.click(key, OWNER));
}

const click = (fake: Fake, key: string, values?: string[]) => fake.emit(fake.click(key, OWNER, values));

async function toEditor(fake: Fake, slot = 0) {
    await click(fake, "types");
    await click(fake, `open:${slot}`);
}

/** A screen behind Server settings, from the first screen. */
async function toServer(fake: Fake, key: string) {
    await click(fake, "server");
    await click(fake, key);
}

/** From a screen behind Server settings to the first one. */
async function home(fake: Fake) {
    await click(fake, "server");
    await click(fake, "back");
}

/** Something behind More options, from the type's editor. */
async function toMore(fake: Fake, key: string) {
    await click(fake, "typeMore");
    await click(fake, key);
}

test("the first screen shows what is used often, and Server settings the rest with its value", async () => {
    const { fake } = await open([type(1), type(2, { enabled: false })]);
    const t = text(fake.lastPayload());
    for (const line of ["**Panels**\nNone", "**Ticket types**\n2 types, 1 enabled", "**Server settings**", "**Setup**", "**Help**"]) {
        expect(t).toContain(line);
    }
    expect(t).not.toContain("**Category**");
    await click(fake, "server");
    const server = text(fake.lastPayload());
    for (const line of [
        "**Category**\nNot set",
        "**Roles**\nStaff: Not set\nAdmins: Not set",
        "**Logs**\nNot set",
        "**Author permissions**\n5 of 7 allowed",
        "**Limits**\n1 open ticket per member, and authors can close their own",
    ]) {
        expect(server).toContain(line);
    }
    await click(fake, "back");
    await click(fake, "close");
    expect(byKey(fake.lastPayload(), "panels")).toBeUndefined();
});

test("How does this work? explains how to add a type, and Back returns", async () => {
    const { fake } = await open();
    await click(fake, "how");
    const t = text(fake.lastPayload());
    for (const word of ["**Create**", "**Panels**", "**Update**"]) expect(t).toContain(word);
    await click(fake, "back");
    expect(text(fake.lastPayload())).toContain("## Ticket settings");
});

test("the types list shows the status, and the number of questions only when there are some", async () => {
    const { fake } = await open([
        type(1, { emoji: "🤖", questions: [question("Q1"), question("Q2")] }),
        type(2, { enabled: false, description: "Not shown here" }),
    ]);
    await click(fake, "types");
    const lines = text(fake.lastPayload()).split("\n");
    expect(lines).toContain("- **🤖 Type 1**");
    expect(lines).toContain("> `✅ Enabled` `📝 2`");
    expect(lines).toContain("- **Type 2**");
    expect(lines).toContain("> `❌ Disabled`");
});

test("the types list and a type stay within Discord's limits at their largest", async () => {
    const big = Array.from({ length: settings.maxTypes }, (_, i) =>
        type(i + 1, {
            name: "n".repeat(80),
            emoji: "<a:wave:123456789012345678>",
            description: "d".repeat(100),
            mention_mode: "roles",
            staff_role_ids: Array.from({ length: 25 }, (_, r) => `1234567890123456${r + 10}`),
            mention_role_ids: Array.from({ length: 25 }, (_, r) => `2234567890123456${r + 10}`),
            questions: Array.from({ length: settings.maxQuestions }, (_, q) => question(`Q${q}`)),
        }),
    );
    const { fake } = await open(big, { have: P.ViewChannel });
    const fits = () => {
        expect(nodes(fake.lastPayload()).length).toBeLessThanOrEqual(40);
        expect(text(fake.lastPayload()).length).toBeLessThanOrEqual(4000);
    };
    await click(fake, "types");
    fits();
    await click(fake, "open:0");
    fits();
    await click(fake, "typeMore");
    fits();
});

test("Panels and Run the setup again open their menus and read the result back", async () => {
    const { fake, opened, panels } = await open();
    panels.push({ channel_id: "c9" });
    await click(fake, "panels");
    expect(text(fake.lastPayload())).toContain("**Panels**\nPosted in <#c9>");
    await click(fake, "setup");
    expect(opened).toEqual(["panels", "setup"]);
});

test("the hub stays within Discord's limits with everything at its largest", async () => {
    const many = (prefix: string) => Array.from({ length: 25 }, (_, i) => `${prefix}00000000000000000${i}`);
    const types = Array.from({ length: settings.maxTypes }, (_, i) =>
        type(i + 1, { staff_role_ids: many("1"), mention_mode: "roles", mention_role_ids: many("2") }),
    );
    const { fake, guild } = await open(types, { have: P.ViewChannel, unmentionable: many("3") });
    Object.assign(guild(), {
        staff_role_ids: many("3"),
        admin_role_ids: many("4"),
        default_category_id: "12345678901234567890",
        log_channel_id: "12345678901234567891",
        dm_transcript: true,
    });
    for (const key of ["panels", "server"]) {
        await click(fake, key);
        const p = fake.lastPayload();
        expect(nodes(p).length).toBeLessThanOrEqual(40);
        expect(text(p).length).toBeLessThanOrEqual(4000);
        // A problem in Server settings is told on the first screen too.
        expect(text(p)).toContain("⚠️");
    }
    expect(text(fake.lastPayload())).toContain("and 22 more");
});

test("only the person who opened the hub can use it", async () => {
    const { fake, guild } = await open();
    await fake.emit(fake.click("server", "someone-else"));
    expect(text(fake.lastPayload())).toContain("## Ticket settings");
    expect(guild().staff_role_ids).toEqual([]);
});

test("losing Ticket Admin while the menu is open stops every change", async () => {
    const { fake, guild, actor, types } = await open();
    await toServer(fake, "limits");
    actor.ticketAdmin = false;
    await click(fake, "authorClose");
    expect(guild().author_can_close).toBe(true);
    expect(fake.notifies.at(-1)?.content).toBe("Only Ticket Admins can use this.");

    actor.ticketAdmin = true;
    await home(fake);
    await click(fake, "types");
    fake.modalResult = async () => {
        actor.ticketAdmin = false;
        return { values: { name: "Late" }, ack: fake.modalSubmit(OWNER) };
    };
    await click(fake, "create");
    expect(types()).toHaveLength(1);
});

test("only a server administrator changes the admin roles, and everyone is never a role", async () => {
    const { fake, guild, actor } = await open();
    actor.administrator = false;
    await toServer(fake, "roles");
    await click(fake, "adminRoles", ["r1"]);
    expect(guild().admin_role_ids).toEqual([]);
    expect(fake.notifies.at(-1)?.content).toBe("Only server administrators can change admin roles.");
    await click(fake, "staffRoles", ["g1"]);
    expect(guild().staff_role_ids).toEqual([]);
    expect(fake.notifies.at(-1)?.content).toBe("The everyone role can't be a staff or admin role.");
});

test("a switch saves at once", async () => {
    const { fake, guild } = await open();
    await toServer(fake, "limits");
    expect(text(fake.lastPayload())).toContain("**Authors can close:** On");
    await click(fake, "authorClose");
    expect(guild().author_can_close).toBe(false);
    expect(text(fake.lastPayload())).toContain("**Authors can close:** Off");
});

test("open tickets per member: a valid number saves, an invalid one is refused", async () => {
    const { fake, guild } = await open();
    await toServer(fake, "limits");
    await submit(fake, "maxOpen", { max: "3" });
    expect(guild().max_open_per_user).toBe(3);
    await submit(fake, "maxOpen", { max: "99" });
    expect(guild().max_open_per_user).toBe(3);
    expect(fake.notifies.at(-1)).toBeDefined();
});

test("role and log selects save, an empty pick clears", async () => {
    const { fake, guild } = await open();
    await toServer(fake, "roles");
    await click(fake, "adminRoles", ["r1", "r2"]);
    await click(fake, "staffRoles", ["r3"]);
    expect(guild().admin_role_ids).toEqual(["r1", "r2"]);
    expect(guild().staff_role_ids).toEqual(["r3"]);
    await home(fake);
    await toServer(fake, "logs");
    await click(fake, "logChannel", ["c1"]);
    await click(fake, "logEvents", ["open", "close"]);
    await click(fake, "dmTranscript");
    expect(guild()).toMatchObject({ log_channel_id: "c1", log_events: ["open", "close"], dm_transcript: true });
    await click(fake, "logChannel", []);
    expect(guild().log_channel_id).toBeNull();
});

test("every change of a role list resyncs the overwrites of the open tickets", async () => {
    const { fake, resyncs } = await open();
    await toServer(fake, "roles");
    await click(fake, "adminRoles", ["r1"]);
    await click(fake, "staffRoles", ["r3"]);
    expect(resyncs).toEqual(["g1", "g1"]);
    await home(fake);
    await toEditor(fake);
    await toMore(fake, "typeRoles");
    await click(fake, "typeStaff", ["r9"]);
    expect(resyncs).toEqual(["g1", "g1", "g1"]);
});

test("the category, roles and permissions screens warn about what the bot can't do in the category", async () => {
    const have = (1n << 50n) - 1n - P.Administrator - P.ManageChannels - P.SendVoiceMessages;
    const { fake } = await open([type(1)], { have });
    await toServer(fake, "category");
    expect(text(fake.lastPayload())).toContain("⚠️ I need **Manage Channels** in **Guild** to open tickets.");
    expect(text(fake.lastPayload())).toContain("I can't set **Send Voice Messages**");
    await home(fake);
    await toServer(fake, "roles");
    expect(text(fake.lastPayload())).toContain("to open tickets");
    await home(fake);
    await toServer(fake, "perms");
    expect(text(fake.lastPayload())).toContain("to open tickets");
});

test("no warning shows when the bot has what it needs", async () => {
    const { fake } = await open();
    await toServer(fake, "category");
    expect(text(fake.lastPayload())).not.toContain("⚠️");
});

test("the logs screen warns when the bot can't post in the log channel", async () => {
    const { fake } = await open([type(1)], { have: P.ViewChannel });
    await toServer(fake, "logs");
    expect(text(fake.lastPayload())).not.toContain("⚠️");
    await click(fake, "logChannel", ["c1"]);
    expect(text(fake.lastPayload())).toContain(
        "⚠️ I need **Send Messages**, **Embed Links**, and **Attach Files** in **#c1** to post logs.",
    );
});

test("a type's category, permissions and mention screens warn too", async () => {
    const have = (1n << 50n) - 1n - P.Administrator - P.ManageRoles - P.MentionEveryone;
    const { fake } = await open([type(1, { mention_mode: "roles", mention_role_ids: ["r1"] })], { have, unmentionable: ["r1"] });
    await toEditor(fake);
    await toMore(fake, "typeCategoryOpen");
    expect(text(fake.lastPayload())).toContain("**Manage Roles**");
    await click(fake, "typeMore");
    await click(fake, "type");
    await click(fake, "mention");
    expect(text(fake.lastPayload())).toContain("I can't ping <@&r1>");
});

test("global author permissions toggle one flag", async () => {
    const { fake, guild } = await open();
    await toServer(fake, "perms");
    await click(fake, "perm:voiceMessages");
    expect(guild().author_perms).toMatchObject({ voiceMessages: true });
    await click(fake, "perm:attachFiles");
    expect(guild().author_perms).toMatchObject({ voiceMessages: true, attachFiles: false });
});

test("create a type with a modal and land in its editor", async () => {
    const { fake, types } = await open([]);
    await click(fake, "types");
    expect(text(fake.lastPayload())).toContain("No types yet.");
    await submit(fake, "create", { name: " Billing ", emoji: "💳", description: "Payments", color: "#ff0000" });
    expect(types()).toHaveLength(1);
    expect(types()[0]).toMatchObject({ name: "Billing", emoji: "💳", description: "Payments", color: 0xff0000 });
    expect(text(fake.lastPayload())).toContain("## 💳 Billing");
});

test("create refuses a bad color and a bad emoji", async () => {
    const { fake, types } = await open([]);
    await click(fake, "types");
    await submit(fake, "create", { name: "A", color: "red" });
    await submit(fake, "create", { name: "A", emoji: "abc" });
    expect(types()).toHaveLength(0);
    expect(fake.notifies).toHaveLength(2);
});

test("editing the details saves and refreshes the panels of the type", async () => {
    const { fake, types, calls } = await open([type(1), type(2)]);
    await toEditor(fake, 1);
    await submit(fake, "details", { name: "Sales", emoji: "", description: "", color: "" });
    expect(types()[1]).toMatchObject({ name: "Sales", emoji: null });
    expect(calls).toEqual(["refresh 2"]);
});

test("enable and disable refresh the panels", async () => {
    const { fake, types, calls } = await open();
    await toEditor(fake);
    await click(fake, "enabled");
    expect(types()[0]?.enabled).toBe(false);
    expect(text(fake.lastPayload())).toContain("❌ Disabled");
    expect(calls).toEqual(["refresh 1"]);
});

test("staff roles, category and mention mode save without touching panels", async () => {
    const { fake, types, calls } = await open();
    await toEditor(fake);
    await toMore(fake, "typeRoles");
    await click(fake, "typeStaff", ["r9"]);
    await toMore(fake, "typeCategoryOpen");
    await click(fake, "typeCategory", ["cat1"]);
    expect(types()[0]).toMatchObject({ staff_role_ids: ["r9"], category_id: "cat1" });
    await click(fake, "categoryDefault");
    expect(types()[0]?.category_id).toBeNull();
    await click(fake, "typeMore");
    await click(fake, "type");
    await click(fake, "mention");
    await click(fake, "mentionMode", ["roles"]);
    expect(byKey(fake.lastPayload(), "mentionRoles")).toBeDefined();
    await click(fake, "mentionRoles", ["r1"]);
    expect(types()[0]).toMatchObject({ mention_mode: "roles", mention_role_ids: ["r1"] });
    expect(calls).toEqual([]);
});

test("a type overrides one author permission and can go back to the server default", async () => {
    const { fake, types, guild } = await open();
    await toEditor(fake);
    await toMore(fake, "typePermsOpen");
    await click(fake, "typePerm:voiceMessages");
    expect(types()[0]?.author_perms).toEqual({ voiceMessages: true });
    expect(guild().author_perms).toEqual({});
    await click(fake, "permsDefault");
    expect(types()[0]?.author_perms).toBeNull();
});

test("welcome message lists the variables and an empty one restores the default", async () => {
    const { fake, types } = await open();
    await toEditor(fake);
    await submit(fake, "welcome", { welcome: "Hello {user}" });
    expect(fake.modals.at(-1)?.spec.text).toContain("{user}");
    expect(types()[0]?.welcome_message).toBe("Hello {user}");
    await submit(fake, "welcome", { welcome: "  " });
    expect(types()[0]?.welcome_message).toBeNull();
});

test("move down swaps the types and refreshes every panel", async () => {
    const { fake, types, calls } = await open([type(1), type(2)]);
    await toEditor(fake);
    await click(fake, "typeMore");
    expect(byKey(fake.lastPayload(), "moveUp")?.disabled).toBe(true);
    await click(fake, "moveDown");
    expect(types().map((t) => t.id)).toEqual([2, 1]);
    expect(calls).toEqual(["move 1 1", "refreshAll"]);
    expect(byKey(fake.lastPayload(), "moveDown")?.disabled).toBe(true);
});

test("duplicate copies the type and opens the copy", async () => {
    const { fake, types } = await open([type(1, { name: "Help" })]);
    await toEditor(fake);
    await toMore(fake, "duplicate");
    expect(types().map((t) => t.name)).toEqual(["Help", "Help copy"]);
    expect(text(fake.lastPayload())).toContain("## Help copy");
    // The copy's own first screen, where its name is changed.
    expect(byKey(fake.lastPayload(), "details")).toBeDefined();
});

test("delete asks first, then removes the type and refreshes every panel", async () => {
    const { fake, types, calls } = await open([type(1), type(2)]);
    await toEditor(fake);
    await toMore(fake, "delete");
    expect(text(fake.lastPayload())).toContain("Delete Type 1?");
    expect(calls).toEqual([]);
    await click(fake, "yes");
    expect(types().map((t) => t.id)).toEqual([2]);
    expect(calls).toEqual(["delete 1", "refreshAll"]);
    expect(text(fake.lastPayload())).toContain("Ticket types (1/");
});

test("the types list shows five per page and paginates", async () => {
    const { fake } = await open(Array.from({ length: 7 }, (_, i) => type(i + 1)));
    await click(fake, "types");
    expect(nodes(fake.lastPayload()).filter((n) => n.type === 9)).toHaveLength(settings.listPerPage);
    await click(fake, "next");
    expect(text(fake.lastPayload())).toContain("Type 6");
    expect(text(fake.lastPayload())).not.toContain("Type 1**");
});

test("Create is disabled at the type limit", async () => {
    const { fake } = await open(Array.from({ length: settings.maxTypes }, (_, i) => type(i + 1)));
    await click(fake, "types");
    expect(byKey(fake.lastPayload(), "create")?.disabled).toBe(true);
});

test("questions: add, edit, toggle, move and remove", async () => {
    const { fake, types } = await open();
    await toEditor(fake);
    await click(fake, "questions");
    await submit(fake, "addQuestion", { label: "Order number", placeholder: "#123" });
    expect(types()[0]?.questions).toEqual([{ label: "Order number", placeholder: "#123", required: true, long: false }]);
    await click(fake, "qRequired");
    await click(fake, "qLong");
    expect(types()[0]?.questions[0]).toMatchObject({ required: false, long: true });
    await submit(fake, "qText", { label: "Order", placeholder: "" });
    expect(types()[0]?.questions[0]).toEqual({ label: "Order", required: false, long: true });
    await click(fake, "questions");
    await submit(fake, "addQuestion", { label: "Second" });
    expect(types()[0]?.questions.map((q) => q.label)).toEqual(["Order", "Second"]);
    await click(fake, "qUp");
    expect(types()[0]?.questions.map((q) => q.label)).toEqual(["Second", "Order"]);
    await click(fake, "qRemove");
    expect(types()[0]?.questions.map((q) => q.label)).toEqual(["Order"]);
});

test("questions respect the Discord limits and the maximum", async () => {
    const full = Array.from({ length: settings.maxQuestions }, (_, i) => question(`Q${i}`));
    const { fake, types } = await open([type(1, { questions: full })]);
    await toEditor(fake);
    await click(fake, "questions");
    expect(byKey(fake.lastPayload(), "addQuestion")?.disabled).toBe(true);
    await click(fake, "question:0");
    await click(fake, "qRemove");
    expect(types()[0]?.questions).toHaveLength(settings.maxQuestions - 1);
    await submit(fake, "addQuestion", { label: "x".repeat(settings.limits.inputLabel + 1) });
    await submit(fake, "addQuestion", { label: "ok", placeholder: "y".repeat(settings.limits.placeholder + 1) });
    expect(types()[0]?.questions).toHaveLength(settings.maxQuestions - 1);
    expect(fake.notifies).toHaveLength(2);
});

test("input parsers", () => {
    expect(parseColor("#5865f2")).toEqual({ ok: true, value: 0x5865f2 });
    expect(parseColor("f00")).toEqual({ ok: true, value: 0xff0000 });
    expect(parseColor("")).toEqual({ ok: true, value: null });
    expect(parseColor("#12345").ok).toBe(false);
    for (const good of ["🛠️", "👍🏽", "🇧🇷", "1️⃣", "👨‍👩‍👧", "<:xx:123456789012345678>", "<a:wave:123456789012345678>"]) {
        expect(parseEmoji(good).ok).toBe(true);
    }
    for (const bad of ["abc", "1", "🛠️🛠️", ":smile:", "<:xx:12>"]) expect(parseEmoji(bad).ok).toBe(false);
    expect(parseTypeDetails({ name: "x".repeat(81) }).ok).toBe(false);
    expect(parseTypeDetails({ name: "A", description: "d".repeat(101) }).ok).toBe(false);
    expect(parseQuestionText({ label: "A", placeholder: "" })).toEqual({ ok: true, value: { label: "A" } });
});

test("deleted channels and roles read as not set, and the saved settings stay", async () => {
    const { fake, guild, gone } = await open([type(1, { category_id: "typecat" })]);
    Object.assign(guild(), { default_category_id: "cat", log_channel_id: "log", staff_role_ids: ["r1"], admin_role_ids: ["r2"] });
    for (const id of ["cat", "log", "r1", "r2", "typecat"]) gone.add(id);
    await click(fake, "panels");
    await click(fake, "server");
    const hub = text(fake.lastPayload());
    for (const line of ["**Category**\nNot set", "**Logs**\nNot set", "**Roles**\nStaff: Not set\nAdmins: Not set"]) {
        expect(hub).toContain(line);
    }
    await click(fake, "category");
    expect(byKey(fake.lastPayload(), "defaultCategory")?.default_values).toBeUndefined();
    await home(fake);
    await toServer(fake, "roles");
    expect(byKey(fake.lastPayload(), "staffRoles")?.default_values).toBeUndefined();
    await home(fake);
    await toEditor(fake);
    await click(fake, "typeMore");
    expect(text(fake.lastPayload())).toContain("**Category:** Server default");
    expect(guild()).toMatchObject({ default_category_id: "cat", log_channel_id: "log", staff_role_ids: ["r1"] });
});

test("a type whose own staff roles were deleted says so and can go back to general staff", async () => {
    const { fake, gone, types, resyncs } = await open([type(1, { staff_role_ids: ["dead"] })]);
    gone.add("dead");
    await click(fake, "panels");
    await toEditor(fake);
    const lost = "its staff roles were deleted, so only Ticket Admins can answer.";
    expect(text(fake.lastPayload())).toContain(lost);
    await click(fake, "typeMore");
    expect(text(fake.lastPayload())).toContain("**Staff roles:** Not set");
    expect(text(fake.lastPayload())).toContain(lost);
    expect(types()[0]?.staff_role_ids).toEqual(["dead"]);
    await click(fake, "typeRoles");
    await click(fake, "staffDefault");
    expect(types()[0]?.staff_role_ids).toEqual([]);
    expect(resyncs).toEqual(["g1"]);
    expect(text(fake.lastPayload())).not.toContain("were deleted");
});

test("a refused form opens again with what was typed", async () => {
    const { fake } = await open([]);
    await click(fake, "types");
    await submit(fake, "create", { name: "Billing", color: "red", emoji: "" });
    await click(fake, "create");
    const fields = Object.fromEntries(fake.modals.at(-1)?.spec.fields.map((f) => [f.key, f.value]) ?? []);
    expect(fields).toEqual({ name: "Billing", color: "red", emoji: undefined, description: undefined });
    await submit(fake, "create", { name: "Billing", color: "" });
    await click(fake, "types");
    await click(fake, "create");
    expect(fake.modals.at(-1)?.spec.fields.map((f) => f.value)).toEqual([undefined, undefined, undefined, undefined]);
});

test.each([P.Administrator, P.ViewChannel])("Back and Close sit below the container on every screen (bot has %s)", async (have) => {
    const { fake } = await open([type(1, { questions: [question("Q")] })], { have });
    const leaves = (part: unknown[]) => nodes({ components: part } as ViewPayload).some((n) => n.label === "Back" || n.label === "Close");
    const outside = () => {
        const [container, ...rows] = fake.lastPayload().components as unknown[];
        expect(leaves([container])).toBe(false);
        expect(leaves(rows)).toBe(true);
        // No divider left hanging at the end of the container.
        expect(
            (nodes({ components: [container] } as ViewPayload)[0]?.components as { toJSON?(): { type: number }; type?: number }[])
                .map((x) => x.toJSON?.().type ?? x.type)
                .at(-1),
        ).not.toBe(14);
    };
    outside();
    await click(fake, "how");
    outside();
    await click(fake, "back");
    await click(fake, "server");
    outside();
    for (const key of ["category", "limits", "roles", "perms", "logs"]) {
        await click(fake, key);
        outside();
        await click(fake, "server");
    }
    await click(fake, "back");
    await click(fake, "types");
    outside();
    await click(fake, "open:0");
    outside();
    await click(fake, "mention");
    outside();
    await click(fake, "type");
    await click(fake, "typeMore");
    outside();
    for (const key of ["typeRoles", "typeCategoryOpen", "typePermsOpen"]) {
        await click(fake, key);
        outside();
        await click(fake, "typeMore");
    }
    await click(fake, "type");
    await click(fake, "questions");
    outside();
    await click(fake, "question:0");
    outside();
});

test("without Mention Everyone, a role nobody can mention isn't set for the bot to mention", async () => {
    const own = type(1, { mention_mode: "none", staff_role_ids: ["closed"] });
    const t = await open([own], { unmentionable: ["closed", "closed2"] });
    t.actor.mentionEveryone = false;
    await toServer(t.fake, "roles");
    await click(t.fake, "staffRoles", ["closed2"]);
    expect(t.guild().staff_role_ids).toEqual([]);
    await click(t.fake, "staffRoles", ["open1"]);
    expect(t.guild().staff_role_ids).toEqual(["open1"]);

    await home(t.fake);
    await toEditor(t.fake);
    await click(t.fake, "mention");
    // "staff" would mention the type's own staff role.
    await click(t.fake, "mentionMode", ["staff"]);
    expect(t.types()[0]?.mention_mode).toBe("none");
    await click(t.fake, "mentionMode", ["roles"]);
    await click(t.fake, "mentionRoles", ["closed"]);
    expect(t.types()[0]).toMatchObject({ mention_mode: "roles", mention_role_ids: [] });

    t.actor.mentionEveryone = true;
    await click(t.fake, "mentionRoles", ["closed"]);
    expect(t.types()[0]?.mention_role_ids).toEqual(["closed"]);
});

test("letting ticket authors mention everyone takes Mention Everyone, taking it away doesn't", async () => {
    const t = await open();
    await toServer(t.fake, "perms");
    t.actor.mentionEveryone = false;
    await click(t.fake, "perm:mentionEveryone");
    expect(t.guild().author_perms).toEqual({});
    t.actor.mentionEveryone = true;
    await click(t.fake, "perm:mentionEveryone");
    expect(t.guild().author_perms).toMatchObject({ mentionEveryone: true });
    t.actor.mentionEveryone = false;
    await click(t.fake, "perm:mentionEveryone");
    expect(t.guild().author_perms).toMatchObject({ mentionEveryone: false });

    await home(t.fake);
    await toEditor(t.fake);
    await toMore(t.fake, "typePermsOpen");
    await click(t.fake, "typePerm:mentionEveryone");
    expect(t.types()[0]?.author_perms).toBeNull();
});

test("a channel the admin can't see can't be picked", async () => {
    const t = await open();
    t.actor.canSee = (id) => id !== "hidden";
    await toServer(t.fake, "logs");
    await click(t.fake, "logChannel", ["hidden"]);
    expect(t.guild().log_channel_id).toBeNull();
    await click(t.fake, "logChannel", ["c1"]);
    expect(t.guild().log_channel_id).toBe("c1");
    await home(t.fake);
    await toServer(t.fake, "category");
    await click(t.fake, "defaultCategory", ["hidden"]);
    expect(t.guild().default_category_id).toBeNull();
    await home(t.fake);
    await toEditor(t.fake);
    await toMore(t.fake, "typeCategoryOpen");
    await click(t.fake, "typeCategory", ["hidden"]);
    expect(t.types()[0]?.category_id).toBeNull();
});

test("Ask for confirmation is switched per type", async () => {
    const { fake, types } = await open([type(1), type(2)]);
    await toEditor(fake);
    expect(text(fake.lastPayload())).toContain("**Ask for confirmation:** On");
    await click(fake, "confirmOpen");
    expect(text(fake.lastPayload())).toContain("**Ask for confirmation:** Off");
    expect(types().map((t) => t.confirm_open)).toEqual([false, true]);
});
