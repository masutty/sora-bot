import { expect, spyOn, test } from "bun:test";
import type { BotClient } from "@/core/bot-client";
import { Logger } from "@/utils/logging";
import type { InsertVoteHistoryParams } from "../repository/vote-history.repository";
import type { BallotWriteResult, BiomeRewardRow, BiomeVoteBallotRow, BiomeVoteRow, UserRow } from "../types";
import { VoteChoice, VoteStatus } from "../types";
import { adminDecide, castBallot, closeDueVotes, openVote, resolveVote, type VoteServiceDeps } from "./biome-vote.service";
import type { RevertedRewards } from "./fake-find.service";
import type { GuildLogEntry } from "./guild-log.service";

// ─── Fakes ──────────────────────────────────────────────────────────────────────────────────────

function fakeUser(overrides: Partial<UserRow> = {}): UserRow {
    return {
        id: 1,
        guild_id: "g1",
        discord_user_id: "finder",
        current_status: "active",
        last_activity_at: null,
        activity_grace_until: null,
        activity_grace_biome: null,
        paused_at: null,
        auto_delete_clock_from: null,
        created_at: new Date(),
        seeds: 0,
        xp: 0,
        flower: null,
        webhook_regenerated_at: null,
        left_at: null,
        ...overrides,
    };
}

/**
 * An in-memory `VoteServiceDeps` - never touches the DB. `closeVote` mimics the repository's real
 * compare-and-set contract (only writes, and returns non-null, when the row's CURRENT status still
 * matches `expectedStatus`) so tests can exercise the same race the real UPDATE...WHERE guards
 * against. `calls` records every reward/revert/delete invocation.
 */
function createFakeDeps(seedUsers: UserRow[] = [fakeUser()]) {
    const votes = new Map<string, BiomeVoteRow>();
    const ballots = new Map<string, BiomeVoteBallotRow[]>();
    const users = new Map(seedUsers.map((u) => [u.id, u]));
    const rewardedEventIds = new Set<number>();
    const calls = {
        grantBiomeReward: [] as Array<{ guildId: string; userId: number; eventId: number; biome: string }>,
        revertBiomeRewards: [] as Array<{ userId: number; eventIds: number[] }>,
        revokeOrphanedBadges: [] as Array<{ guildId: string; userId: number }>,
        history: [] as InsertVoteHistoryParams[],
        logged: [] as GuildLogEntry[],
        reported: [] as Array<{ status: VoteStatus; reverted: RevertedRewards }>,
    };

    const deps: VoteServiceDeps = {
        insertVote: async (params) => {
            const row: BiomeVoteRow = {
                id: params.id,
                guild_id: params.guildId,
                event_id: params.eventId,
                finder_user_id: params.finderUserId,
                channel_id: params.channelId,
                message_id: params.messageId,
                biome: params.biome,
                role_id: params.roleId,
                server_link: params.serverLink,
                jump_link: params.jumpLink,
                find_count: params.findCount,
                finder_discord_id: params.finderDiscordId,
                server_find_count: params.serverFindCount,
                last_seen_in_server_at: params.lastSeenInServerAt,
                fake_reported_at: null,
                delayed_channel_id: null,
                delayed_message_id: null,
                delayed_role_id: null,
                status: VoteStatus.OPEN,
                decided_by: null,
                closes_at: params.closesAt,
                created_at: new Date(),
                decided_at: null,
            };
            votes.set(row.id, row);
            ballots.set(row.id, []);
            return row;
        },
        getVoteById: async (id) => votes.get(id) ?? null,
        getOpenVotesPastClose: async ({ now }) => [...votes.values()].filter((v) => v.status === VoteStatus.OPEN && v.closes_at <= now),
        insertBallot: async (voteId, userId, choice): Promise<BallotWriteResult> => {
            const vote = votes.get(voteId);
            if (!vote || vote.status !== VoteStatus.OPEN) return "closed";
            const list = ballots.get(voteId) ?? [];
            const existing = list.find((b) => b.user_id === userId);
            if (existing) {
                if (existing.choice === choice) return "unchanged";
                if (existing.changed) return "change_locked";
                Object.assign(existing, { choice, changed: true });
                return "changed";
            }
            list.push({ vote_id: voteId, user_id: userId, choice, changed: false, created_at: new Date() });
            ballots.set(voteId, list);
            return "inserted";
        },
        getBallotsForVote: async (voteId) => ballots.get(voteId) ?? [],
        closeVote: async (voteId, expectedStatus, status, decidedBy) => {
            const row = votes.get(voteId);
            if (!row || row.status !== expectedStatus) return null; // CAS miss - someone else already decided it
            const updated: BiomeVoteRow = { ...row, status, decided_by: decidedBy, decided_at: new Date() };
            votes.set(voteId, updated);
            return updated;
        },
        insertVoteHistory: async (p) => {
            calls.history.push(p);
        },
        getUserById: async (userId) => users.get(userId) ?? null,
        getRewardsByEventIds: async (eventIds) =>
            eventIds.filter((id) => rewardedEventIds.has(id)).map((id) => ({ event_id: id }) as unknown as BiomeRewardRow),
        grantBiomeReward: async (guildId, userId, eventId, biome) => {
            calls.grantBiomeReward.push({ guildId, userId, eventId, biome });
            rewardedEventIds.add(eventId);
            return { seeds: 1500, xp: 1000, badge: null, leveledUp: false };
        },
        revertBiomeRewards: async (userId, eventIds) => {
            calls.revertBiomeRewards.push({ userId, eventIds });
            const hadAny = eventIds.some((id) => rewardedEventIds.has(id));
            for (const id of eventIds) rewardedEventIds.delete(id);
            return { seedsReverted: hadAny ? 1500 : 0, xpReverted: hadAny ? 1000 : 0, badgeCandidates: [] };
        },
        revokeOrphanedBadges: async (guildId, userId) => {
            calls.revokeOrphanedBadges.push({ guildId, userId });
            return [];
        },
        log: async (_client, _guildId, entry) => {
            calls.logged.push(entry);
        },
        reportFakeFind: async (_client, vote, reverted) => {
            calls.reported.push({ status: vote.status, reverted });
        },
    };

    return { deps, votes, ballots, calls, rewardedEventIds };
}

