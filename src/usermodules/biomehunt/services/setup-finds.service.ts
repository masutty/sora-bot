import type { BiomeForwardRow } from "../types";

/** The channel selects of the setup's Finds step. */
export type FindGroupKey = "rare" | "merchant" | "rest";

export interface FindGroup {
    key: FindGroupKey;
    /** What it forwards: biome keys and merchant targets. */
    targets: string[];
}

type StoredForward = Pick<BiomeForwardRow, "biome" | "channel_id" | "role_id">;

/** Where a group is posted now: nowhere, all in one channel, or anything else (several channels, or only some posted). */
export type GroupStatus = { kind: "none" } | { kind: "one"; channelId: string } | { kind: "several" } | { kind: "some" };

export interface SetupWrite {
    biome: string;
    channelId: string;
    /** The ping already stored - the setup never adds or removes one. */
    roleId: string | null;
}

/** The targets a group's select speaks for: those changed one by one in Customize keep their own channel, unless that's all of them. */
function groupTargets(group: FindGroup, customized: string[]): string[] {
    const rest = group.targets.filter((t) => !customized.includes(t));
    return rest.length > 0 ? rest : group.targets;
}

export function groupStatus(group: FindGroup, forwards: StoredForward[], customized: string[]): GroupStatus {
    const targets = groupTargets(group, customized);
    const channels = targets.flatMap((t) => forwards.find((f) => f.biome === t)?.channel_id ?? []);
    const distinct = [...new Set(channels)];
    if (distinct.length === 0) return { kind: "none" };
    if (distinct.length > 1) return { kind: "several" };
    return channels.length === targets.length ? { kind: "one", channelId: distinct[0] } : { kind: "some" };
}

/** The groups that are posted nowhere and have no channel picked. */
export function emptyGroups(
    groups: FindGroup[],
    picks: Partial<Record<FindGroupKey, string>>,
    forwards: StoredForward[],
    customized: string[],
): FindGroupKey[] {
    return groups.filter((g) => !picks[g.key] && groupStatus(g, forwards, customized).kind === "none").map((g) => g.key);
}

/**
 * What the picked channels change. A group with no pick writes nothing. `overwrites` are the posts that
 * would leave a channel the admin couldn't see in the select, so it has to be confirmed.
 */
export function planFinds(
    groups: FindGroup[],
    picks: Partial<Record<FindGroupKey, string>>,
    forwards: StoredForward[],
    customized: string[],
): { writes: SetupWrite[]; overwrites: Array<{ biome: string; channelId: string }> } {
    const writes: SetupWrite[] = [];
    const overwrites: Array<{ biome: string; channelId: string }> = [];
    for (const group of groups) {
        const channelId = picks[group.key];
        if (!channelId) continue;
        const shown = groupStatus(group, forwards, customized).kind === "one";
        for (const biome of groupTargets(group, customized)) {
            const current = forwards.find((f) => f.biome === biome);
            if (current?.channel_id === channelId) continue;
            writes.push({ biome, channelId, roleId: current?.role_id ?? null });
            if (current && !shown) overwrites.push({ biome, channelId: current.channel_id });
        }
    }
    return { writes, overwrites };
}

/** The targets whose forward differs between two reads (channel, ping, added or removed). */
export function changedTargets(before: StoredForward[], after: StoredForward[]): string[] {
    const key = (f?: StoredForward) => (f ? `${f.channel_id}:${f.role_id ?? ""}` : "");
    const all = new Set([...before, ...after].map((f) => f.biome));
    return [...all].filter((b) => key(before.find((f) => f.biome === b)) !== key(after.find((f) => f.biome === b)));
}
