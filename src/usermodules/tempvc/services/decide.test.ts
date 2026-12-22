import { expect, test } from "bun:test";
import { defaultConfig } from "../settings";
import type { BlockRow, ChannelRow } from "../types";
import { decide } from "./decide";

const config = defaultConfig("g");
const channel = (id: string, at: number): ChannelRow => ({
    channel_id: id,
    guild_id: "g",
    owner_id: "u",
    creator_id: "u",
    number: 1,
    created_at: new Date(at),
});
const block: BlockRow = { guild_id: "g", user_id: "u", reason: null, blocked_by: "s", expires_at: null, notified: false };
const base = { config, block: null, owned: [], guildCount: 0, isStaff: false };

test("a block wins over everything, staff included", () => {
    expect(decide({ ...base, block, owned: [channel("a", 1)], isStaff: true })).toEqual({ kind: "blocked", block });
});

test("at the member limit, the newest owned channel is used", () => {
    expect(decide({ ...base, owned: [channel("new", 2), channel("old", 1)] })).toEqual({ kind: "existing", channelId: "new" });
});

test("at the server limit nothing is created", () => {
    expect(decide({ ...base, guildCount: 20 })).toEqual({ kind: "server_full" });
    expect(decide({ ...base, guildCount: 19 })).toEqual({ kind: "create" });
});

test("null limits never stop anyone", () => {
    const open = { ...config, member_limit: null, server_limit: null };
    expect(decide({ ...base, config: open, owned: [channel("a", 1)], guildCount: 400 })).toEqual({ kind: "create" });
});

test("staff skip both limits only while STAFF_BYPASS is on", () => {
    const over = { ...base, owned: [channel("a", 1)], guildCount: 20, isStaff: true };
    expect(decide(over)).toEqual({ kind: "create" });
    expect(decide({ ...over, config: { ...config, flags: { STAFF_BYPASS: false } } }).kind).toBe("existing");
});