/** A `BotClient` whose only working part is `channels.fetch(...).messages.fetch(...)` -> a fake message, recording every `.edit(...)` call. `hasMessage: false` simulates a missing/deleted message. */
function fakeClient(hasMessage = true) {
    const editCalls: Array<{ components: unknown[] }> = [];
    const message = {
        edit: async (payload: { components: unknown[] }) => {
            editCalls.push(payload);
            return message;
        },
    };
    const channel = {
        isDMBased: () => false,
        isTextBased: () => true,
        messages: { fetch: async () => (hasMessage ? message : null) },
    };
    const client = { channels: { fetch: async () => channel } } as unknown as BotClient;
    return { client, editCalls };
}

/** Text content of every component the given `message.edit(...)` call rendered - lets a test assert on WHICH state was actually shown, not just that an edit happened. */
function textOfEdit(edit: { components: unknown[] }): string {
    const flatten = (node: unknown): string[] => {
        if (node === null || typeof node !== "object") return [];
        const json = typeof (node as { toJSON?: unknown }).toJSON === "function" ? (node as { toJSON(): unknown }).toJSON() : node;
        if (Array.isArray(json)) return json.flatMap(flatten);
        const obj = json as { content?: string; components?: unknown };
        return [obj.content ?? "", ...flatten(obj.components)].filter(Boolean);
    };
    return edit.components.flatMap(flatten).join("\n");
}

async function seedOpenVote(deps: VoteServiceDeps, overrides: Partial<Parameters<typeof openVote>[0]> = {}) {
    return openVote(
        {
            voteId: "vote0001",
            guildId: "g1",
            eventId: 10,
            finderUserId: 1,
            channelId: "c1",
            messageId: "m1",
            biome: "GLITCHED",
            roleId: null,
            serverLink: null,
            jumpLink: "https://discord.com/channels/g/c/m",
            findCount: 3,
            closesAt: new Date("2026-01-01T00:01:00Z"),
            ...overrides,
        },
        deps,
    );
}

// ─── resolveVote (pure, exhaustive) ─────────────────────────────────────────────────────────────

test("resolveVote: no ballots -> no_votes (0x0 is NOT a tie)", () => {
    expect(resolveVote([])).toBe(VoteStatus.NO_VOTES);
});

test("resolveVote: equal non-zero real/fake -> tie", () => {
    expect(resolveVote([{ choice: VoteChoice.REAL }, { choice: VoteChoice.FAKE }])).toBe(VoteStatus.TIE);
});

