import { expect, test } from "bun:test";
import { ChannelType, type Guild, MessageFlags } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { createFakeViewTransport, defineView } from "@/define";
import { sendWelcome, type WelcomeViews, welcomeComponent } from "./welcome.component";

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

function click(isAdmin: boolean) {
    const replies: unknown[] = [];
    const deferred: unknown[] = [];
    const edits: unknown[] = [];
    const interaction = {
        isButton: () => true,
        guild: { id: "g1" },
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
    return { interaction, replies, deferred, edits };
}

const named = (name: string) => () =>
    defineView<object, void, unknown>({ name: `test.${name}`, initial: () => ({}), render: () => ({ content: name }) });
const views: WelcomeViews = { setup: named("setup"), guide: named("guide") };

test("a member who isn't an administrator is refused", async () => {
    const t = click(false);
    await welcomeComponent(views).handle(t.interaction as never, ["setup"], client);
    expect(t.replies).toEqual([{ content: "Only administrators can use this.", flags: MessageFlags.Ephemeral }]);
    expect(t.edits).toEqual([]);
});

test("each button opens its menu privately", async () => {
    for (const name of ["setup", "guide"]) {
        const t = click(true);
        const fake = createFakeViewTransport();
        void welcomeComponent(views, () => fake).handle(t.interaction as never, [name], client);
        await fake.flush();
        expect(t.deferred).toEqual([{ flags: MessageFlags.Ephemeral }]);
        expect(t.edits).toMatchObject([{ content: name }]);
    }
});
