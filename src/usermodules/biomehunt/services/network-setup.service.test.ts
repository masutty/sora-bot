import { afterEach, beforeEach, expect, test } from "bun:test";
import { PermissionFlagsBits as P, PermissionsBitField } from "discord.js";
import { makeNetworkItem, missingPostPermissions } from "./network-setup.service";
import { cacheStaffRoles } from "./staff.service";
import { dropAlertsRole, letSeeAlerts, syncStaffAccess } from "./staff-access.service";

beforeEach(() => cacheStaffRoles([{ guild_id: "g", role_id: "mods", level: "mod" }]));
afterEach(() => cacheStaffRoles([]));

type Made = {
    name: string;
    permissionOverwrites?: Array<{ id: string; allow?: bigint[]; deny?: bigint[] }>;
    permissions?: unknown[];
    mentionable?: boolean;
};

function fakeGuild(opts: { lacks?: bigint[]; fails?: boolean } = {}) {
    const created: Made[] = [];
    const deleted: string[] = [];
    const create = async (options: Made) => {
        if (opts.fails) throw new Error("Missing Access");
        created.push(options);
        const id = `made-${created.length}`;
        return { id, delete: async () => void deleted.push(id) };
    };
    const guild = {
        id: "g",
        client: { user: { id: "bot", displayName: "Bot" } },
        roles: {
            cache: new Map([
                ["mods", {}],
                ["staff", {}],
            ]),
            create,
        },
        members: { me: { id: "bot", permissions: { has: (bit: bigint) => !opts.lacks?.includes(bit) } } },
        channels: { cache: new Map(), create },
    };
    return { guild: guild as never, created, deleted };
}

test("a role is made with no permissions, and undo deletes it", async () => {
    const { guild, created, deleted } = fakeGuild();
    const made = await makeNetworkItem(guild, { kind: "pingRole", biome: "GLITCHED" });
    expect(created).toEqual([{ name: "Bot: Glitched ping", permissions: [], hoist: false, mentionable: false } as never]);
    await made.undo();
    expect(deleted).toEqual([made.id]);
});

test("without Mention Everyone the role is mentionable, or its ping would reach nobody", async () => {
    const { guild, created } = fakeGuild({ lacks: [P.MentionEveryone] });
    await makeNetworkItem(guild, { kind: "staffRole" });
    expect(created[0].mentionable).toBe(true);
});

test("the Network channel is read-only, threads included, as far as the bot may deny them", async () => {
    const all = fakeGuild();
    await makeNetworkItem(all.guild, { kind: "networkChannel" });
    expect(all.created).toHaveLength(1);
    expect(all.created[0].permissionOverwrites?.[0]).toEqual({
        id: "g",
        deny: [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads],
    });
    const few = fakeGuild({ lacks: [P.CreatePrivateThreads] });
    await makeNetworkItem(few.guild, { kind: "networkChannel" });
    expect(few.created[0].permissionOverwrites?.[0].deny).not.toContain(P.CreatePrivateThreads);
});

test("missingPostPermissions names what the bot lacks in a channel", () => {
    const channel = { permissionsFor: () => new PermissionsBitField(P.ViewChannel) };
    const guild = { members: { me: {} }, channels: { cache: new Map([["c", channel]]) } } as never;
    expect(missingPostPermissions(guild, "c")).toEqual(["Send Messages"]);
    expect(missingPostPermissions(guild, "gone")).toEqual([]);
});

test("the alerts channel is private and its role sees it", async () => {
    const { guild, created } = fakeGuild();
    await makeNetworkItem(guild, { kind: "staffChannel", roleId: "staff" });
    const overwrites = created[0].permissionOverwrites ?? [];
    expect(overwrites.map((o) => o.id)).toEqual(["g", "bot", "mods", "staff"]);
    expect(overwrites[0].deny).toEqual([P.ViewChannel]);
    expect(overwrites[3].allow).toContain(P.ViewChannel);
});

