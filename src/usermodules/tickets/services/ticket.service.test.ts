import { describe, expect, test } from "bun:test";
import { DiscordAPIError, PermissionFlagsBits } from "discord.js";
import type { GuildRow, TicketRow, TypeRow } from "../types";
import type { TicketLogEvent } from "./log.service";
import type { OverwriteSpec } from "./overwrites";
import { collectTranscript, openTicket, type TicketDeps } from "./ticket.service";

const ALL = ((1n << 50n) - 1n) & ~PermissionFlagsBits.Administrator;
const baseGuild = {
    guild_id: "g",
    default_category_id: "cat",
    log_channel_id: null,
    admin_role_ids: [],
    staff_role_ids: ["s1"],
    max_open_per_user: 1,
    author_perms: {},
    log_events: ["open"],
} as unknown as GuildRow;
const baseType = {
    id: 3,
    guild_id: "g",
    name: "Billing",
    enabled: true,
    staff_role_ids: [],
    category_id: null,
    author_perms: null,
    mention_mode: "staff",
    mention_role_ids: [],
    emoji: null,
    color: null,
    welcome_message: null,
} as unknown as TypeRow;
const member = { id: "u1", username: "ann" };
const input = { guildId: "g", member, typeId: 3, answers: [] };

function setup(over: Partial<TicketDeps> = {}) {
    const calls = {
        created: [] as { name: string; parentId: string | null; overwrites: OverwriteSpec[] }[],
        markedDeleted: [] as string[],
        messages: [] as string[],
        logs: [] as TicketLogEvent[],
        deleted: [] as string[],
        control: [] as string[],
    };
    const deps: TicketDeps = {
        locks: new Set(),
        getGuild: async () => baseGuild,
        isConfigured: async () => true,
        getType: async () => baseType,
        listOpenByAuthor: async () => [],
        allocateNumber: async () => 5,
        insertTicket: async (d) =>
            ({
                id: 99,
                number: d.number,
                channel_id: d.channelId,
                type_name: d.typeName,
                author_id: d.authorId,
                claimed_by: null,
                priority: "normal",
                answers: d.answers ?? [],
                status: "open",
            }) as TicketRow,
        insertEvent: async () => undefined,
        setControlMessage: async (_id, m) => void calls.control.push(m),
        guildInfo: async () => ({ name: "Srv", botId: "bot", roleIds: new Set(["s1", "gone-not"]) }),
        channelExists: async () => true,
        markDeleted: async (id) => void calls.markedDeleted.push(id),
        inspectTarget: async () => ({ bits: ALL, where: "Tickets", parentId: "cat" }),
        createChannel: async (_g, spec) => {
            calls.created.push({ name: spec.name, parentId: spec.parentId, overwrites: spec.overwrites });
            return "chan";
        },
        deleteChannel: async (id) => void calls.deleted.push(id),
        sendMessage: async (id) => {
            calls.messages.push(id);
            return "msg";
        },
        log: async (_g, e) => {
            calls.logs.push(e);
            return true;
        },
        ...over,
    };
    return { deps, calls };
}

