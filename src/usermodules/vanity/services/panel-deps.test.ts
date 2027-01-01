import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import * as connection from "@/database/connection";
import type * as PanelDepsModule from "./panel-deps";

// A copy: the mock must not leak into other test files of the same process.
const real = { ...connection };
const query = mock(async (_sql: string, _params?: unknown[]) => ({ rows: [] as unknown[], rowCount: 0 }));
mock.module("@/database/connection", () => ({ ...real, query }));
afterAll(() => mock.module("@/database/connection", () => real));

let createPanelDeps: typeof PanelDepsModule.createPanelDeps;
beforeAll(async () => {
    ({ createPanelDeps } = await import("./panel-deps"));
});

const { ViewChannel, SendMessages } = PermissionFlagsBits;

beforeEach(() => {
    query.mockClear();
});

function setup(userMay: bigint[], channelGuild = "g1") {
    const send = mock(async () => ({ id: "m1" }));
    const channel = {
        id: "c1",
        guild: { id: channelGuild },
        isSendable: () => true,
        isTextBased: () => true,
        permissionsFor: () => new PermissionsBitField(userMay),
        send,
    };
    const client = { channels: { fetch: async () => channel } };
    const guild = { id: "g1", members: { fetch: async () => ({ id: "u1" }) } };
    return { send, deps: createPanelDeps(client as never, guild as never) };
}

const REFUSAL = "You need **View Channel** and **Send Messages** in <#c1>.";

test("the button is posted where the person could write too", async () => {
    const { send, deps } = setup([ViewChannel, SendMessages]);
    expect(await deps.postIn("c1", "u1")).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
});

test("a channel the person can't see or write in, or of another server, is refused and nothing is posted", async () => {
    for (const { send, deps } of [setup([ViewChannel]), setup([SendMessages]), setup([ViewChannel, SendMessages], "g2")]) {
        expect(await deps.postIn("c1", "u1")).toBe(REFUSAL);
        expect(send).not.toHaveBeenCalled();
    }
    expect(query).not.toHaveBeenCalled();
});
