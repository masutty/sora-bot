import { expect, test } from "bun:test";
import { eventGuildId, eventTraceSubject, shouldRunEvent } from "./cog-loader";
import { cacheModule, registerToggle, setCachedModules } from "./modules/module-state";

test("eventTraceSubject reads userId/userTag/guildId off a Message-like first arg (.author)", () => {
    const message = { author: { id: "u1", username: "masutty" }, guildId: "g1" };
    expect(eventTraceSubject([message])).toEqual({ userId: "u1", userTag: "masutty", guildId: "g1" });
});

test("eventTraceSubject reads userId/userTag/guildId off an Interaction-like first arg (.user)", () => {
    const interaction = { user: { id: "u2", username: "someone" }, guildId: "g2" };
    expect(eventTraceSubject([interaction])).toEqual({ userId: "u2", userTag: "someone", guildId: "g2" });
});

test("eventTraceSubject omits guildId when the first arg has none (a DM, or the field is null)", () => {
    const message = { author: { id: "u1", username: "masutty" }, guildId: null };
    expect(eventTraceSubject([message])).toEqual({ userId: "u1", userTag: "masutty" });
});

test("eventTraceSubject returns {} for an event whose first arg exposes neither .user nor .author", () => {
    expect(eventTraceSubject([{ some: "shard-event-payload" }])).toEqual({});
});

test("eventTraceSubject returns {} for no args, or a non-object first arg", () => {
    expect(eventTraceSubject([])).toEqual({});
    expect(eventTraceSubject([42])).toEqual({});
    expect(eventTraceSubject([null])).toEqual({});
});

test("eventGuildId finds the server in any arg", () => {
    expect(eventGuildId([{ guildId: "g1" }])).toBe("g1");
    expect(eventGuildId([{ guild: { id: "g2" } }])).toBe("g2");
    expect(eventGuildId([new Map(), { guildId: "g3" }])).toBe("g3");
    expect(eventGuildId([{ guildId: null }])).toBeNull();
    expect(eventGuildId([])).toBeNull();
});

test("a cog that is off skips its events, except cleanup and those outside a server", () => {
    const toggle = { default: false, cleanupEvents: ["channelDelete" as const] };
    const cog = { name: "t-events", toggle };
    registerToggle(cog.name, toggle);
    try {
        expect(shouldRunEvent(cog, "messageCreate", [{ guildId: "g" }])).toBe(false);
        expect(shouldRunEvent(cog, "channelDelete", [{ guildId: "g" }])).toBe(true);
        expect(shouldRunEvent(cog, "messageCreate", [{ guildId: null }])).toBe(true);
        cacheModule("g", cog.name, true);
        expect(shouldRunEvent(cog, "messageCreate", [{ guildId: "g" }])).toBe(true);
    } finally {
        registerToggle(cog.name, undefined);
        setCachedModules([]);
    }
});