describe("openTicket", () => {
    test("happy path creates, sends, stores the control message and logs", async () => {
        const { deps, calls } = setup();
        const res = await openTicket(deps, input);
        expect(res).toEqual({ ok: true, channelId: "chan", ticketId: 99, number: 5 });
        expect(calls.created.map(({ name, parentId }) => ({ name, parentId }))).toEqual([{ name: "ticket-5", parentId: "cat" }]);
        expect(calls.messages).toEqual(["chan"]);
        expect(calls.control).toEqual(["msg"]);
        expect(calls.logs.map((e) => e.kind)).toEqual(["open"]);
        expect(deps.locks.size).toBe(0);
    });

    test("a second open for the same user while one runs is refused", async () => {
        let release!: () => void;
        const gate = new Promise<void>((r) => {
            release = r;
        });
        const { deps } = setup({
            allocateNumber: async () => {
                await gate;
                return 5;
            },
        });
        const first = openTicket(deps, input);
        await Bun.sleep(0);
        expect(await openTicket(deps, input)).toEqual({ ok: false, reason: "Your ticket is already being created." });
        release();
        expect((await first).ok).toBe(true);
        expect(deps.locks.size).toBe(0);
    });

    test("releases the lock when something throws", async () => {
        const { deps } = setup({ getGuild: async () => Promise.reject(new Error("db")) });
        await expect(openTicket(deps, input)).rejects.toThrow("db");
        expect(deps.locks.size).toBe(0);
    });

    test("unconfigured guild and unavailable types", async () => {
        expect((await openTicket(setup({ isConfigured: async () => false }).deps, input)).ok).toBe(false);
        for (const t of [null, { ...baseType, enabled: false }, { ...baseType, guild_id: "other" }]) {
            const res = await openTicket(setup({ getType: async () => t as TypeRow | null }).deps, input);
            expect(res).toEqual({ ok: false, reason: "This ticket type is no longer available." });
        }
    });

    test("limit lists the open tickets", async () => {
        const open = [
            { number: 1, channel_id: "a" },
            { number: 2, channel_id: "b" },
        ] as TicketRow[];
        const { deps, calls } = setup({
            listOpenByAuthor: async () => open,
            getGuild: async () => ({ ...baseGuild, max_open_per_user: 2 }),
        });
        expect(await openTicket(deps, input)).toEqual({ ok: false, reason: "You already have 2 open tickets: <#a>, <#b>." });
        expect(calls.created).toHaveLength(0);
        const one = setup({ listOpenByAuthor: async () => [open[0] as TicketRow] });
        expect(await openTicket(one.deps, input)).toEqual({ ok: false, reason: "You already have 1 open ticket: <#a>." });
    });

    test("bits the bot cannot set are dropped from the overwrites and the ticket still opens", async () => {
        const { deps, calls } = setup({
            inspectTarget: async () => ({
                bits: ALL & ~PermissionFlagsBits.AttachFiles & ~PermissionFlagsBits.SendVoiceMessages & ~PermissionFlagsBits.ManageRoles,
                where: "Tickets",
                parentId: "cat",
            }),
        });
        const res = await openTicket(deps, input);
        expect(res.ok).toBe(true);
        const bits = calls.created[0]?.overwrites.flatMap((o) => [...o.allow, ...o.deny]) ?? [];
        expect(bits).not.toContain(PermissionFlagsBits.AttachFiles);
        expect(bits).not.toContain(PermissionFlagsBits.SendVoiceMessages);
        expect(bits).not.toContain(PermissionFlagsBits.ManageRoles);
        expect(bits).toContain(PermissionFlagsBits.ViewChannel);
    });

    test("roles that no longer exist get no overwrite", async () => {
        const { deps, calls } = setup({
            getGuild: async () => ({ ...baseGuild, staff_role_ids: ["s1", "deleted"] }),
        });
        await openTicket(deps, input);
        const ids = calls.created[0]?.overwrites.map((o) => o.id);
        expect(ids).toContain("s1");
        expect(ids).not.toContain("deleted");
    });

    test("a denied channel creation gives a readable reason", async () => {
        const denied = new DiscordAPIError({ code: 50013, message: "Missing Permissions" }, 50013, 403, "POST", "", {} as never);
        const { deps, calls } = setup({ createChannel: async () => Promise.reject(denied) });
        const res = await openTicket(deps, input);
        expect(res).toEqual({
            ok: false,
            reason: "I can't create ticket channels here. An admin must give me Manage Channels and Manage Roles.",
        });
        expect(calls.messages).toHaveLength(0);
    });

    test("an open ticket whose channel is gone is closed and does not count", async () => {
        const open = [{ number: 1, channel_id: "gone" }] as TicketRow[];
        const { deps, calls } = setup({
            listOpenByAuthor: async () => open,
            channelExists: async (id) => id !== "gone",
        });
        const res = await openTicket(deps, input);
        expect(res.ok).toBe(true);
        expect(calls.markedDeleted).toEqual(["gone"]);
    });

    test("below the limit no channel is looked up", async () => {
        const asked: string[] = [];
        const { deps } = setup({
            listOpenByAuthor: async () => [{ number: 1, channel_id: "a" }] as TicketRow[],
            getGuild: async () => ({ ...baseGuild, max_open_per_user: 2 }),
            channelExists: async (id) => asked.push(id) > 0,
        });
        expect((await openTicket(deps, input)).ok).toBe(true);
        expect(asked).toEqual([]);
    });

    test("an open ticket whose channel still exists keeps counting", async () => {
        const open = [{ number: 1, channel_id: "alive" }] as TicketRow[];
        const { deps, calls } = setup({ listOpenByAuthor: async () => open });
        const res = await openTicket(deps, input);
        expect(res.ok).toBe(false);
        expect(calls.markedDeleted).toEqual([]);
    });

    test("a full category gives a friendly reason", async () => {
        const raw = { code: 50035, message: "Maximum number of channels in category reached (50)" };
        const full = new DiscordAPIError(raw, 50035, 400, "POST", "", {} as never);
        const { deps, calls } = setup({ createChannel: async () => Promise.reject(full) });
        expect(await openTicket(deps, input)).toEqual({ ok: false, reason: "The ticket category is full." });
        expect(calls.messages).toHaveLength(0);
    });

    test("deletes the channel when the row cannot be stored", async () => {
        const { deps, calls } = setup({ insertTicket: async () => Promise.reject(new Error("db")) });
        await expect(openTicket(deps, input)).rejects.toThrow("db");
        expect(calls.deleted).toEqual(["chan"]);
    });
});

describe("collectTranscript", () => {
    /** A channel of `total` messages, the newest with the highest number, read like Discord gives it. */
    function channel(total: number, size = 1) {
        const asked: (string | undefined)[] = [];
        const fetchPage = async (before: string | undefined) => {
            asked.push(before);
            const top = before === undefined ? total : Number(before);
            const ids = Array.from({ length: Math.min(100, top) }, (_, i) => top - 1 - i);
            return new Map(
                ids.map((id) => [
                    String(id),
                    {
                        id: String(id),
                        createdTimestamp: id,
                        createdAt: new Date(id),
                        author: { id: "u", displayName: "U", displayAvatarURL: () => null },
                        content: "x".repeat(size),
                        components: [],
                        attachments: new Map(),
                        embeds: [],
                    },
                ]),
            ) as never;
        };
        return { asked, fetchPage };
    }

    test("keeps the newest, oldest first, and stops asking at the limit", async () => {
        const { asked, fetchPage } = channel(1_000);
        const { messages, cut } = await collectTranscript(fetchPage, { messages: 250, bytes: 1e9 });
        expect([messages.length, messages[0]?.id, messages.at(-1)?.id, cut]).toEqual([250, "750", "999", true]);
        expect(asked).toHaveLength(3);
    });

    test("a ticket of exactly the limit is whole", async () => {
        expect(await collectTranscript(channel(200).fetchPage, { messages: 200, bytes: 1e9 })).toMatchObject({ cut: false });
        expect((await collectTranscript(channel(50).fetchPage)).messages).toHaveLength(50);
    });

    test("stops at the byte limit too", async () => {
        const { messages, cut } = await collectTranscript(channel(500, 1_000).fetchPage, { messages: 500, bytes: 10_000 });
        expect([messages.length, cut]).toEqual([10, true]);
    });
});