test("resolveVote: more real than fake -> community_real", () => {
    expect(resolveVote([{ choice: VoteChoice.REAL }, { choice: VoteChoice.REAL }, { choice: VoteChoice.FAKE }])).toBe(
        VoteStatus.COMMUNITY_REAL,
    );
});

test("resolveVote: more fake than real -> community_fake", () => {
    expect(resolveVote([{ choice: VoteChoice.FAKE }, { choice: VoteChoice.FAKE }, { choice: VoteChoice.REAL }])).toBe(
        VoteStatus.COMMUNITY_FAKE,
    );
});

test("resolveVote: a single real vote -> community_real", () => {
    expect(resolveVote([{ choice: VoteChoice.REAL }])).toBe(VoteStatus.COMMUNITY_REAL);
});

test("resolveVote: a single fake vote -> community_fake", () => {
    expect(resolveVote([{ choice: VoteChoice.FAKE }])).toBe(VoteStatus.COMMUNITY_FAKE);
});

// ─── openVote ───────────────────────────────────────────────────────────────────────────────────

test("openVote persists a row with status open, the closes_at it was given, and the render inputs", async () => {
    const { deps, votes } = createFakeDeps();
    const closesAt = new Date("2026-01-01T00:02:00Z");

    const row = await openVote(
        {
            voteId: "abc12345",
            guildId: "g1",
            eventId: 10,
            finderUserId: 1,
            channelId: "c1",
            messageId: "m1",
            biome: "GLITCHED",
            roleId: "role1",
            serverLink: "https://discord.gg/x",
            jumpLink: "https://discord.com/channels/g/c/orig",
            findCount: 2,
            closesAt,
        },
        deps,
    );

    expect(row.status).toBe(VoteStatus.OPEN);
    expect(row.closes_at).toEqual(closesAt);
    expect(row.role_id).toBe("role1");
    expect(row.server_link).toBe("https://discord.gg/x");
    expect(row.jump_link).toBe("https://discord.com/channels/g/c/orig");
    expect(row.find_count).toBe(2);
    expect(votes.get("abc12345")).toEqual(row);
});

// ─── castBallot ─────────────────────────────────────────────────────────────────────────────────

test("castBallot rejects the finder voting on their own find", async () => {
    const { deps } = createFakeDeps([fakeUser({ id: 1, discord_user_id: "finder-discord-id" })]);
    await seedOpenVote(deps);
    const { client } = fakeClient();

    const result = await castBallot(client, "vote0001", "finder-discord-id", VoteChoice.REAL, deps);

    expect(result).toEqual({ kind: "finder" });
});

test("castBallot lets a voter switch to the other choice once, then locks it - a repeat of the same choice changes nothing", async () => {
    const { deps } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    const { client } = fakeClient();

    expect(await castBallot(client, vote.id, "voter-1", VoteChoice.REAL, deps)).toEqual({ kind: "ok" });
    expect(await castBallot(client, vote.id, "voter-1", VoteChoice.REAL, deps)).toEqual({ kind: "unchanged" });
    expect(await castBallot(client, vote.id, "voter-1", VoteChoice.FAKE, deps)).toEqual({ kind: "changed" });
    expect(await castBallot(client, vote.id, "voter-1", VoteChoice.REAL, deps)).toEqual({ kind: "change_locked" });
    expect(await deps.getBallotsForVote(vote.id)).toEqual([expect.objectContaining({ choice: VoteChoice.FAKE, changed: true })]);
});

test("castBallot refreshes the card on a switch too - the live count follows the voter to the other side", async () => {
    const { deps } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    const { client, editCalls } = fakeClient();

    await castBallot(client, vote.id, "voter-1", VoteChoice.REAL, deps);
    await castBallot(client, vote.id, "voter-1", VoteChoice.FAKE, deps);

    expect(editCalls).toHaveLength(2);
    const last = JSON.stringify(editCalls[1]);
    expect(last).toContain('"label":"0"');
    expect(last).toContain('"label":"1"');
});

test("castBallot rejects a vote that no longer exists, and one that's already closed", async () => {
    const { deps } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    const { client } = fakeClient();

    expect(await castBallot(client, "no-such-id", "voter-1", VoteChoice.REAL, deps)).toEqual({ kind: "not_found" });

    await deps.closeVote(vote.id, VoteStatus.OPEN, VoteStatus.NO_VOTES, null);
    expect(await castBallot(client, vote.id, "voter-1", VoteChoice.REAL, deps)).toEqual({ kind: "closed" });
});

