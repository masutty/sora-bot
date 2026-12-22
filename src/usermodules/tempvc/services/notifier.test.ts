import { expect, test } from "bun:test";
import { defaultConfig } from "../settings";
import type { BlockRow } from "../types";
import type { MemberInfo } from "./gateway";
import { createNotifier } from "./notifier";

const member: MemberInfo = { id: "u", guildId: "g", userName: "ana", displayName: "Ana", isStaff: false, isBot: false };
const block: BlockRow = { guild_id: "g", user_id: "u", reason: null, blocked_by: "s", expires_at: null, notified: false };

type Sent = { to: string; text: string; allowedMentions: unknown };

function setup(opts: { dmFails?: boolean; sendFails?: boolean } = {}) {
    const dms: Sent[] = [];
    const posts: Sent[] = [];
    let now = 0;
    const read = (to: string, payload: { components: { toJSON(): unknown }[]; allowedMentions?: unknown }): Sent => ({
        to,
        text: JSON.stringify(payload.components.map((c) => c.toJSON())),
        allowedMentions: payload.allowedMentions,
    });
    const notifier = createNotifier({
        guildName: () => "Sora",
        dm: async (id, payload) => {
            if (opts.dmFails) throw new Error("closed");
            dms.push(read(id, payload));
        },
        send: async (id, payload) => {
            if (opts.sendFails) throw new Error("no access");
            posts.push(read(id, payload));
        },
        now: () => now,
    });
    return { notifier, dms, posts, advance: (ms: number) => (now += ms) };
}

test("a permanent block without a reason says neither until nor reason", async () => {
    const t = setup();
    await t.notifier.blocked(member, "gen", block);
    expect(t.dms).toHaveLength(1);
    expect(t.dms[0]?.text).toContain("You can't create voice channels in **Sora**.");
    expect(t.dms[0]?.text).not.toContain("until");
    expect(t.dms[0]?.text).not.toContain("Reason");
    expect(t.posts).toHaveLength(0);
});

test("a timed block shows when it ends and why", async () => {
    const t = setup();
    await t.notifier.blocked(member, "gen", { ...block, expires_at: new Date(60_000), reason: "Spam" });
    expect(t.dms[0]?.text).toContain("until <t:60:f>");
    expect(t.dms[0]?.text).toContain("**Reason:** Spam");
});

test("with DMs closed, the notice goes to the generator's chat and pings only that member", async () => {
    const t = setup({ dmFails: true });
    await t.notifier.blocked(member, "gen", block);
    expect(t.posts[0]?.to).toBe("gen");
    expect(t.posts[0]?.text).toContain("<@u>");
    expect(t.posts[0]?.allowedMentions).toEqual({ users: ["u"] });
});

test("refused is said at most once per 10 minutes per member", async () => {
    const t = setup();
    await t.notifier.refused(member, "gen", "server_full");
    await t.notifier.refused(member, "gen", "failed");
    expect(t.dms).toHaveLength(1);
    await t.notifier.refused({ ...member, id: "other" }, "gen", "failed");
    expect(t.dms).toHaveLength(2);
    t.advance(10 * 60_000);
    await t.notifier.refused(member, "gen", "failed");
    expect(t.dms).toHaveLength(3);
});

test("alert and log need an alert channel, and log also needs its flag", async () => {
    const t = setup();
    const config = defaultConfig("g");
    await t.notifier.antispamBlock(config, "u", new Date(60_000));
    await t.notifier.alert(config, "x");
    await t.notifier.log({ ...config, flags: { LOG_CHANNELS: true } }, "x");
    await t.notifier.log({ ...config, alert_channel_id: "staff" }, "x");
    expect(t.posts).toHaveLength(0);
    await t.notifier.antispamBlock({ ...config, alert_channel_id: "staff" }, "u", new Date(60_000));
    await t.notifier.log({ ...config, alert_channel_id: "staff", flags: { LOG_CHANNELS: true } }, "created");
    expect(t.posts.map((p) => p.to)).toEqual(["staff", "staff"]);
    expect(t.posts[0]?.text).toContain("<@u> created 5 short-lived channels in 10 minutes.");
    expect(t.posts[0]?.allowedMentions).toEqual({ parse: [] });
});

test("a failed send never rejects", async () => {
    const t = setup({ dmFails: true, sendFails: true });
    await t.notifier.blocked(member, "gen", block);
    await t.notifier.alert({ ...defaultConfig("g"), alert_channel_id: "staff" }, "x");
    expect(t.posts).toHaveLength(0);
});

test("staff hear about failed channels at most once per 10 minutes per server", async () => {
    const t = setup();
    const config = { ...defaultConfig("g"), alert_channel_id: "staff" };
    await t.notifier.failure(config, "u", "gen");
    await t.notifier.failure(config, "other", "gen");
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0]?.text).toContain("<#gen>");
    await t.notifier.failure({ ...config, guild_id: "g2" }, "u", "gen");
    t.advance(10 * 60_000);
    await t.notifier.failure(config, "u", "gen");
    expect(t.posts).toHaveLength(3);
});