test("a missing permission is named, and any other failure is plain", async () => {
    const channels = fakeGuild({ lacks: [P.ManageChannels] });
    await expect(makeNetworkItem(channels.guild, { kind: "networkChannel" })).rejects.toThrow("Manage Channels");
    const roles = fakeGuild({ lacks: [P.ManageRoles] });
    await expect(makeNetworkItem(roles.guild, { kind: "announceRole" })).rejects.toThrow("Manage Roles");
    expect([...channels.created, ...roles.created]).toHaveLength(0);
    await expect(makeNetworkItem(fakeGuild({ fails: true }).guild, { kind: "staffRole" })).rejects.toThrow("Check my permissions");
});

test("letSeeAlerts adds the role to a channel the bot made, and leaves an admin's alone", async () => {
    const edits: string[] = [];
    const overwrite = (allow: bigint[], deny: bigint[] = []) => ({
        allow: new PermissionsBitField(allow),
        deny: new PermissionsBitField(deny),
    });
    const channel = (id: string, overwrites: Array<[string, ReturnType<typeof overwrite>]>) => {
        const guild = { id: "g" };
        return [
            id,
            {
                guild,
                isThread: () => false,
                permissionOverwrites: { cache: new Map(overwrites), edit: async (role: string) => void edits.push(`${role}@${id}`) },
            },
        ] as const;
    };
    const guild = {
        client: { user: { id: "bot" } },
        channels: {
            cache: new Map([
                channel("ours", [
                    ["g", overwrite([], [P.ViewChannel])],
                    ["bot", overwrite([P.ViewChannel, P.SendMessages, P.EmbedLinks])],
                ]),
                channel("theirs", []),
            ]),
        },
    } as never;
    await letSeeAlerts(guild, "ours", "staff");
    await letSeeAlerts(guild, "theirs", "staff");
    expect(edits).toEqual(["staff@ours"]);
});

/** An alerts channel the bot made, with `roles` let into it. */
function alertsGuild(roles: Record<string, bigint[]>) {
    const edits: string[] = [];
    const overwrite = (allow: bigint[], deny: bigint[] = []) => ({
        allow: new PermissionsBitField(allow),
        deny: new PermissionsBitField(deny),
    });
    const channel = {
        id: "alerts",
        guild: { id: "g", roles: { cache: new Map([["mods", {}]]) } },
        isThread: () => false,
        permissionOverwrites: {
            cache: new Map([
                ["g", overwrite([], [P.ViewChannel])],
                ["bot", overwrite([P.ViewChannel, P.SendMessages, P.EmbedLinks])],
                ...Object.entries(roles).map(([id, allow]) => [id, overwrite(allow)] as [string, ReturnType<typeof overwrite>]),
            ]),
            edit: async (id: string) => void edits.push(`+${id}`),
            delete: async (id: string) => void edits.push(`-${id}`),
        },
    };
    const guild = { id: "g", client: { user: { id: "bot" } }, channels: { cache: new Map([["alerts", channel]]) } } as never;
    return { guild, edits };
}

const given = [P.ViewChannel, P.ReadMessageHistory];

test("the replaced alerts role loses the channel, unless it is a staff role or an admin changed it", async () => {
    const t = alertsGuild({ old: given, mods: given, edited: [P.ViewChannel] });
    for (const role of ["old", "mods", "edited"]) await dropAlertsRole(t.guild, "alerts", role);
    expect(t.edits).toEqual(["-old"]);
});

test("syncing staff roles covers the alerts channel and keeps its alerts role", async () => {
    const t = alertsGuild({ old: given, alerted: given });
    const { failed, rest } = await syncStaffAccess(t.guild, ["old", "alerted"], {
        categoryIds: async () => [],
        logChannelId: async () => null,
        alerts: async () => ({ channelId: "alerts", roleId: "alerted" }),
        isMacroChannel: () => false,
        mark: async () => {},
    });
    await rest;
    expect(failed).toEqual([]);
    expect(t.edits).toEqual(["+mods", "-old"]);
});