test("castBallot maps an insert-time 'closed' race (vote closed between the read and the insert) to kind: closed", async () => {
    const { deps } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    const { client } = fakeClient();

    // Simulate the vote closing AFTER castBallot's own getVoteById read but BEFORE its insert -
    // deps.insertBallot re-checks live status itself, same as the real atomic INSERT...WHERE EXISTS.
    const originalInsertBallot = deps.insertBallot;
    deps.insertBallot = async (voteId, userId, choice) => {
        await deps.closeVote(vote.id, VoteStatus.OPEN, VoteStatus.NO_VOTES, null);
        return originalInsertBallot(voteId, userId, choice);
    };

    expect(await castBallot(client, vote.id, "voter-1", VoteChoice.REAL, deps)).toEqual({ kind: "closed" });
});

test("castBallot on success re-edits the forward message with the live vote count", async () => {
    const { deps } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    const { client, editCalls } = fakeClient();

    const result = await castBallot(client, vote.id, "voter-1", VoteChoice.REAL, deps);

    expect(result).toEqual({ kind: "ok" });
    expect(editCalls).toHaveLength(1);
});

test("castBallot re-reads the vote right before rendering - a vote that closed between the insert and the refresh shows its FINAL state, not the open one", async () => {
    const { deps } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    const { client, editCalls } = fakeClient();

    const originalInsertBallot = deps.insertBallot;
    deps.insertBallot = async (voteId, userId, choice) => {
        const result = await originalInsertBallot(voteId, userId, choice);
        // The vote closes (e.g. an admin decides) in the tiny window right after this insert commits.
        await deps.closeVote(voteId, VoteStatus.OPEN, VoteStatus.ADMIN_DENIED, "admin-1");
        return result;
    };

    const result = await castBallot(client, vote.id, "voter-1", VoteChoice.REAL, deps);

    expect(result).toEqual({ kind: "ok" });
    expect(editCalls).toHaveLength(1);
    const rendered = textOfEdit(editCalls[0]);
    expect(rendered).toContain("Marked as fake by <@admin-1>");
});

// ─── adminDecide ────────────────────────────────────────────────────────────────────────────────

test("an admin click inside the window decides immediately and closes the vote", async () => {
    const { deps, calls } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    const { client, editCalls } = fakeClient();

    const result = await adminDecide(client, vote.id, "admin-1", VoteChoice.REAL, deps);

    expect(result).toEqual({ kind: "ok", status: VoteStatus.ADMIN_CONFIRMED });
    expect((await deps.getVoteById(vote.id))?.status).toBe(VoteStatus.ADMIN_CONFIRMED);
    expect((await deps.getVoteById(vote.id))?.decided_by).toBe("admin-1");
    expect(calls.grantBiomeReward).toHaveLength(1);
    expect(editCalls).toHaveLength(1);
});

test("admin deny reverts rewards but keeps the event", async () => {
    const { deps, calls } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    const { client } = fakeClient();

    await adminDecide(client, vote.id, "admin-1", VoteChoice.REAL, deps); // grants first
    await adminDecide(client, vote.id, "admin-2", VoteChoice.FAKE, deps); // then overridden to deny

    expect(calls.revertBiomeRewards).toEqual([{ userId: 1, eventIds: [10] }]);
    expect((await deps.getVoteById(vote.id))?.event_id).toBe(10);
});

test("adminDecide on a not-found vote id reports not_found", async () => {
    const { deps } = createFakeDeps();
    const { client } = fakeClient();

    expect(await adminDecide(client, "missing", "admin-1", VoteChoice.REAL, deps)).toEqual({ kind: "not_found" });
});

test("adminDecide lets an admin decide their OWN find - the admin's word outranks the no-self-vote rule", async () => {
    const { deps } = createFakeDeps([fakeUser({ id: 1, discord_user_id: "finder-discord-id" })]);
    const vote = await seedOpenVote(deps);
    const { client } = fakeClient();

    const result = await adminDecide(client, vote.id, "finder-discord-id", VoteChoice.REAL, deps);

    expect(result).toEqual({ kind: "ok", status: VoteStatus.ADMIN_CONFIRMED });
    expect((await deps.getVoteById(vote.id))?.status).toBe(VoteStatus.ADMIN_CONFIRMED);
});

