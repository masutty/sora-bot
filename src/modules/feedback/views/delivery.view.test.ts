import { expect, test } from "bun:test";
import type { Client } from "discord.js";
import { createFakeViewTransport } from "@/define";
import { textOf } from "../feedback.test-utils";
import type { Delivery } from "../repository/delivery.repository";
import { targetOf } from "../services/delivery";
import { type ChannelCheck, deliveryView } from "./delivery.view";

const OK: ChannelCheck = { missing: [], isPublic: false };

async function open(start: Partial<Delivery> = {}, check: ChannelCheck | null = OK) {
    let saved: Delivery = { enabled: true, dm_owner: true, channel_id: null, ...start };
    const calls: string[] = [];
    const fake = createFakeViewTransport();
    const view = deliveryView({} as Client, {
        get: () => saved,
        change: async (next) => {
            saved = { ...saved, ...next };
        },
        check: async () => check,
        flush: async () => void calls.push("flush"),
        syncCommands: async () => void calls.push("sync"),
        ownerId: "owner",
    });
    void fake.run(view, undefined, "owner");
    await fake.flush();
    return { fake, calls, saved: () => saved, text: () => textOf(fake.lastPayload()) };
}

test("a channel first, then the owner's DMs, then nowhere", () => {
    const base = { enabled: true, dm_owner: true, channel_id: null };
    expect(targetOf({ ...base, channel_id: "5" }, "owner")).toEqual({ kind: "channel", channelId: "5" });
    expect(targetOf(base, "owner")).toEqual({ kind: "dm", userId: "owner" });
    expect(targetOf({ ...base, dm_owner: false }, "owner")).toBeNull();
    expect(targetOf(base, undefined)).toBeNull();
});

test("picking a channel sends what was waiting, and clearing it goes back to the DMs", async () => {
    const { fake, calls, saved, text } = await open();
    expect(text()).toContain("**Goes to:** <@owner>'s DMs");
    await fake.emit(fake.click("channel", "owner", ["55"]));
    expect(text()).toContain("**Goes to:** <#55>");
    expect(calls).toEqual(["flush"]);
    await fake.emit(fake.click("channel", "owner", []));
    expect(saved().channel_id).toBeNull();
    await fake.emit(fake.click("dm", "owner"));
    expect(text()).toContain("nowhere, it stays saved here");
});

test("a channel the bot can't use is refused, and a public one is saved with a warning", async () => {
    for (const check of [null, { missing: ["Attach Files"], isPublic: false }]) {
        const { fake, saved } = await open({}, check);
        await fake.emit(fake.click("channel", "owner", ["55"]));
        expect(fake.notifies).toHaveLength(1);
        expect(saved().channel_id).toBeNull();
    }
    const { fake, saved } = await open({}, { missing: [], isPublic: true });
    await fake.emit(fake.click("channel", "owner", ["55"]));
    expect(fake.notifies[0]?.content).toContain("Everyone in the server can see <#55>");
    expect(saved().channel_id).toBe("55");
});

test("the switch for all feedback also updates Discord's command list", async () => {
    const { fake, calls, text } = await open();
    await fake.emit(fake.click("enabled", "owner"));
    expect(text()).toContain("**Feedback:** off");
    expect(calls).toContain("sync");
});
