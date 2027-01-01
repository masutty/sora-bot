import { expect, test } from "bun:test";
import type { MessageCreateOptions, MessageEditOptions } from "discord.js";
import type { InsertNetworkAlertParams } from "../repository/network-posts.repository";
import type { InsertVoteHistoryParams } from "../repository/vote-history.repository";
import {
    type NetworkBallotRow,
    type NetworkGuildRow,
    type NetworkMirrorRow,
    type NetworkPostRow,
    NetworkStatus,
    VoteChoice,
} from "../types";
import {
    castNetworkBallot,
    closeDueNetworkVotes,
    closeNetworkVote,
    decideNetworkVote,
    type NetworkVoteDeps,
    refreshOpenMirrors,
    resolveNetworkVote,
} from "./network-vote.service";

const T0 = new Date("2026-10-02T12:00:00Z");
const REAL = VoteChoice.REAL;
const FAKE = VoteChoice.FAKE;

const b = (guild_id: string, choice: VoteChoice) => ({ guild_id, choice });

test("resolveNetworkVote: every person counts once, whatever server they voted from", () => {
    expect(resolveNetworkVote([b("g1", FAKE), b("g1", FAKE), b("g1", REAL), b("g2", FAKE)])).toEqual({
        status: "fake",
        scoreboard: { real: 1, fake: 3 },
    });
    const ballots = [b("big", FAKE), b("big", FAKE), b("big", FAKE), b("s1", REAL), b("s2", REAL)];
    expect(resolveNetworkVote(ballots).status).toBe("fake");
});

test("resolveNetworkVote: a single vote decides it", () => {
    expect(resolveNetworkVote([b("g1", REAL)]).status).toBe("real");
    expect(resolveNetworkVote([b("g1", FAKE)]).status).toBe("fake");
});

test("resolveNetworkVote: a tie, or no votes, is inconclusive", () => {
    expect(resolveNetworkVote([]).status).toBe("inconclusive");
    expect(resolveNetworkVote([b("g1", FAKE), b("g2", REAL)]).status).toBe("inconclusive");
});

function post(overrides: Partial<NetworkPostRow> = {}): NetworkPostRow {
    return {
        id: "p1",
        origin_guild_id: "gA",
        origin_name: "Guild A",
        origin_icon_url: null,
        invite_url: null,
        event_id: 1,
        finder_discord_id: "finder",
        biome: "GLITCHED",
        server_link: "https://www.roblox.com/share?code=C&type=Server",
        server_code: "C",
        simulated: false,
        relay_guild_ids: null,
        status: "published",
        publish_at: T0,
        published_at: T0,
        vote_status: "open",
        vote_closes_at: new Date(T0.getTime() + 60_000),
        vote_closed_by: null,
        vote_decided_by: null,
        created_at: T0,
        ...overrides,
    };
}

function guildRow(guildId: string, status = NetworkStatus.MEMBER): NetworkGuildRow {
    return {
        guild_id: guildId,
        status,
        forced: false,
        network_channel_id: `net-${guildId}`,
        staff_channel_id: "staff",
        staff_role_id: "role",
        announce_role_id: null,
        invite_url: null,
        requested_at: null,
        approved_at: null,
        decided_by: null,
        low_activity_checks: 0,
        last_activity_check: null,
        created_at: T0,
        updated_at: T0,
    };
}