test("adminDecide reads ballots AFTER the close commits (consistent with a ballot racing the close)", async () => {
    const { deps } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    await deps.insertBallot(vote.id, "voter-1", VoteChoice.REAL);
    const { client } = fakeClient();

    let readAfterClose = false;
    const originalGetBallots = deps.getBallotsForVote;
    deps.getBallotsForVote = async (voteId) => {
        const vote_ = await deps.getVoteById(voteId);
        if (vote_?.status !== VoteStatus.OPEN) readAfterClose = true;
        return originalGetBallots(voteId);
    };

    await adminDecide(client, vote.id, "admin-1", VoteChoice.REAL, deps);

    expect(readAfterClose).toBe(true);
});

test("two concurrent admin decisions on the same vote apply exactly one outcome (CAS)", async () => {
    const { deps, calls } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    const { client } = fakeClient();

    // Both "read" the vote (still open) before either writes - simulated by closing the vote out
    // from under the second call right before its own CAS write runs.
    const originalCloseVote = deps.closeVote;
    let calls_ = 0;
    deps.closeVote = async (voteId, expectedStatus, status, decidedBy) => {
        calls_++;
        if (calls_ === 2) {
            // The "other admin" wins the race first.
            await originalCloseVote(voteId, expectedStatus, VoteStatus.ADMIN_DENIED, "admin-1");
        }
        return originalCloseVote(voteId, expectedStatus, status, decidedBy);
    };

    const [first, second] = await Promise.all([
        adminDecide(client, vote.id, "admin-1", VoteChoice.FAKE, deps),
        adminDecide(client, vote.id, "admin-2", VoteChoice.REAL, deps),
    ]);

    const results = [first, second];
    expect(results.filter((r) => r.kind === "ok")).toHaveLength(1);
    expect(results.filter((r) => r.kind === "already_decided")).toHaveLength(1);
    expect(calls.revertBiomeRewards).toHaveLength(1); // the applied outcome (deny) ran exactly once
    expect(calls.grantBiomeReward).toHaveLength(0);
});

// ─── vote history ───────────────────────────────────────────────────────────────────────────────

test("closeDueVotes records open -> result by nobody, and nothing when an admin won the race", async () => {
    const { deps, calls } = createFakeDeps();
    const { client } = fakeClient();
    const vote = await seedOpenVote(deps);
    await deps.insertBallot(vote.id, "voter-1", VoteChoice.FAKE);
    await closeDueVotes(client, new Date(vote.closes_at.getTime() + 1), deps);
    expect(calls.history).toEqual([{ kind: "local", voteId: vote.id, fromStatus: "open", toStatus: "community_fake", byDiscordId: null }]);

    const raced = createFakeDeps();
    const racedVote = await seedOpenVote(raced.deps);
    raced.deps.getBallotsForVote = async () => {
        await raced.deps.closeVote(racedVote.id, VoteStatus.OPEN, VoteStatus.ADMIN_DENIED, "admin-1");
        return [];
    };
    await closeDueVotes(client, new Date(racedVote.closes_at.getTime() + 1), raced.deps);
    expect(raced.calls.history).toEqual([]);
});

test("adminDecide records the status it read -> the new one, by the admin; a lost CAS records nothing", async () => {
    const { deps, calls } = createFakeDeps();
    const { client } = fakeClient();
    const vote = await seedOpenVote(deps);
    await adminDecide(client, vote.id, "admin-1", VoteChoice.REAL, deps);
    await adminDecide(client, vote.id, "admin-2", VoteChoice.FAKE, deps);
    expect(calls.history.map((h) => [h.fromStatus, h.toStatus, h.byDiscordId])).toEqual([
        ["open", "admin_confirmed", "admin-1"],
        ["admin_confirmed", "admin_denied", "admin-2"],
    ]);

    deps.closeVote = async () => null;
    await adminDecide(client, vote.id, "admin-3", VoteChoice.REAL, deps);
    expect(calls.history).toHaveLength(2);
});

