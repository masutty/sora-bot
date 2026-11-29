import { expect, test } from "bun:test";
import { type Message, PermissionFlagsBits } from "discord.js";
import { UserFacingError } from "@/define";
import { assertBotCanClear, type ClearChannel, clearCommandMessages, clearRecentMessages } from "./clear";

const NOW = 10_000_000_000;
const BOT = "bot";
const NAMES = new Set(["warn", "mclear", "modlogs"]);

const msg = (id: string, author: string, content: string, ageMin = 1, replyTo?: string, bot = false) =>
    ({
        id,
        author: { id: author, bot },
        content,
        createdTimestamp: NOW - ageMin * 60_000,
        reference: replyTo ? { messageId: replyTo } : null,
    }) as unknown as Message;

async function run(messages: Message[]) {
    const deleted: string[][] = [];
    const channel: ClearChannel = {
        // Like discord.js, fetch returns a Collection (a Map), not an array.
        messages: { fetch: async () => new Map(messages.map((m) => [m.id, m])) },
        bulkDelete: async (ids) => {
            deleted.push(ids);
            return { size: ids.length };
        },
    };
    const count = await clearCommandMessages(channel, { prefix: "!", commandNames: NAMES, botId: BOT, now: NOW });
    return { count, deleted: deleted[0] ?? [] };
}

test("deletes moderation invocations by anyone and the bot's replies to them, nothing else", async () => {
    const { count, deleted } = await run([
        msg("a", "u1", "!warn @x spam"),
        msg("b", "u2", "!MODLOGS @x"),
        msg("c", BOT, "Warned", 1, "a"),
        msg("d", BOT, "unrelated bot post"),
        msg("e", BOT, "reply to chat", 1, "f"),
        msg("f", "u3", "hello there"),
        msg("g", "u3", "!ping"),
        msg("h", "u3", "!warnx"),
        msg("i", "u4", "!warn @x old", 11),
        msg("j", BOT, "late reply", 11, "a"),
        msg("k", "u1", "!mclear"),
        msg("l", "other", "forged reply", 1, "a", false),
    ]);
    expect(deleted.sort()).toEqual(["a", "b", "c", "k"]);
    expect(count).toBe(4);
});

test("another bot's command-looking message is left alone, and an empty channel deletes nothing", async () => {
    expect((await run([msg("a", "x", "!warn y", 1, undefined, true)])).deleted).toEqual([]);
    expect((await run([])).count).toBe(0);
});

test("the bot without Manage Messages gets a clear UserFacingError", () => {
    const perms = (bits: bigint[]) => ({ has: (p: bigint) => bits.includes(p) });
    expect(() => assertBotCanClear(perms([]))).toThrow(UserFacingError);
    expect(() => assertBotCanClear(null)).toThrow("I need Manage Messages here.");
    expect(() => assertBotCanClear(perms([PermissionFlagsBits.ManageMessages]))).not.toThrow();
});

test("slashReplies also takes the bot's slash command replies", async () => {
    const slash = { ...msg("s", BOT, "slash reply"), interactionMetadata: { id: "i" } } as unknown as Message;
    const messages = [slash, msg("a", "u1", "!warn @x"), msg("b", BOT, "plain bot post"), msg("o", BOT, "old slash", 11)];
    const deleted: string[] = [];
    const channel: ClearChannel = {
        messages: { fetch: async () => new Map(messages.map((m) => [m.id, m])) },
        bulkDelete: async (ids) => {
            deleted.push(...ids);
            return { size: ids.length };
        },
    };
    const count = await clearCommandMessages(channel, {
        prefix: "!",
        commandNames: NAMES,
        botId: BOT,
        now: NOW,
        slashReplies: true,
    });
    expect(deleted.sort()).toEqual(["a", "s"]);
    expect(count).toBe(2);
});

/** A channel of `total` messages, newest first, one minute apart; `stale` of the oldest are 15 days old. */
function history(total: number, opts: { pinned?: string[]; stale?: number } = {}) {
    const all = Array.from({ length: total }, (_, i) => {
        const age = i >= total - (opts.stale ?? 0) ? 15 * 1440 : i + 1;
        return { ...msg(`m${i}`, "u", "hi", age), pinned: opts.pinned?.includes(`m${i}`) ?? false } as unknown as Message;
    });
    const deleted: string[] = [];
    const channel: ClearChannel = {
        messages: {
            fetch: async ({ limit, before }) => {
                const start = before ? all.findIndex((m) => m.id === before) + 1 : 0;
                return new Map(all.slice(start, start + limit).map((m) => [m.id, m]));
            },
        },
        bulkDelete: async (ids) => {
            deleted.push(...ids);
            return { size: ids.length };
        },
    };
    return { channel, deleted };
}

test("clearRecentMessages deletes exactly the amount before the invocation, across batches", async () => {
    const { channel, deleted } = history(300);
    const count = await clearRecentMessages(channel, { count: 150, beforeId: "m0", now: NOW });
    expect(count).toBe(150);
    expect(deleted).toEqual(Array.from({ length: 150 }, (_, i) => `m${i + 1}`));
});

test("clearRecentMessages skips pinned messages without counting them, and stops at the channel's start", async () => {
    const { channel, deleted } = history(5, { pinned: ["m2"] });
    expect(await clearRecentMessages(channel, { count: 3, now: NOW })).toBe(3);
    expect(deleted).toEqual(["m0", "m1", "m3"]);
    const small = history(2);
    expect(await clearRecentMessages(small.channel, { count: 50, now: NOW })).toBe(2);
});

test("clearRecentMessages stops at messages too old to bulk delete", async () => {
    const { channel, deleted } = history(10, { stale: 4 });
    expect(await clearRecentMessages(channel, { count: 10, now: NOW })).toBe(6);
    expect(deleted).toHaveLength(6);
});

test("the invocation itself is left out of the deletion and the count", async () => {
    const messages = [msg("k", "u1", "!mclear"), msg("a", "u1", "!warn @x"), msg("b", BOT, "Warned", 1, "a")];
    const deleted: string[] = [];
    const channel: ClearChannel = {
        messages: { fetch: async () => new Map(messages.map((m) => [m.id, m])) },
        bulkDelete: async (ids) => {
            deleted.push(...ids);
            return { size: ids.length };
        },
    };
    const count = await clearCommandMessages(channel, { prefix: "!", commandNames: NAMES, botId: BOT, now: NOW, invocationId: "k" });
    expect(deleted.sort()).toEqual(["a", "b"]);
    expect(count).toBe(2);
});
