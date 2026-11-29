import { expect, test } from "bun:test";
import { PermissionFlagsBits as P } from "discord.js";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { defaultGuild } from "../repository/guilds.repository";
import { settings } from "../settings";
import type { GuildRow, Question, TypeRow } from "../types";
import { parseColor, parseEmoji, parseQuestionText, parseTypeDetails } from "./config.input";
import { type ConfigDeps, configView } from "./config.view";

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

async function open(seed: TypeRow[] = [type(1)], withPanels = false, probe: ProbeOptions = {}) {
    let guild: GuildRow = defaultGuild("g1");
    let types = seed;
    const calls: string[] = [];
    const opened: string[] = [];
    const resyncs: string[] = [];
    const deps: ConfigDeps = {
        guildId: "g1",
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
        openPanels: withPanels ? async () => void opened.push("panels") : undefined,
    };
    const fake = createFakeViewTransport();
    void fake.run(configView(deps), undefined, OWNER);
    await fake.flush();
    return { fake, guild: () => guild, types: () => types, calls, opened, resyncs };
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

test("the overview lists the six sections and Panels is disabled without a hook", async () => {
    const { fake } = await open();
    const p = fake.lastPayload();
    const t = text(p);
    for (const label of ["General", "Roles", "Author permissions", "Types", "Panels", "Logs"]) expect(t).toContain(`**${label}`);
    expect(byKey(p, "panels")?.disabled).toBe(true);
    expect(t).not.toContain("·");
});

test("the Panels section calls the hook when given", async () => {
    const { fake, opened } = await open([type(1)], true);
    expect(byKey(fake.lastPayload(), "panels")?.disabled).toBe(false);
    await click(fake, "panels");
    expect(opened).toEqual(["panels"]);
});

test("a switch saves at once", async () => {
    const { fake, guild } = await open();
    await click(fake, "general");
    expect(text(fake.lastPayload())).toContain("**Authors can close:** On");
    await click(fake, "authorClose");
    expect(guild().author_can_close).toBe(false);
    expect(text(fake.lastPayload())).toContain("**Authors can close:** Off");
});

test("open tickets per member: a valid number saves, an invalid one is refused", async () => {
    const { fake, guild } = await open();
    await click(fake, "general");
    await submit(fake, "maxOpen", { max: "3" });
    expect(guild().max_open_per_user).toBe(3);
    await submit(fake, "maxOpen", { max: "99" });
    expect(guild().max_open_per_user).toBe(3);
    expect(fake.notifies.at(-1)).toBeDefined();
});

test("role and log selects save, an empty pick clears", async () => {
    const { fake, guild } = await open();
    await click(fake, "roles");
    await click(fake, "adminRoles", ["r1", "r2"]);
    await click(fake, "staffRoles", ["r3"]);
    expect(guild().admin_role_ids).toEqual(["r1", "r2"]);
    expect(guild().staff_role_ids).toEqual(["r3"]);
    await click(fake, "back");
    await click(fake, "logs");
    await click(fake, "logChannel", ["c1"]);
    await click(fake, "logEvents", ["open", "close"]);
    await click(fake, "dmTranscript");
    expect(guild()).toMatchObject({ log_channel_id: "c1", log_events: ["open", "close"], dm_transcript: true });
    await click(fake, "logChannel", []);
    expect(guild().log_channel_id).toBeNull();
});

test("every change of a role list resyncs the overwrites of the open tickets", async () => {
    const { fake, resyncs } = await open();
    await click(fake, "roles");
    await click(fake, "adminRoles", ["r1"]);
    await click(fake, "staffRoles", ["r3"]);
    expect(resyncs).toEqual(["g1", "g1"]);
    await click(fake, "back");
    await toEditor(fake);
    await click(fake, "typeRoles");
    await click(fake, "typeStaff", ["r9"]);
    expect(resyncs).toEqual(["g1", "g1", "g1"]);
});

test("the general, roles and permissions screens warn about what the bot can't do in the category", async () => {
    const have = (1n << 50n) - 1n - P.Administrator - P.ManageChannels - P.SendVoiceMessages;
    const { fake } = await open([type(1)], false, { have });
    await click(fake, "general");
    expect(text(fake.lastPayload())).toContain("⚠️ I need **Manage Channels** in **Guild** to open tickets.");
    expect(text(fake.lastPayload())).toContain("I can't set **Send Voice Messages**");
    await click(fake, "back");
    await click(fake, "roles");
    expect(text(fake.lastPayload())).toContain("to open tickets");
    await click(fake, "back");
    await click(fake, "perms");
    expect(text(fake.lastPayload())).toContain("to open tickets");
});

test("no warning shows when the bot has what it needs", async () => {
    const { fake } = await open();
    await click(fake, "general");
    expect(text(fake.lastPayload())).not.toContain("⚠️");
});

test("the logs screen warns when the bot can't post in the log channel", async () => {
    const { fake } = await open([type(1)], false, { have: P.ViewChannel });
    await click(fake, "logs");
    expect(text(fake.lastPayload())).not.toContain("⚠️");
    await click(fake, "logChannel", ["c1"]);
    expect(text(fake.lastPayload())).toContain(
        "⚠️ I need **Send Messages**, **Embed Links**, and **Attach Files** in **#c1** to post logs.",
    );
});

test("a type's category, permissions and mention screens warn too", async () => {
    const have = (1n << 50n) - 1n - P.Administrator - P.ManageRoles - P.MentionEveryone;
    const { fake } = await open([type(1, { mention_mode: "roles", mention_role_ids: ["r1"] })], false, { have, unmentionable: ["r1"] });
    await toEditor(fake);
    await click(fake, "typeCategoryOpen");
    expect(text(fake.lastPayload())).toContain("**Manage Roles**");
    await click(fake, "type");
    await click(fake, "mention");
    expect(text(fake.lastPayload())).toContain("I can't ping <@&r1>");
});

test("global author permissions toggle one flag", async () => {
    const { fake, guild } = await open();
    await click(fake, "perms");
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
    await click(fake, "typeRoles");
    await click(fake, "typeStaff", ["r9"]);
    await click(fake, "type");
    await click(fake, "typeCategoryOpen");
    await click(fake, "typeCategory", ["cat1"]);
    expect(types()[0]).toMatchObject({ staff_role_ids: ["r9"], category_id: "cat1" });
    await click(fake, "categoryDefault");
    expect(types()[0]?.category_id).toBeNull();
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
    await click(fake, "typePermsOpen");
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
    expect(byKey(fake.lastPayload(), "moveUp")?.disabled).toBe(true);
    await click(fake, "moveDown");
    expect(types().map((t) => t.id)).toEqual([2, 1]);
    expect(calls).toEqual(["move 1 1", "refreshAll"]);
    expect(byKey(fake.lastPayload(), "moveDown")?.disabled).toBe(true);
});

test("duplicate copies the type and opens the copy", async () => {
    const { fake, types } = await open([type(1, { name: "Help" })]);
    await toEditor(fake);
    await click(fake, "duplicate");
    expect(types().map((t) => t.name)).toEqual(["Help", "Help copy"]);
    expect(text(fake.lastPayload())).toContain("## Help copy");
});

test("delete asks first, then removes the type and refreshes every panel", async () => {
    const { fake, types, calls } = await open([type(1), type(2)]);
    await toEditor(fake);
    await click(fake, "delete");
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
    expect(text(fake.lastPayload())).not.toContain("Type 1:");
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