function createFakeDeps(initial: NetworkPostRow = post(), opts: { bannedUsers?: string[]; guilds?: NetworkGuildRow[] } = {}) {
    let current = initial;
    const ballots: NetworkBallotRow[] = [];
    const guilds = new Map((opts.guilds ?? [guildRow("gA"), guildRow("gB"), guildRow("gC")]).map((g) => [g.guild_id, g]));
    const mirrors: NetworkMirrorRow[] = [
        { post_id: "p1", guild_id: "gB", channel_id: "net-gB", message_id: "m1", role_id: "ping-B" },
        { post_id: "p1", guild_id: "gC", channel_id: "net-gC", message_id: "m2", role_id: null },
    ];
    let clock = T0;
    const calls = {
        edits: [] as Array<{ mirror: NetworkMirrorRow; payload: MessageEditOptions }>,
        staff: [] as Array<{ guildId: string; content: string }>,
        ownerDms: [] as MessageCreateOptions[],
        alerts: [] as InsertNetworkAlertParams[],
        clearedAlerts: [] as Array<{ kind: string; postId: string }>,
        history: [] as InsertVoteHistoryParams[],
    };
    const deps: NetworkVoteDeps = {
        quickJoin: async () => false,
        getNetworkPost: async (id) => (id === current.id ? current : null),
        getNetworkGuild: async (id) => guilds.get(id) ?? null,
        isNetworkBanned: async (kind, id) => kind === "user" && (opts.bannedUsers ?? []).includes(id),
        insertNetworkBallot: async (postId, userId, guildId, choice) => {
            if (current.vote_status !== "open") return "closed";
            const existing = ballots.find((x) => x.post_id === postId && x.discord_user_id === userId);
            if (!existing) {
                ballots.push({ post_id: postId, discord_user_id: userId, guild_id: guildId, choice, changed: false, created_at: clock });
                return "inserted";
            }
            if (existing.choice === choice) return "unchanged";
            if (existing.changed) return "change_locked";
            Object.assign(existing, { choice, changed: true });
            return "changed";
        },
        getNetworkBallots: async () => ballots,
        getDueOpenNetworkVotes: async ({ now }) =>
            current.vote_status === "open" && current.vote_closes_at && current.vote_closes_at <= now ? [current] : [],
        closeNetworkVoteRow: async (_id, status, closedBy, decidedBy = null, from = "open") => {
            if (current.vote_status !== from) return null;
            current = { ...current, vote_status: status, vote_closed_by: closedBy, vote_decided_by: decidedBy };
            return current;
        },
        insertVoteHistory: async (p) => {
            calls.history.push(p);
        },
        getNetworkMirrors: async () => mirrors,
        editMirror: async (mirror, payload) => {
            calls.edits.push({ mirror, payload });
        },
        notifyStaff: async (row, content) => {
            calls.staff.push({ guildId: row.guild_id, content });
        },
        notifyOwners: async (payload) => {
            calls.ownerDms.push(payload);
        },
        insertNetworkAlert: async (a) => {
            calls.alerts.push(a);
        },
        deleteNetworkAlertsForPost: async (kind, postId) => {
            calls.clearedAlerts.push({ kind, postId });
        },
        now: () => clock,
    };
    return {
        deps,
        ballots,
        calls,
        current: () => current,
        setClock: (d: Date) => {
            clock = d;
        },
    };
}

test("castNetworkBallot: a member's vote records the server it was clicked in and returns the scoreboard", async () => {
    const { deps, ballots } = createFakeDeps();
    const result = await castNetworkBallot("p1", "u1", "gB", FAKE, false, deps);
    expect(result).toEqual({ kind: "ok", scoreboard: { real: 0, fake: 1 } });
    expect(ballots[0]).toMatchObject({ discord_user_id: "u1", guild_id: "gB" });
});

test("castNetworkBallot: the origin's members may vote, the finder may not", async () => {
    const { deps } = createFakeDeps();
    expect((await castNetworkBallot("p1", "u1", "gA", REAL, false, deps)).kind).toBe("ok");
    expect((await castNetworkBallot("p1", "finder", "gB", REAL, false, deps)).kind).toBe("finder");
});

test("castNetworkBallot: a finder who is an admin or owner of the server they click in may vote on their own find", async () => {
    const { deps, ballots } = createFakeDeps();
    expect((await castNetworkBallot("p1", "finder", "gB", REAL, true, deps)).kind).toBe("ok");
    expect(ballots).toHaveLength(1);
});

