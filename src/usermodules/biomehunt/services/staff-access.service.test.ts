import { afterEach, beforeEach, expect, test } from "bun:test";
import { ChannelType, OverwriteType, PermissionFlagsBits as P, PermissionsBitField } from "discord.js";
import { cacheStaffRoles } from "./staff.service";
import { createLogChannel, createMacroCategory, type StaffAccessDeps, syncStaffAccess } from "./staff-access.service";

const staff = (...rows: Array<[string, "admin" | "mod"]>) =>
    cacheStaffRoles(rows.map(([role_id, level]) => ({ guild_id: "g", role_id, level })));
beforeEach(() => staff(["a", "admin"], ["m", "mod"]));
afterEach(() => cacheStaffRoles([]));

type Overwrite = { id: string; type?: number; allow?: bigint[]; deny?: bigint[] };
const sum = (bits: bigint[] = []) => bits.reduce((x, y) => x | y, 0n);

function fakeGuild(opts: { failEdit?: string; lacks?: bigint } = {}) {
    const created: Array<{ name: string; permissionOverwrites: Overwrite[] }> = [];
    const edits: string[] = [];
    const channels = new Map<string, unknown>();
    const guild = {
        id: "g",
        client: { user: { id: "bot" } },
        roles: { cache: new Map(["a", "m", "old", "both"].map((id) => [id, {}])) },
        members: { me: { id: "bot", permissions: { has: (bit: bigint) => bit !== opts.lacks } } },
        channels: {
            cache: channels,
            create: async (options: (typeof created)[number]) => {
                created.push(options);
                return { id: `made-${created.length}` };
            },
        },
    };
    const add = (id: string, type: ChannelType, overwrites: Overwrite[], children: unknown[] = []) => {
        const cache = new Map(
            overwrites.map((o) => [o.id, { allow: new PermissionsBitField(sum(o.allow)), deny: new PermissionsBitField(sum(o.deny)) }]),
        );
        const channel = {
            id,
            type,
            guild,
            isThread: () => false,
            children: { cache: new Map(children.map((c) => [(c as { id: string }).id, c])) },
            permissionOverwrites: {
                cache,
                edit: async (roleId: string, _bits: unknown, o: { type: number }) => {
                    if (opts.failEdit === id) throw new Error("Missing Permissions");
                    expect(o.type).toBe(OverwriteType.Role);
                    edits.push(`+${roleId}@${id}`);
                },
                delete: async (roleId: string) => void edits.push(`-${roleId}@${id}`),
            },
        };
        channels.set(id, channel);
        return channel;
    };
    return { guild: guild as never, created, edits, add };
}

const everyone: Overwrite = { id: "g", deny: [P.ViewChannel] };
const botCategory: Overwrite = {
    id: "bot",
    allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.ManageChannels, P.ManageWebhooks],
};
const botLog: Overwrite = { id: "bot", allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks] };
const given = (id: string): Overwrite => ({ id, allow: [P.ViewChannel, P.ReadMessageHistory] });

const deps = (over: Partial<StaffAccessDeps> = {}) => {
    const synced: boolean[] = [];
    const all: StaffAccessDeps = {
        categoryIds: async () => ["cat"],
        logChannelId: async () => "log",
        alerts: async () => ({ channelId: null, roleId: null }),
        isMacroChannel: (id) => id.startsWith("macro"),
        mark: async (_id, done) => void synced.push(done),
        ...over,
    };
    return { all, synced };
};

async function sync(t: ReturnType<typeof fakeGuild>, removed: string[] = []) {
    const d = deps();
    const { failed, rest } = await syncStaffAccess(t.guild, removed, d.all);
    await rest;
    return { failed, synced: d.synced };
}

test("channels made by the bot are hidden from everyone but the bot and the staff roles", async () => {
    const t = fakeGuild({ lacks: P.ManageWebhooks });
    await createMacroCategory(t.guild);
    await createLogChannel(t.guild);
    for (const { permissionOverwrites } of t.created) {
        expect(permissionOverwrites.map((o) => o.id)).toEqual(["g", "bot", "a", "m"]);
        expect(permissionOverwrites[0].deny).toEqual([P.ViewChannel]);
        expect(permissionOverwrites[2].allow).toEqual([P.ViewChannel, P.ReadMessageHistory]);
    }
    expect(t.created[0].permissionOverwrites[1].allow).not.toContain(P.ManageWebhooks);
});

test("a category made like another copies its permissions", async () => {
    const t = fakeGuild();
    const full = t.add("full", ChannelType.GuildCategory, [{ id: "vip", allow: [P.ViewChannel] }]);
    // A Map has no map(); discord.js' Collection does.
    const cache = {
        map: (fn: (o: unknown) => unknown) => [...full.permissionOverwrites.cache].map(([id, o]) => fn({ id, type: 0, ...o })),
    };
    await createMacroCategory(t.guild, "More", { permissionOverwrites: { cache } } as never);
    expect(t.created[0]).toMatchObject({ name: "More", permissionOverwrites: [{ id: "vip", allow: P.ViewChannel, deny: 0n }] });
});

test("staff roles get the category, its macro channels and the log channel", async () => {
    const t = fakeGuild();
    const macro = t.add("macro1", ChannelType.GuildText, [everyone, botCategory]);
    const other = t.add("chat", ChannelType.GuildText, []);
    t.add("cat", ChannelType.GuildCategory, [everyone, botCategory], [macro, other]);
    t.add("log", ChannelType.GuildText, [everyone, botLog, given("a")]);
    expect(await sync(t)).toEqual({ failed: [], synced: [true] });
    expect(t.edits).toEqual(["+a@cat", "+m@cat", "+m@log", "+a@macro1", "+m@macro1"]);
});

test("channels an admin set up are left alone", async () => {
    const t = fakeGuild();
    t.add("cat", ChannelType.GuildCategory, [everyone, { id: "bot", allow: [P.ViewChannel] }]);
    t.add("log", ChannelType.GuildText, []);
    await sync(t);
    expect(t.edits).toEqual([]);
});

test("a removed role loses access, unless another level has it or an admin changed it", async () => {
    staff(["both", "mod"]);
    const t = fakeGuild();
    const custom = { id: "m", allow: [P.ViewChannel, P.ReadMessageHistory, P.SendMessages] };
    t.add("cat", ChannelType.GuildCategory, [everyone, botCategory, given("both"), given("old"), custom]);
    await sync(t, ["both", "old", "m"]);
    expect(t.edits).toEqual(["-old@cat"]);
});

test("a failure is reported and the macro channels aren't tried", async () => {
    const t = fakeGuild({ failEdit: "cat" });
    const macro = t.add("macro1", ChannelType.GuildText, [everyone]);
    t.add("cat", ChannelType.GuildCategory, [everyone, botCategory], [macro]);
    expect(await sync(t)).toEqual({ failed: ["cat"], synced: [false] });
    expect(t.edits).toEqual([]);
});

test("a macro channel that fails leaves the server for the next start", async () => {
    const t = fakeGuild({ failEdit: "macro1" });
    const macro = t.add("macro1", ChannelType.GuildText, [everyone]);
    t.add("cat", ChannelType.GuildCategory, [everyone, botCategory], [macro]);
    expect(await sync(t)).toEqual({ failed: [], synced: [false] });
});

test("a category made while the bot lacked a permission is still its own", async () => {
    const t = fakeGuild();
    t.add("cat", ChannelType.GuildCategory, [everyone, { id: "bot", allow: [P.ViewChannel, P.ManageChannels] }]);
    await sync(t);
    expect(t.edits).toEqual(["+a@cat", "+m@cat"]);
});