test("a failing history write never undoes the decision", async () => {
    const { deps } = createFakeDeps();
    const { client } = fakeClient();
    const vote = await seedOpenVote(deps);
    deps.insertVoteHistory = async () => {
        throw new Error("db down");
    };
    expect(await adminDecide(client, vote.id, "admin-1", VoteChoice.REAL, deps)).toEqual({
        kind: "ok",
        status: VoteStatus.ADMIN_CONFIRMED,
    });
});

// ─── closeDueVotes ──────────────────────────────────────────────────────────────────────────────

test("closeDueVotes resolves an elapsed community_real vote, grants the reward once, and updates the message", async () => {
    const { deps, calls } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    await deps.insertBallot(vote.id, "voter-1", VoteChoice.REAL);
    await deps.insertBallot(vote.id, "voter-2", VoteChoice.REAL);
    await deps.insertBallot(vote.id, "voter-3", VoteChoice.FAKE);

    const { client, editCalls } = fakeClient();
    await closeDueVotes(client, new Date(vote.closes_at.getTime() + 1), deps);

    const closed = await deps.getVoteById(vote.id);
    expect(closed?.status).toBe(VoteStatus.COMMUNITY_REAL);
    expect(calls.grantBiomeReward).toHaveLength(1);
    expect(editCalls).toHaveLength(1);
});

test("closeDueVotes leaves a still-open vote untouched", async () => {
    const { deps } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    const { client } = fakeClient();

    await closeDueVotes(client, new Date(vote.closes_at.getTime() - 1_000), deps);

    expect((await deps.getVoteById(vote.id))?.status).toBe(VoteStatus.OPEN);
});

test("closeDueVotes with no votes cast closes as no_votes and grants nothing", async () => {
    const { deps, calls } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    const { client } = fakeClient();

    await closeDueVotes(client, new Date(vote.closes_at.getTime() + 1), deps);

    expect((await deps.getVoteById(vote.id))?.status).toBe(VoteStatus.NO_VOTES);
    expect(calls.grantBiomeReward).toHaveLength(0);
});

test("closeDueVotes yields (no outcome applied) when an admin already decided the vote between the scan and the write", async () => {
    const { deps, calls } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    await deps.insertBallot(vote.id, "voter-1", VoteChoice.REAL);
    const { client } = fakeClient();

    // The admin decides first, right as closeDueVotes is about to write its own resolution.
    const originalCloseVote = deps.closeVote;
    deps.closeVote = async (voteId, expectedStatus, status, decidedBy) => {
        await originalCloseVote(voteId, expectedStatus, VoteStatus.ADMIN_DENIED, "admin-1");
        return originalCloseVote(voteId, expectedStatus, status, decidedBy);
    };

    await closeDueVotes(client, new Date(vote.closes_at.getTime() + 1), deps);

    expect((await deps.getVoteById(vote.id))?.status).toBe(VoteStatus.ADMIN_DENIED);
    expect(calls.grantBiomeReward).toHaveLength(0); // the community_real outcome was never applied
});

test("closeDueVotes logs and continues past one vote's failure, instead of skipping the rest of the tick", async () => {
    const { deps, calls, votes } = createFakeDeps();
    const failing = await seedOpenVote(deps, { voteId: "fails0001", eventId: 20 });
    const ok = await seedOpenVote(deps, { voteId: "ok0000002", eventId: 21 });
    await deps.insertBallot(ok.id, "voter-1", VoteChoice.REAL);

    const originalGetBallots = deps.getBallotsForVote;
    deps.getBallotsForVote = async (voteId) => {
        if (voteId === failing.id) throw new Error("boom");
        return originalGetBallots(voteId);
    };

    const { client } = fakeClient();
    await closeDueVotes(client, new Date(Math.max(failing.closes_at.getTime(), ok.closes_at.getTime()) + 1), deps);

    expect(votes.get(failing.id)?.status).toBe(VoteStatus.OPEN); // untouched by the failure
    expect(votes.get(ok.id)?.status).toBe(VoteStatus.COMMUNITY_REAL); // still processed
    expect(calls.grantBiomeReward).toHaveLength(1);
});

