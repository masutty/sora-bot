import { expect, test } from "bun:test";
import { createFakeViewTransport } from "@/define";
import { settings } from "../settings";
import type { HeldLogRow } from "../types";
import { HELD_LOGS_PER_PAGE, type HeldLogsDeps, heldLogsView } from "./held-logs.view";

const ADMIN = "admin-1";

const row = (id: number, over: Partial<HeldLogRow> = {}): HeldLogRow => ({
    id,
    guild_id: "g1",
    title: `Problem ${id}`,
    body: "It broke.",
    footer: null,
    dedup_key: null,
    created_at: new Date(1_700_000_000_000),
    ...over,
});

async function open(items: HeldLogRow[], channelId: string | null = null) {
    const world = { items, cleared: [] as number[][] };
    const deps: HeldLogsDeps = {
        load: async () => [...world.items],
        logChannelId: async () => channelId,
        clear: async (_guildId, ids) => {
            world.cleared.push(ids);
            world.items = world.items.filter((i) => !ids.includes(i.id));
        },
    };
    const fake = createFakeViewTransport();
    void fake.run(heldLogsView(deps), { guildId: "g1" }, ADMIN);
    await fake.flush();
    return { world, fake, json: () => JSON.stringify(fake.lastPayload()) };
}

test("says so when there is nothing, without a button to delete", async () => {
    const { json } = await open([]);
    expect(json()).toContain("There are no logs.");
    expect(json()).toContain("**Log channel:** Not set");
    expect(json()).not.toContain("Delete all");
});

test("shows one page, newest first, with the footer", async () => {
    const items = Array.from({ length: HELD_LOGS_PER_PAGE + 1 }, (_, i) => row(i + 1, { footer: "Error ID: `abc`" }));
    const { json } = await open(items, "c1");
    expect(json()).toContain("**Log channel:** <#c1>");
    expect(json()).toContain("**Problem 1** <t:1700000000:R>\\nIt broke.\\n-# Error ID: `abc`");
    expect(json()).not.toContain(`Problem ${HELD_LOGS_PER_PAGE + 1}`);
});

test("a page of the longest entries fits in a message", async () => {
    const { title, body } = { title: "t".repeat(settings.heldLogs.titleChars), body: "b".repeat(settings.heldLogs.bodyChars) };
    const { fake } = await open(Array.from({ length: HELD_LOGS_PER_PAGE }, (_, i) => row(i, { title, body, footer: "f".repeat(60) })));
    const contents = [...JSON.stringify(fake.lastPayload()).matchAll(/"content":"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
    expect(contents.join("").length).toBeLessThan(4000);
});

test("deletes the listed ones after a confirmation", async () => {
    const { world, fake, json } = await open([row(1), row(2)]);
    await fake.emit(fake.click("clear", ADMIN));
    expect(world.cleared).toEqual([]);
    await fake.emit(fake.click("yes", ADMIN));
    expect(world.cleared).toEqual([[1, 2]]);
    expect(json()).toContain("There are no logs.");
});
