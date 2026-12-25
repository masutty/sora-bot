import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { ChannelType, OverwriteType, PermissionFlagsBits as P } from "discord.js";
import * as parsers from "../macro-parsers";
import * as users from "../repository/users.repository";
import { scanCategory, scanChannel } from "./channel-scan.service";

/* Spies, not mock.module: bun shares one module registry across test files. */
let spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => {
    spies = [
        spyOn(users, "getGuildMacroChannels").mockResolvedValue([
            { discord_user_id: "ana", channel_id: "c-linked", foreign_webhook: true },
        ]),
        spyOn(parsers, "inspectMessage").mockImplementation((m) => ({ parserId: (m as never as { macro: string | null }).macro }) as never),
    ];
});
afterEach(() => {
    for (const spy of spies) spy.mockRestore();
});

const hook = (id: string, channelId: string, opts: { token?: string; incoming?: boolean } = {}) =>
    ({
        id,
        channelId,
        name: id,
        createdAt: new Date(0),
        token: opts.token ?? null,
        url: `url/${id}/${opts.token}`,
        isIncoming: () => opts.incoming ?? true,
    }) as never;

const collection = (items: Array<{ id: string }>) => {
    const map = new Map(items.map((i) => [i.id, i]));
    return Object.assign(map, { find: (fn: (v: unknown) => boolean) => [...map.values()].find(fn) });
};

interface ChannelOptions {
    members?: string[];
    can?: bigint[];
    messages?: Array<{ webhookId: string; macro: string | null }>;
    hooks?: unknown[];
    position?: number;
}

function guildWith(channels: Record<string, ChannelOptions>, serverHooks: unknown[] | null) {
    const requests: string[] = [];
    const bots = ["bot"];
    const left = ["gone"];
    const built = Object.entries(channels).map(([id, o]) => ({
        id,
        type: ChannelType.GuildText,
        parentId: "cat",
        rawPosition: o.position ?? 0,
        permissionsFor: () => ({ has: (bit: bigint) => (o.can ?? [P.ViewChannel, P.ManageWebhooks]).includes(bit) }),
        permissionOverwrites: {
            cache: new Map((o.members ?? []).map((m) => [m, { id: m, type: OverwriteType.Member, allow: { bitfield: P.ViewChannel } }])),
        },
        fetchWebhooks: async () => {
            requests.push(`webhooks ${id}`);
            return collection((o.hooks ?? []) as never);
        },
        messages: {
            fetch: async () => {
                requests.push(`messages ${id}`);
                return collection((o.messages ?? []).map((m, i) => ({ id: String(i), ...m })));
            },
        },
    }));
    const guild = {
        id: "g",
        channels: { cache: new Map(built.map((c) => [c.id, c])) },
        members: {
            me: { permissions: { has: () => serverHooks !== null } },
            fetch: async ({ user }: { user: string[] }) =>
                new Map(user.filter((id) => !left.includes(id)).map((id) => [id, { id, user: { bot: bots.includes(id) } }])),
        },
        fetchWebhooks: async () => {
            requests.push("webhooks");
            return collection(serverHooks as never);
        },
    };
    return { guild: guild as never, requests };
}

test("suggests the one person with permissions of their own, never a guess", async () => {
    const { guild } = guildWith(
        {
            a: { members: ["bia", "bot"] },
            b: { members: ["bia", "leo"], position: 1 },
            c: { members: ["gone"], position: 2 },
            d: { position: 3 },
        },
        [],
    );
    expect((await scanCategory(guild, "cat")).map((c) => [c.channelId, c.suggestedMemberId])).toEqual([
        ["a", "bia"],
        ["b", null],
        ["c", null],
        ["d", null],
    ]);
});

test("reads the server's webhooks once, and hides a URL that Discord doesn't give", async () => {
    const { guild, requests } = guildWith({ a: {}, b: { position: 1 } }, [
        hook("theirs", "a"),
        hook("ours", "b", { token: "t" }),
        hook("follower", "a", { incoming: false }),
    ]);
    const [a, b] = await scanCategory(guild, "cat");
    expect(a?.webhooks.map((w) => [w.id, w.url])).toEqual([["theirs", null]]);
    expect(b?.webhooks.map((w) => [w.id, w.url])).toEqual([["ours", "url/ours/t"]]);
    expect([a?.webhookId, b?.webhookId]).toEqual(["theirs", "ours"]);
    expect(requests).toEqual(["webhooks"]);
});

test("of several webhooks, takes the last one that posted a macro message, or none", async () => {
    const hooks = [hook("w1", "a"), hook("w2", "a"), hook("w3", "b"), hook("w4", "b")];
    const { guild } = guildWith(
        {
            a: {
                messages: [
                    { webhookId: "w1", macro: "unknown" },
                    { webhookId: "other", macro: "mmacro" },
                    { webhookId: "w2", macro: "mmacro" },
                ],
            },
            b: { position: 1, messages: [{ webhookId: "w3", macro: null }] },
        },
        hooks,
    );
    expect((await scanCategory(guild, "cat")).map((c) => c.webhookId)).toEqual(["w2", null]);
});

test("a channel the bot can't use says why, and its webhooks aren't asked for", async () => {
    const { guild, requests } = guildWith({ hidden: { can: [], members: ["bia"] }, open: { position: 1 } }, null);
    const [hidden] = await scanCategory(guild, "cat");
    expect(hidden).toMatchObject({ missing: ["View Channel", "Manage Webhooks"], suggestedMemberId: "bia" });
    expect(requests).toEqual(["webhooks open"]);
});

test("a linked channel says whose it is", async () => {
    const { guild } = guildWith({ "c-linked": {} }, []);
    expect(await scanChannel(guild, "c-linked")).toMatchObject({ linkedTo: "ana", linkedForeign: true });
    await expect(scanChannel(guild, "nope")).rejects.toThrow("Pick a text channel.");
});
