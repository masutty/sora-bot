import { expect, test } from "bun:test";
import type { BiomeDelayedForwardRow, BiomeForwardRow, UserRow } from "../types";
import { BiomeHuntError } from "../types";
import { resolveSimulateBiomeTarget, type SimulateBiomeDeps } from "./owner.command";

function fakeUser(overrides: Partial<UserRow> = {}): UserRow {
    return {
        id: 7,
        guild_id: "g1",
        discord_user_id: "target-1",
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

function fakeForward(overrides: Partial<BiomeForwardRow> = {}): BiomeForwardRow {
    return { guild_id: "g1", biome: "GLITCHED", channel_id: "forward-channel", role_id: null, ...overrides };
}

/** An in-memory `SimulateBiomeDeps` - never touches the DB. */
function createFakeDeps(
    user: UserRow | null,
    forward: BiomeForwardRow | null,
    delayed: BiomeDelayedForwardRow | null = null,
): SimulateBiomeDeps {
    return {
        getUserByDiscordId: async () => user,
        getForwardConfig: async () => forward,
        getDelayedForwardConfig: async () => delayed,
    };
}

test("resolveSimulateBiomeTarget rejects an unknown biome before touching any dep", async () => {
    let called = false;
    const deps: SimulateBiomeDeps = {
        getUserByDiscordId: async () => {
            called = true;
            return fakeUser();
        },
        getForwardConfig: async () => {
            called = true;
            return fakeForward();
        },
        getDelayedForwardConfig: async () => {
            called = true;
            return null;
        },
    };

    await expect(resolveSimulateBiomeTarget("g1", "target-1", "NOT_A_BIOME", deps)).rejects.toThrow(BiomeHuntError);
    await expect(resolveSimulateBiomeTarget("g1", "target-1", "NOT_A_BIOME", deps)).rejects.toThrow(/not a known biome/);
    expect(called).toBe(false);
});

test("resolveSimulateBiomeTarget rejects a target with no profile in this guild", async () => {
    const deps = createFakeDeps(null, fakeForward());

    await expect(resolveSimulateBiomeTarget("g1", "target-1", "GLITCHED", deps)).rejects.toThrow(BiomeHuntError);
    await expect(resolveSimulateBiomeTarget("g1", "target-1", "GLITCHED", deps)).rejects.toThrow(/has no profile in this server/);
});

test("resolveSimulateBiomeTarget rejects a biome with neither a forward nor a delayed forward configured", async () => {
    const deps = createFakeDeps(fakeUser(), null);

    await expect(resolveSimulateBiomeTarget("g1", "target-1", "GLITCHED", deps)).rejects.toThrow(BiomeHuntError);
    await expect(resolveSimulateBiomeTarget("g1", "target-1", "GLITCHED", deps)).rejects.toThrow(/No forward is configured/);
});

test("resolveSimulateBiomeTarget resolves the user id and forward channel when everything checks out", async () => {
    const deps = createFakeDeps(fakeUser({ id: 99 }), fakeForward({ channel_id: "chan-99" }));

    const result = await resolveSimulateBiomeTarget("g1", "target-1", "GLITCHED", deps);

    expect(result).toEqual({ userId: 99, destinations: "forwarded to <#chan-99>" });
});

test("resolveSimulateBiomeTarget accepts a non-rare biome too", async () => {
    const deps = createFakeDeps(fakeUser(), fakeForward({ biome: "WINDY" }));
    expect(await resolveSimulateBiomeTarget("g1", "target-1", "WINDY", deps)).toEqual({
        userId: 7,
        destinations: "forwarded to <#forward-channel>",
    });
});

test("resolveSimulateBiomeTarget accepts a biome with only a delayed forward, and lists both when both exist", async () => {
    const delayed: BiomeDelayedForwardRow = { ...fakeForward({ channel_id: "later" }), delay_s: 30 };

    expect(await resolveSimulateBiomeTarget("g1", "target-1", "GLITCHED", createFakeDeps(fakeUser(), null, delayed))).toEqual({
        userId: 7,
        destinations: "delay-forwarded to <#later> in 30s",
    });
    expect(await resolveSimulateBiomeTarget("g1", "target-1", "GLITCHED", createFakeDeps(fakeUser(), fakeForward(), delayed))).toEqual({
        userId: 7,
        destinations: "forwarded to <#forward-channel>, delay-forwarded to <#later> in 30s",
    });
});