test("closeDueVotes renders the tally from a ballot read taken AFTER the close commits, not the stale pre-close snapshot", async () => {
    const { deps } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    await deps.insertBallot(vote.id, "voter-1", VoteChoice.REAL);
    const { client, editCalls } = fakeClient();

    let call = 0;
    const originalGetBallots = deps.getBallotsForVote;
    deps.getBallotsForVote = async (voteId) => {
        call++;
        const ballots = await originalGetBallots(voteId);
        // A second ballot lands in the split second between the pre-close read (call 1, used to
        // decide the resolved status) and the post-close read (call 2, used for the display).
        if (call === 2)
            return [...ballots, { vote_id: voteId, user_id: "voter-2", choice: VoteChoice.REAL, changed: false, created_at: new Date() }];
        return ballots;
    };

    await closeDueVotes(client, new Date(vote.closes_at.getTime() + 1), deps);

    expect(JSON.stringify(editCalls[0])).toContain('"label":"2"');
});

test("applyOutcome failing after the close already committed is logged with the vote id and a re-apply-via-vote-review hint, and the vote stays closed", async () => {
    const logError = spyOn(Logger.prototype, "error").mockImplementation(() => {});
    try {
        const { deps } = createFakeDeps();
        const vote = await seedOpenVote(deps);
        await deps.insertBallot(vote.id, "voter-1", VoteChoice.REAL);
        deps.grantBiomeReward = async () => {
            throw new Error("db unreachable");
        };
        const { client } = fakeClient();

        await closeDueVotes(client, new Date(vote.closes_at.getTime() + 1), deps);

        expect((await deps.getVoteById(vote.id))?.status).toBe(VoteStatus.COMMUNITY_REAL); // still closed
        const logged = logError.mock.calls.map((c) => JSON.stringify(c)).join("\n");
        expect(logged).toContain(vote.id);
        expect(logged).toContain("/vote review");
    } finally {
        logError.mockRestore();
    }
});

test("vote outcome failure logs an error with the review command", async () => {
    const logError = spyOn(Logger.prototype, "error").mockImplementation(() => {});
    try {
        const { deps, calls } = createFakeDeps();
        const vote = await seedOpenVote(deps);
        deps.revertBiomeRewards = async () => {
            throw new Error("db unreachable");
        };
        const { client } = fakeClient();

        await adminDecide(client, vote.id, "admin-1", VoteChoice.FAKE, deps);

        expect(calls.logged).toHaveLength(1);
        expect(calls.logged[0].kind).toBe("error");
        expect(calls.logged[0].title).toBe("🛑 Something broke");
        expect(calls.logged[0].body).toContain(`/vote review ${vote.id}`);
    } finally {
        logError.mockRestore();
    }
});

test("confirm after deny grants the reward again", async () => {
    const { deps, calls } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    await deps.insertBallot(vote.id, "voter-1", VoteChoice.REAL);
    const { client } = fakeClient();

    await closeDueVotes(client, new Date(vote.closes_at.getTime() + 1), deps); // grants
    await adminDecide(client, vote.id, "admin-1", VoteChoice.FAKE, deps); // denies -> reverts, keeps the event
    expect(calls.grantBiomeReward).toHaveLength(1);

    await adminDecide(client, vote.id, "admin-2", VoteChoice.REAL, deps); // flip-flop back to confirmed

    expect((await deps.getVoteById(vote.id))?.status).toBe(VoteStatus.ADMIN_CONFIRMED);
    expect(calls.grantBiomeReward).toHaveLength(2);
});

test("applyOutcome skips grant/revert when the event is already gone (event_id is null)", async () => {
    const { deps, calls } = createFakeDeps();
    const vote = await seedOpenVote(deps, { eventId: null });
    const { client } = fakeClient();

    await adminDecide(client, vote.id, "admin-1", VoteChoice.REAL, deps);
    await adminDecide(client, vote.id, "admin-2", VoteChoice.FAKE, deps);

    expect(calls.grantBiomeReward).toHaveLength(0);
    expect(calls.revertBiomeRewards).toHaveLength(0);
});

test("reward is granted exactly once even if the vote is somehow closed twice", async () => {
    const { deps, calls } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    await deps.insertBallot(vote.id, "voter-1", VoteChoice.REAL);
    const { client } = fakeClient();

    await closeDueVotes(client, new Date(vote.closes_at.getTime() + 1), deps);
    // A later admin re-confirmation (e.g. `/vote review`) must not double-grant.
    await adminDecide(client, vote.id, "admin-1", VoteChoice.REAL, deps);

    expect(calls.grantBiomeReward).toHaveLength(1);
});