test("castNetworkBallot: one vote per person across servers, switched at most once", async () => {
    const { deps, ballots } = createFakeDeps();
    await castNetworkBallot("p1", "u1", "gB", REAL, false, deps);
    expect(await castNetworkBallot("p1", "u1", "gB", REAL, false, deps)).toEqual({ kind: "unchanged", scoreboard: { real: 1, fake: 0 } });
    expect(await castNetworkBallot("p1", "u1", "gC", FAKE, false, deps)).toEqual({ kind: "changed", scoreboard: { real: 0, fake: 1 } });
    expect((await castNetworkBallot("p1", "u1", "gB", REAL, false, deps)).kind).toBe("change_locked");
    expect(ballots).toEqual([expect.objectContaining({ guild_id: "gB", choice: FAKE, changed: true })]);
});

test("castNetworkBallot: banned users, non-member servers and closed votes are refused", async () => {
    expect((await castNetworkBallot("p1", "bad", "gB", REAL, false, createFakeDeps(post(), { bannedUsers: ["bad"] }).deps)).kind).toBe(
        "banned",
    );
    expect((await castNetworkBallot("p1", "u1", "gX", REAL, false, createFakeDeps().deps)).kind).toBe("not_member");
    const late = createFakeDeps();
    late.setClock(new Date(T0.getTime() + 60_000));
    expect((await castNetworkBallot("p1", "u1", "gB", REAL, false, late.deps)).kind).toBe("closed");
    expect((await castNetworkBallot("nope", "u1", "gB", REAL, false, createFakeDeps().deps)).kind).toBe("not_found");
});

test("closeDueNetworkVotes: a Fake verdict edits every Mirror once, pings the origin's staff, DMs the owners and records the alert", async () => {
    const fake = createFakeDeps();
    await castNetworkBallot("p1", "u1", "gB", FAKE, false, fake.deps);
    await castNetworkBallot("p1", "u2", "gC", FAKE, false, fake.deps);
    fake.setClock(new Date(T0.getTime() + 60_000));
    await closeDueNetworkVotes(fake.deps);

    expect(fake.current().vote_status).toBe("fake");
    expect(fake.calls.edits.map((e) => e.mirror.message_id).sort()).toEqual(["m1", "m2"]);
    expect(JSON.stringify(fake.calls.edits[0].payload.components)).toContain('"disabled":true');
    expect(fake.calls.staff).toHaveLength(1);
    expect(fake.calls.staff[0].guildId).toBe("gA");
    expect(fake.calls.ownerDms).toHaveLength(1);
    expect(fake.calls.alerts[0]).toMatchObject({ kind: "fake_verdict", guildId: "gA", discordUserId: "finder", postId: "p1" });

    await closeDueNetworkVotes(fake.deps);
    expect(fake.calls.edits).toHaveLength(2);
});

test("closeNetworkVote: a Real or inconclusive result alerts no one", async () => {
    const fake = createFakeDeps();
    await castNetworkBallot("p1", "u1", "gB", REAL, false, fake.deps);
    expect(await closeNetworkVote("p1", "owner", fake.deps)).toBe("ok");
    expect(fake.current()).toMatchObject({ vote_status: "real", vote_closed_by: "owner", vote_decided_by: null });
    expect(fake.calls.staff).toHaveLength(0);
    expect(fake.calls.ownerDms).toHaveLength(0);
});

test("closeNetworkVote: closing twice is already_closed and changes nothing", async () => {
    const fake = createFakeDeps();
    await closeNetworkVote("p1", "owner", fake.deps);
    expect(await closeNetworkVote("p1", "owner", fake.deps)).toBe("already_closed");
    expect(await closeNetworkVote("nope", "owner", fake.deps)).toBe("not_found");
});

test("castNetworkBallot: the first servers can vote while the post is still being sent to the rest", async () => {
    const { deps } = createFakeDeps(post({ status: "publishing", vote_closes_at: null }));
    expect((await castNetworkBallot("p1", "u1", "gB", REAL, false, deps)).kind).toBe("ok");
});

test("closeNetworkVote: the Fake verdict DM links the origin's name to its invite", async () => {
    const fake = createFakeDeps(post({ invite_url: "https://discord.gg/guilda" }));
    await castNetworkBallot("p1", "u1", "gB", FAKE, false, fake.deps);
    await castNetworkBallot("p1", "u2", "gC", FAKE, false, fake.deps);
    await closeNetworkVote("p1", null, fake.deps);
    expect(String(fake.calls.ownerDms[0].content)).toContain("[Guild A](https://discord.gg/guilda)");
});

