import { expect, test } from "bun:test";
import { defaultConfig, type Kind, type MessageConfig } from "../types";
import { createWelcomeEvents } from "./events.service";

const client = {} as never;

interface Sent {
    content?: string;
    allowedMentions?: unknown;
}

function setup(over: Partial<MessageConfig> = {}) {
    const sent: Sent[] = [];
    const errors: Error[] = [];
    const cleared: string[][] = [];
    const state = { fail: false };
    const channel = {
        isSendable: () => true,
        send: async (payload: Sent) => {
            if (state.fail) throw new Error("Missing Access");
            sent.push(payload);
        },
    };
    const events = createWelcomeEvents({
        load: async (_guild: string, kind: Kind) => ({ ...defaultConfig(kind), enabled: true, channelId: "c1", style: "plain", ...over }),
        clearChannel: async (guild, id) => void cleared.push([guild, id]),
        logError: (err) => errors.push(err),
    });
    const guild = { id: "g1", name: "Home", memberCount: 3, channels: { cache: new Map([["c1", channel]]) } };
    const member = (user: Record<string, unknown> = {}, nickname: string | null = null) =>
        ({
            id: "111",
            nickname,
            guild,
            user: { id: "111", partial: false, username: "ana", globalName: "Ana", ...user },
            displayAvatarURL: () => "https://cdn.test/a.png",
        }) as never;
    return { events, sent, errors, cleared, state, member };
}

test("a join pings only the new member", async () => {
    const { events, sent, member } = setup({ template: "{user} @everyone" });
    await events.guildMemberAdd(client, member());
    expect(sent[0]).toEqual({ content: "<@111> @everyone", allowedMentions: { parse: [], users: ["111"] } });
});

test("a leave mentions them without pinging", async () => {
    const { events, sent, member } = setup({ template: "{user}" });
    await events.guildMemberRemove(client, member({}, "Nick"));
    expect(sent[0]).toEqual({ content: expect.stringMatching(/^<@\d+>$/), allowedMentions: { parse: [] } });
});

test("bots count too", async () => {
    const { events, sent, member } = setup();
    await events.guildMemberAdd(client, member({ bot: true }));
    await events.guildMemberRemove(client, member({ bot: true }));
    expect(sent).toHaveLength(2);
});

test("a partial member whose user can't be fetched still gets a goodbye", async () => {
    const { events, sent, member } = setup({ template: "{userdisplay} {username}" });
    const partial = { partial: true, username: null, globalName: null, fetch: async () => Promise.reject(new Error("Unknown User")) };
    await events.guildMemberRemove(client, member(partial));
    expect(sent[0]?.content).toBe("111 111");
});

test("a partial user is fetched", async () => {
    const { events, sent, member } = setup({ template: "{username}" });
    await events.guildMemberRemove(client, member({ partial: true, fetch: async () => ({ id: "111", username: "fetched" }) }));
    expect(sent[0]?.content).toBe("fetched");
});

test("off or without a channel, nothing is sent", async () => {
    for (const over of [{ enabled: false }, { channelId: null }]) {
        const { events, sent, errors, member } = setup(over);
        await events.guildMemberAdd(client, member());
        expect(sent).toEqual([]);
        expect(errors).toEqual([]);
    }
});

test("a failure is logged once until a send works again", async () => {
    const { events, errors, state, member } = setup();
    state.fail = true;
    await events.guildMemberAdd(client, member());
    await events.guildMemberAdd(client, member());
    expect(errors).toHaveLength(1);
    state.fail = false;
    await events.guildMemberAdd(client, member());
    state.fail = true;
    await events.guildMemberAdd(client, member());
    expect(errors).toHaveLength(2);
});

test("a missing channel or a database error never throws out of the event", async () => {
    const { events, errors, member } = setup({ channelId: "gone" });
    await events.guildMemberAdd(client, member());
    expect(errors).toHaveLength(1);
    const broken = createWelcomeEvents({
        load: async () => Promise.reject(new Error("db down")),
        clearChannel: async () => Promise.reject(new Error("db down")),
        logError: (err) => errors.push(err),
    });
    await broken.guildMemberRemove(client, member());
    await broken.channelDelete(client, { id: "c1", guildId: "g1" });
    expect(errors).toHaveLength(3);
});

test("deleting a channel clears it, and a DM channel is ignored", async () => {
    const { events, cleared } = setup();
    await events.channelDelete(client, { id: "c1", guildId: "g1" });
    await events.channelDelete(client, { id: "dm" });
    expect(cleared).toEqual([["g1", "c1"]]);
});