test("admin deny after a community_real resolution reverts the granted reward", async () => {
    const { deps, calls } = createFakeDeps();
    const vote = await seedOpenVote(deps);
    await deps.insertBallot(vote.id, "voter-1", VoteChoice.REAL);
    const { client } = fakeClient();

    await closeDueVotes(client, new Date(vote.closes_at.getTime() + 1), deps);
    expect(calls.grantBiomeReward).toHaveLength(1);

    await adminDecide(client, vote.id, "admin-1", VoteChoice.FAKE, deps);

    expect(calls.revertBiomeRewards).toHaveLength(1);
});

test("a fake close and an admin deny report what was reverted; a real close reports nothing", async () => {
    const { deps, calls } = createFakeDeps();
    const fake = await seedOpenVote(deps);
    await deps.insertBallot(fake.id, "voter-1", VoteChoice.FAKE);
    const { client } = fakeClient();
    await closeDueVotes(client, new Date(fake.closes_at.getTime() + 1), deps);
    expect(calls.reported).toEqual([{ status: VoteStatus.COMMUNITY_FAKE, reverted: { seedsReverted: 0, xpReverted: 0, revoked: [] } }]);

    const real = await seedOpenVote(deps, { voteId: "vote0002", eventId: 11 });
    await adminDecide(client, real.id, "admin-1", VoteChoice.REAL, deps);
    expect(calls.reported).toHaveLength(1);
    await adminDecide(client, real.id, "admin-1", VoteChoice.FAKE, deps);
    expect(calls.reported).toHaveLength(2);
    expect(calls.reported[1].status).toBe(VoteStatus.ADMIN_DENIED);
});

test("a failing fake-find report is not logged as an outcome failure", async () => {
    const { deps, calls } = createFakeDeps();
    deps.reportFakeFind = async () => {
        throw new Error("boom");
    };
    const vote = await seedOpenVote(deps);
    const { client } = fakeClient();
    const logSpy = spyOn(Logger.prototype, "error").mockImplementation(() => {});
    await expect(adminDecide(client, vote.id, "admin-1", VoteChoice.FAKE, deps)).rejects.toThrow("boom");
    expect(calls.logged).toHaveLength(0);
    logSpy.mockRestore();
});

// ─── delayed forward verdict ────────────────────────────────────────────────────────────────────

/** An open vote whose find also got a delayed forward. */
async function seedVoteWithDelayed(deps: VoteServiceDeps, votes: Map<string, BiomeVoteRow>) {
    const vote = await seedOpenVote(deps);
    votes.set(vote.id, { ...vote, delayed_channel_id: "dc1", delayed_message_id: "dm1", delayed_role_id: "public-role" });
    return vote;
}

test("closeDueVotes: a real/fake verdict is added to the delayed forward, without vote buttons", async () => {
    for (const choice of [VoteChoice.REAL, VoteChoice.FAKE]) {
        const { deps, votes } = createFakeDeps();
        const { client, editCalls } = fakeClient();
        const vote = await seedVoteWithDelayed(deps, votes);
        await castBallot(client, vote.id, "voter-1", choice, deps);
        editCalls.length = 0;

        await closeDueVotes(client, new Date("2026-01-01T00:02:00Z"), deps);

        expect(editCalls).toHaveLength(2);
        const delayed = textOfEdit(editCalls[1]);
        expect(delayed).toContain(choice === VoteChoice.REAL ? "Marked as real by community voting" : "Marked as fake by community voting");
        expect(delayed).toContain("<@&public-role>");
        expect(JSON.stringify(editCalls[1])).not.toContain("biomehunt:vote:");
    }
});

test("closeDueVotes: a tie or no votes leaves the delayed forward alone", async () => {
    const { deps, votes } = createFakeDeps();
    const { client, editCalls } = fakeClient();
    await seedVoteWithDelayed(deps, votes);

    await closeDueVotes(client, new Date("2026-01-01T00:02:00Z"), deps);

    expect(editCalls).toHaveLength(1);
});

test("adminDecide: the admin's verdict is added to the delayed forward", async () => {
    const { deps, votes } = createFakeDeps();
    const { client, editCalls } = fakeClient();
    const vote = await seedVoteWithDelayed(deps, votes);

    await adminDecide(client, vote.id, "admin-1", VoteChoice.REAL, deps);

    expect(editCalls).toHaveLength(2);
    expect(textOfEdit(editCalls[1])).toContain("Marked as real by <@admin-1>");
});