test("closeNetworkVote: the closing edit keeps the biome's flavor text", async () => {
    const fake = createFakeDeps();
    await closeNetworkVote("p1", "owner", fake.deps);
    expect(JSON.stringify(fake.calls.edits[0].payload.components)).toContain("Unexpected error occurred. [Code 404]");
});

test("closeNetworkVote: each Mirror keeps the ping role it was sent with, and the edit pings nobody", async () => {
    const fake = createFakeDeps();
    await closeNetworkVote("p1", "owner", fake.deps);
    const byMessage = new Map(fake.calls.edits.map((e) => [e.mirror.message_id, e.payload]));
    expect(JSON.stringify(byMessage.get("m1")?.components)).toContain("<@&ping-B>");
    expect(JSON.stringify(byMessage.get("m2")?.components)).not.toContain("<@&");
    expect(byMessage.get("m1")?.allowedMentions).toEqual({ parse: [] });
});

test("closeNetworkVote: the origin's own Mirror keeps its Home badge after the close", async () => {
    const fake = createFakeDeps();
    const mirrors = await fake.deps.getNetworkMirrors("p1");
    mirrors.push({ post_id: "p1", guild_id: "gA", channel_id: "net-gA", message_id: "m3", role_id: null });
    await closeNetworkVote("p1", "owner", fake.deps);
    const byMessage = new Map(fake.calls.edits.map((e) => [e.mirror.message_id, JSON.stringify(e.payload.components)]));
    expect(byMessage.get("m3")).toContain("biomehunt:forward-info:0:0:1:1:p1");
    expect(byMessage.get("m1")).toContain("biomehunt:forward-info:0:0:1:0:p1");
});

test("decideNetworkVote: the bot owner's click closes the vote with their choice, whatever the ballots say", async () => {
    const fake = createFakeDeps();
    await castNetworkBallot("p1", "u1", "gB", REAL, false, fake.deps);
    expect(await decideNetworkVote("p1", "owner", FAKE, fake.deps)).toBe("ok");
    expect(fake.current()).toMatchObject({ vote_status: "fake", vote_closed_by: "owner", vote_decided_by: "owner" });
    expect(JSON.stringify(fake.calls.edits[0].payload.components)).toContain("Marked as fake by <@owner>");
});

test("decideNetworkVote: the bot owner can change a closed vote, and every Mirror shows the new result", async () => {
    const fake = createFakeDeps();
    await castNetworkBallot("p1", "u1", "gB", REAL, false, fake.deps);
    await closeNetworkVote("p1", null, fake.deps);
    fake.calls.edits.length = 0;
    expect(await decideNetworkVote("p1", "owner", FAKE, fake.deps)).toBe("ok");
    expect(fake.current()).toMatchObject({ vote_status: "fake", vote_decided_by: "owner" });
    expect(fake.calls.edits).toHaveLength(2);
    expect(JSON.stringify(fake.calls.edits[0].payload.components)).toContain("Marked as fake by <@owner>");
});

test("decideNetworkVote: deciding the result it already has changes nothing", async () => {
    const fake = createFakeDeps();
    await decideNetworkVote("p1", "owner", FAKE, fake.deps);
    fake.calls.edits.length = 0;
    expect(await decideNetworkVote("p1", "owner", FAKE, fake.deps)).toBe("ok");
    expect(fake.calls.edits).toHaveLength(0);
    expect(fake.calls.alerts).toHaveLength(1);
});

test("decideNetworkVote: overturning a Fake verdict drops its alert and tells the origin's staff", async () => {
    const fake = createFakeDeps();
    await castNetworkBallot("p1", "u1", "gB", FAKE, false, fake.deps);
    await closeNetworkVote("p1", null, fake.deps);
    expect(await decideNetworkVote("p1", "owner", REAL, fake.deps)).toBe("ok");
    expect(fake.current().vote_status).toBe("real");
    expect(fake.calls.clearedAlerts).toEqual([{ kind: "fake_verdict", postId: "p1" }]);
    expect(fake.calls.staff.at(-1)).toMatchObject({ guildId: "gA" });
    expect(fake.calls.staff.at(-1)?.content).toContain("no longer counts");
});

