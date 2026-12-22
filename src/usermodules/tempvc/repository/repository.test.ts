import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as connection from "@/database/connection";
import { defaultConfig, flagOn } from "../settings";
import * as blocks from "./blocks.repository";
import * as channels from "./channels.repository";
import * as guilds from "./guilds.repository";

const calls: Array<{ sql: string; params: unknown[] }> = [];
let script: Array<{ match: string; rows: unknown[] }> = [];

const run = async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    const rows = script.find((entry) => sql.includes(entry.match))?.rows ?? [];
    return { rows, rowCount: rows.length };
};

/* A spy, not mock.module: bun shares one module registry across test files. */
let spy: { mockRestore: () => void };
beforeAll(() => {
    spy = spyOn(connection, "query").mockImplementation(run as never);
});
afterAll(() => spy.mockRestore());
beforeEach(() => {
    calls.length = 0;
    script = [];
});

test("getConfig falls back to the defaults", async () => {
    expect(await guilds.getConfig("g")).toEqual({
        guild_id: "g",
        member_limit: 1,
        server_limit: 20,
        empty_delay_s: 0,
        name_mode: "members",
        name_template: "{user_display}'s channel",
        alert_channel_id: null,
        flags: {},
        owner_perms: ["MoveMembers", "SetVoiceChannelStatus"],
    });
});

test("updateConfig writes null and touches only the given column", async () => {
    script = [{ match: "UPDATE tc_guilds", rows: [{ guild_id: "g", member_limit: null }] }];
    expect(await guilds.updateConfig("g", { member_limit: null })).toMatchObject({ member_limit: null });
    expect(calls[0]?.sql).toContain("ON CONFLICT (guild_id) DO NOTHING");
    expect(calls[1]?.sql).toContain("SET member_limit = $2 WHERE guild_id = $1");
    expect(calls[1]?.params).toEqual(["g", null]);
});

test("updateConfig stores flags as JSON", async () => {
    script = [{ match: "UPDATE tc_guilds", rows: [{ guild_id: "g" }] }];
    await guilds.updateConfig("g", { flags: { LOG_CHANNELS: true } });
    expect(calls[1]?.params).toEqual(["g", '{"LOG_CHANNELS":true}']);
});

test("expired blocks are never read", async () => {
    await blocks.getBlock("g", "u");
    await blocks.listBlocks("g");
    for (const call of calls) expect(call.sql).toContain("expires_at IS NULL OR expires_at > NOW()");
});

test("saveBlock replaces the old block and asks for a new notice", async () => {
    await blocks.saveBlock({ guild_id: "g", user_id: "u", reason: null, blocked_by: null, expires_at: null });
    expect(calls[0]?.sql).toContain("ON CONFLICT (guild_id, user_id)");
    expect(calls[0]?.sql).toContain("notified = FALSE");
    expect(calls[0]?.params).toEqual(["g", "u", null, null, null]);
});

test("removeBlock says whether there was one", async () => {
    expect(await blocks.removeBlock("g", "u")).toBe(false);
    script = [{ match: "DELETE FROM tc_blocks", rows: [{ user_id: "u" }] }];
    expect(await blocks.removeBlock("g", "u")).toBe(true);
});

test("insertChannel passes every column in order", async () => {
    script = [{ match: "INSERT INTO tc_channels", rows: [{ channel_id: "c" }] }];
    await channels.insertChannel({ channel_id: "c", guild_id: "g", owner_id: "o", creator_id: "m", number: 2 });
    expect(calls[0]?.params).toEqual(["c", "g", "o", "m", 2]);
});

test("a stored flag wins over its default", () => {
    const config = defaultConfig("g");
    expect(flagOn(config, "COPY_GENERATOR")).toBe(true);
    expect(flagOn(config, "LOG_CHANNELS")).toBe(false);
    expect(flagOn({ ...config, flags: { COPY_GENERATOR: false } }, "COPY_GENERATOR")).toBe(false);
});
