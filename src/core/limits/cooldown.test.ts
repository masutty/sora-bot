import { afterEach, beforeEach, expect, test } from "bun:test";
import { config } from "@/config";
import type { CommandDefinition } from "@/types";
import { UserFacingError } from "../command/user-facing-error";
import { commandCooldown, takeClickSlot, takeCommandSlot, takeCooldown, useCooldown, waitText } from "./cooldown";
import { CooldownStore, cooldownStore } from "./cooldown-store";

beforeEach(() => cooldownStore.clear());
afterEach(() => cooldownStore.clear());

const rule = { key: "t", windowMs: 10_000 };

test("a use is refused until the window passes, and the refusal says how long", () => {
    expect(takeCooldown(rule, { userId: "a" }, 1_000)).toEqual({ ok: true });
    expect(takeCooldown(rule, { userId: "a" }, 4_000)).toEqual({ ok: false, waitMs: 7_000, first: true });
    expect(takeCooldown(rule, { userId: "a" }, 5_000)).toEqual({ ok: false, waitMs: 6_000, first: false });
    expect(takeCooldown(rule, { userId: "b" }, 5_000)).toEqual({ ok: true });
    expect(takeCooldown(rule, { userId: "a" }, 11_000)).toEqual({ ok: true });
});

test("server scope is shared in the server, and counts per user in a DM", () => {
    const shared = { ...rule, scope: "server" as const };
    expect(takeCooldown(shared, { userId: "a", guildId: "g" }, 0).ok).toBe(true);
    expect(takeCooldown(shared, { userId: "b", guildId: "g" }, 1).ok).toBe(false);
    expect(takeCooldown(shared, { userId: "b", guildId: "h" }, 1).ok).toBe(true);
    expect(takeCooldown(shared, { userId: "b" }, 1).ok).toBe(true);
});

test("bot owners are never counted", () => {
    config.bot.ownerIds.push("boss");
    try {
        for (let i = 0; i < 50; i++) expect(takeCooldown(rule, { userId: "boss" }, 0).ok && takeCommandSlot("boss", 0).ok).toBe(true);
        expect(cooldownStore.size).toBe(0);
    } finally {
        config.bot.ownerIds.pop();
    }
});

test("5 commands in 10 s and 30 in a minute, and a refused one fills neither window", () => {
    for (let i = 0; i < 5; i++) expect(takeCommandSlot("a", 0).ok).toBe(true);
    for (let i = 0; i < 40; i++) expect(takeCommandSlot("a", 1).ok).toBe(false);
    for (let at = 10_000; at <= 50_000; at += 10_000) for (let i = 0; i < 5; i++) expect(takeCommandSlot("a", at).ok).toBe(true);
    // 30 in the last minute: the 10 s window is free again, the minute is not.
    expect(takeCommandSlot("a", 59_999)).toMatchObject({ ok: false });
    expect(takeCommandSlot("a", 60_000)).toMatchObject({ ok: true });
});

test("one click seen by the router and a View's collector counts once", () => {
    for (let i = 0; i < 15; i++) {
        const click = { user: { id: "a" } };
        expect(takeClickSlot(click, 0).ok && takeClickSlot(click, 0).ok).toBe(true);
    }
    const over = { user: { id: "a" } };
    expect(takeClickSlot(over, 0)).toBe(takeClickSlot(over, 0));
    expect(takeClickSlot(over, 0)).toMatchObject({ ok: false, first: true });
});

test("the store forgets old windows and never passes its size", () => {
    const store = new CooldownStore(100);
    const use = (key: string, now: number) => store.take([{ key, uses: 1, windowMs: 1_000 }], now);
    for (let i = 0; i < 1_000; i++) use(`k${i}`, 0);
    expect(store.size).toBe(100);
    use("late", 61_000);
    expect(store.size).toBe(1);
});

test("useCooldown throws, and only asks with charge: false", () => {
    useCooldown(rule, { userId: "a" }, { charge: false });
    useCooldown(rule, { userId: "a" });
    expect(() => useCooldown(rule, { userId: "a" }, { charge: false })).toThrow(UserFacingError);
});

test("the most specific rule of a command wins, and a group's rule is shared", () => {
    const def = {
        name: "c",
        cooldown: { windowMs: 1 },
        subcommandCooldowns: { set: { windowMs: 2 }, "set:one": { windowMs: 3 } },
    } as unknown as CommandDefinition;
    expect(commandCooldown(def, null)).toEqual({ windowMs: 1, key: "command:c" });
    expect(commandCooldown(def, "set:two")).toEqual({ windowMs: 2, key: "command:c:set" });
    expect(commandCooldown(def, "set:one")).toEqual({ windowMs: 3, key: "command:c:set:one" });
    expect(commandCooldown({ name: "d" } as CommandDefinition, "x")).toBeNull();
});

test("waits are said in the unit that fits", () => {
    expect([1, 1_000, 61_000, 300_000, 7_200_000].map(waitText)).toEqual(["1 second", "1 second", "61 seconds", "5 minutes", "2 hours"]);
});
