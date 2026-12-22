import { expect, test } from "bun:test";
import { PermissionsBitField } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { createTempVcEvents } from "./events";
import type { RoomService } from "./services/room.service";

const client = {} as BotClient;

function setup(fail = false) {
    const calls: string[] = [];
    const record = (name: string) => async (first: unknown, second?: unknown) => {
        calls.push(`${name} ${typeof first === "string" ? first : (second as string)}`);
        if (fail) throw new Error("boom");
    };
    const service = {
        joined: record("joined"),
        left: record("left"),
        channelDeleted: record("deleted"),
        reconcile: record("reconcile"),
        memberGone: record("gone"),
    } as unknown as RoomService;
    return { calls, events: createTempVcEvents({ service: () => service }) };
}

const member = {
    id: "u",
    guild: { id: "g" },
    user: { username: "ana", bot: false },
    displayName: "Ana",
    permissions: new PermissionsBitField(),
};
const voice = (channelId: string | null) => ({ channelId, member, id: "u", guild: { id: "g" } }) as never;

test("a mute or deafen in the same channel does nothing", async () => {
    const t = setup();
    await t.events.voiceStateUpdate(client, voice("a"), voice("a"));
    expect(t.calls).toEqual([]);
});

test("a move leaves the old channel, then joins the new one", async () => {
    const t = setup();
    await t.events.voiceStateUpdate(client, voice("a"), voice("b"));
    expect(t.calls).toEqual(["left a", "joined b"]);
    await t.events.voiceStateUpdate(client, voice("b"), voice(null));
    expect(t.calls).toEqual(["left a", "joined b", "left b"]);
});

test("a failure is logged, and a failed leave does not stop the join", async () => {
    const t = setup(true);
    await t.events.voiceStateUpdate(client, voice("a"), voice("b"));
    expect(t.calls).toEqual(["left a", "joined b"]);
});

test("deleted channels and servers coming back reach the service", async () => {
    const t = setup();
    await t.events.channelDelete(client, { id: "c" } as never);
    await t.events.guildAvailable(client, { id: "g" } as never);
    await t.events.guildCreate(client, { id: "g2" } as never);
    await t.events.guildMemberRemove(client, { id: "u", guild: { id: "g" } } as never);
    expect(t.calls).toEqual(["deleted c", "reconcile g", "reconcile g2", "gone g"]);
});
