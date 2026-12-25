import { expect, test } from "bun:test";
import { ChannelType, type Guild, MessageFlags } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { createFakeViewTransport, defineView } from "@/define";
import { cacheStaffRoles } from "../services/staff.service";
import { buildAbout, buildWelcome, sendWelcome, type WelcomeViews, welcomeComponent } from "./welcome.component";

const client = { user: { displayName: "Sora Bot" } } as unknown as BotClient;

function channel(id: string, rawPosition: number, postable: boolean, sent: string[], fails = false) {
    return {
        id,
        rawPosition,
        type: ChannelType.GuildText,
        permissionsFor: () => ({ has: () => postable }),
        send: async () => {
            if (fails) throw new Error("nope");
            sent.push(id);
        },
    };
}

const guild = (system: unknown, channels: Array<{ id: string }>) =>
    ({
        id: "g1",
        systemChannel: system,
        members: { me: { id: "bot" } },
        channels: { cache: new Map(channels.map((c) => [c.id, c])) },
    }) as unknown as Guild;

test("the welcome goes to the system channel", async () => {
    const sent: string[] = [];
    await sendWelcome(client, guild(channel("sys", 5, true, sent), [channel("a", 0, true, sent)]));
    expect(sent).toEqual(["sys"]);
});

test("without a usable system channel it goes to the first one the bot can post in", async () => {
    const sent: string[] = [];
    const channels = [channel("c", 2, true, sent), channel("a", 0, false, sent), channel("b", 1, true, sent)];
    await sendWelcome(client, guild(channel("sys", 5, false, sent), channels));
    expect(sent).toEqual(["b"]);
});

test("nowhere to post, or a failed send, never throws", async () => {
    const sent: string[] = [];
    await sendWelcome(client, guild(null, [channel("a", 0, false, sent)]));
    await sendWelcome(client, guild(channel("sys", 0, true, sent, true), []));
    expect(sent).toEqual([]);
});

function click(isAdmin: boolean, roles: string[] = []) {
    let deletions = 0;
    const replies: unknown[] = [];
    const deferred: unknown[] = [];
    const edits: unknown[] = [];
    const interaction = {
        isButton: () => true,
        guild: { id: "g1" },
        guildId: "g1",
        member: { roles },
        message: {
            delete: async () => {
                deletions++;
            },
        },
        deferUpdate: async () => {},
        user: { id: "a1" },
        memberPermissions: { has: () => isAdmin },
        reply: async (p: unknown) => void replies.push(p),
        deferReply: async (p: unknown) => void deferred.push(p),
        editReply: async (p: unknown) => {
            edits.push(p);
            return {};
        },
        webhook: { editMessage: async () => ({}) },
    };
    return { interaction, replies, deferred, edits, deleted: () => deletions };
}

const named = (name: string) => () =>
    defineView<object, void, unknown>({ name: `test.${name}`, initial: () => ({}), render: () => ({ content: name }) });
const views: WelcomeViews = { setup: named("setup"), guide: named("guide"), modules: named("modules") };

const ACTIONS = ["about", "setup", "guide", "modules", "delete"];

test("the welcome has one button per action", () => {
    const json = JSON.stringify(buildWelcome("sora").components.map((c) => c.toJSON()));
    expect([...json.matchAll(/"custom_id":"biomehunt:welcome:(\w+)"/g)].map((m) => m[1])).toEqual(ACTIONS);
    expect(json).toContain("Hi, I'm sora");
    expect(json).toContain("What can sora do?");
});

test("a member who isn't an administrator is refused by every button", async () => {
    for (const action of ACTIONS) {
        const t = click(false);
        await welcomeComponent(views).handle(t.interaction as never, [action], client);
        expect(t.replies).toEqual([{ content: "Only administrators can use this.", flags: MessageFlags.Ephemeral }]);
        expect(t.edits).toEqual([]);
        expect(t.deleted()).toBe(0);
    }
});

test("the bot's administrator role opens everything but the modules, like the commands do", async () => {
    cacheStaffRoles([{ guild_id: "g1", role_id: "staff", level: "admin" }]);
    try {
        const refused = click(false, ["staff"]);
        await welcomeComponent(views).handle(refused.interaction as never, ["modules"], client);
        expect(refused.replies).toHaveLength(1);
        const allowed = click(false, ["staff"]);
        await welcomeComponent(views).handle(allowed.interaction as never, ["delete"], client);
        expect(allowed.deleted()).toBe(1);
    } finally {
        cacheStaffRoles([]);
    }
});

test("each menu button opens its menu privately and keeps the message", async () => {
    for (const name of ["setup", "guide", "modules"]) {
        const t = click(true);
        const fake = createFakeViewTransport();
        void welcomeComponent(views, () => fake).handle(t.interaction as never, [name], client);
        await fake.flush();
        expect(t.deferred).toEqual([{ flags: MessageFlags.Ephemeral }]);
        expect(t.edits).toMatchObject([{ content: name }]);
        expect(t.deleted()).toBe(0);
    }
});

test("Delete removes the message", async () => {
    const t = click(true);
    await welcomeComponent(views).handle(t.interaction as never, ["delete"], client);
    expect(t.deleted()).toBe(1);
    expect(t.edits).toEqual([]);
});

test("What can <bot> do? answers in private and keeps the message", async () => {
    const t = click(true);
    await welcomeComponent(views, undefined, async () => "s!").handle(t.interaction as never, ["about"], client);
    expect(JSON.stringify(t.replies)).toBe(JSON.stringify([buildAbout("s!")]));
    expect(JSON.stringify(t.replies)).toContain("`s!help`");
    expect((t.replies[0] as { flags: number }).flags & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(t.deleted()).toBe(0);
});

test("the welcome names the bot's owner for feedback, mentions nobody else, and leaves the line out without one", () => {
    const text = (ownerId: string, hasFeedback = false) =>
        JSON.stringify(buildWelcome("sora", ownerId, hasFeedback).components.map((c) => c.toJSON()));
    expect(text("42")).toContain("Feedback, bugs or ideas? Send a message to <@42>.");
    expect(buildWelcome("sora", "42").allowedMentions).toEqual({ parse: [], users: ["42"] });
    expect(text("")).not.toContain("Feedback");
    expect(text("42", true)).toContain("Found a bug or have an idea? Use `/feedback`.");
    expect(text("42", true)).not.toContain("<@42>");
});