test("decideNetworkVote: a decision that lost the race to another one is already_decided", async () => {
    const fake = createFakeDeps();
    const close = fake.deps.closeNetworkVoteRow;
    fake.deps.closeNetworkVoteRow = async (id, status, closedBy, decidedBy, _from) => {
        await close(id, "real", "other-owner", "other-owner");
        return close(id, status, closedBy, decidedBy, "open");
    };
    expect(await decideNetworkVote("p1", "owner", FAKE, fake.deps)).toBe("already_decided");
    expect(fake.current()).toMatchObject({ vote_status: "real", vote_decided_by: "other-owner" });
});

test("decideNetworkVote: a Fake decision warns the origin's staff and records the alert, but DMs no owner", async () => {
    const fake = createFakeDeps();
    await decideNetworkVote("p1", "owner", FAKE, fake.deps);
    expect(fake.calls.staff[0].content).toContain("The bot owner marked");
    expect(fake.calls.alerts).toHaveLength(1);
    expect(fake.calls.ownerDms).toHaveLength(0);
});

test("closeNetworkVote records open -> result by whoever closed it; closing twice records once", async () => {
    const { deps, calls } = createFakeDeps();
    await closeNetworkVote("p1", null, deps);
    await closeNetworkVote("p1", "owner-1", deps);
    expect(calls.history).toEqual([{ kind: "network", voteId: "p1", fromStatus: "open", toStatus: "inconclusive", byDiscordId: null }]);

    const owner = createFakeDeps();
    await closeNetworkVote("p1", "owner-1", owner.deps);
    expect(owner.calls.history[0]?.byDiscordId).toBe("owner-1");
});

test("decideNetworkVote records the status it read -> the new one, by the owner; a lost CAS or a no-op records nothing", async () => {
    const { deps, calls } = createFakeDeps();
    await decideNetworkVote("p1", "owner-1", REAL, deps);
    await decideNetworkVote("p1", "owner-1", FAKE, deps);
    await decideNetworkVote("p1", "owner-1", FAKE, deps);
    expect(calls.history.map((h) => [h.fromStatus, h.toStatus, h.byDiscordId])).toEqual([
        ["open", "real", "owner-1"],
        ["real", "fake", "owner-1"],
    ]);

    deps.closeNetworkVoteRow = async () => null;
    await decideNetworkVote("p1", "owner-2", REAL, deps);
    expect(calls.history).toHaveLength(2);
});

test("a failing history write never undoes a Network decision", async () => {
    const { deps } = createFakeDeps();
    deps.insertVoteHistory = async () => {
        throw new Error("db down");
    };
    expect(await decideNetworkVote("p1", "owner-1", REAL, deps)).toBe("ok");
});

test("refreshOpenMirrors: every Mirror of an open vote gets the live count, and a closed vote is left alone", async () => {
    const fake = createFakeDeps();
    await castNetworkBallot("p1", "u1", "gB", REAL, false, fake.deps);
    await castNetworkBallot("p1", "u2", "gC", FAKE, false, fake.deps);
    await castNetworkBallot("p1", "u3", "gC", FAKE, false, fake.deps);

    await refreshOpenMirrors("p1", fake.deps);
    expect(fake.calls.edits.map((e) => e.mirror.message_id).sort()).toEqual(["m1", "m2"]);
    const body = JSON.stringify(fake.calls.edits[0].payload.components);
    expect(body).toContain('"label":"1"');
    expect(body).toContain('"label":"2"');
    expect(body).toContain('"disabled":false');

    await closeNetworkVote("p1", "owner", fake.deps);
    fake.calls.edits.length = 0;
    await refreshOpenMirrors("p1", fake.deps);
    expect(fake.calls.edits).toHaveLength(0);
});
