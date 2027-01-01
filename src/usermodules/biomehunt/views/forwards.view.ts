import { ButtonStyle, type Guild, PermissionFlagsBits } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { confirm, defineView, type HandlerContext, paginationHandlers, UserFacingError, type ViewDefinition } from "@/define";
import { EmbedFormatter } from "@/utils/format";
import { formatBiomeName, getBiomeFlavorText } from "../constants/biomes.constants";
import { getDelayedForwardConfigs, removeDelayedForwardConfig } from "../repository/delayed-forwards.repository";
import { isFlagEnabled } from "../repository/flags.repository";
import { getForwardConfig, getForwardConfigs, removeForwardConfig, setForwardConfig } from "../repository/forwards.repository";
import { getNetworkGuild } from "../repository/network.repository";
import { setDelayedForward } from "../services/forward.service";
import { pingProblem, postProblem } from "../services/pick-check.service";
import { type BiomeDelayedForwardRow, type BiomeForwardRow, NetworkStatus } from "../types";
import { buildTestForwardPost } from "./forward-post.view";
import {
    currentForward,
    DEFAULT_DELAY_S,
    FORWARD_MODES,
    FORWARD_TABS,
    FORWARDS_PER_PAGE,
    type ForwardTab,
    forwardPages,
    hasDelay,
    isRare,
    modeTabs,
    NETWORK_NOTE,
    renderForwards,
    showNetworkNotes,
    TAB_NOUN,
    tabBiomes,
} from "./forwards.screens";

const RED = 0xda373c;
const ORANGE = 0xf0b232;

/** What the View needs that would otherwise be a DB/Discord call, injected so its tests never hit any of them. */
export interface ForwardsDeps {
    getForwards(): Promise<BiomeForwardRow[]>;
    getDelayedForwards(): Promise<BiomeDelayedForwardRow[]>;
    setForward(biome: string, channelId: string, roleId: string | null): Promise<void>;
    removeForward(biome: string): Promise<void>;
    /** Rare biomes and merchants only. */
    setDelayed(biome: string, channelId: string, roleId: string | null, delayS: number): Promise<void>;
    removeDelayed(biome: string): Promise<void>;
    /** Whether the bot can see the channel and send in it. */
    canPost(channelId: string): Promise<boolean>;
    /** Why this person can't pick the role to be pinged, or the channel to be posted in; null when they can. Read now. */
    pingProblem(userId: string, roleId: string): Promise<string | null>;
    postProblem(userId: string, channelId: string): Promise<string | null>;
    networkStatus(): Promise<NetworkStatus>;
    /** Posts the biome's test post (no pings) in that mode's channel; throws when it can't. */
    sendTest(biome: string, mode: ForwardMode, adminId: string): Promise<void>;
}

/** Posted the moment it's found, or a second post some seconds later. */
export type ForwardMode = "instant" | "delayed";

export interface ForwardsInput {
    /** Opened from the setup: instant posts only, and Close reads "Back to setup". */
    setup?: boolean;
}

export type ForwardsScreen = "list" | "editor" | "all";

/** The "Set for all" form of the open mode: nothing is written until Apply. */
export interface ForwardsAllDraft {
    channelId: string | null;
    /** Delayed only. `null` = not touched. */
    delayS: number | null;
    /** Delayed only: gives each delayed post its instant post's ping. */
    samePings: boolean;
}

export interface ForwardsState {
    screen: ForwardsScreen;
    mode: ForwardMode;
    setup: boolean;
    tab: ForwardTab;
    page: number;
    /** The biome in the editor. */
    biome: string | null;
    forwards: Record<string, BiomeForwardRow>;
    delayed: Record<string, BiomeDelayedForwardRow>;
    /** Forward channels the bot can't post in. */
    blocked: string[];
    network: NetworkStatus;
    all: ForwardsAllDraft;
}

export function defaultForwardsDeps(_client: BotClient, guild: Guild): ForwardsDeps {
    const textChannel = async (channelId: string) => {
        const channel = await guild.channels.fetch(channelId).catch(() => null);
        return channel?.isTextBased() && !channel.isDMBased() ? channel : null;
    };
    return {
        getForwards: () => getForwardConfigs(guild.id),
        getDelayedForwards: () => getDelayedForwardConfigs(guild.id),
        setForward: (biome, channelId, roleId) => setForwardConfig(guild.id, biome, channelId, roleId),
        removeForward: async (biome) => {
            await removeForwardConfig(guild.id, biome);
        },
        setDelayed: async (biome, channelId, roleId, delayS) => {
            await setDelayedForward(guild.id, biome, channelId, roleId, delayS);
        },
        removeDelayed: async (biome) => {
            await removeDelayedForwardConfig(guild.id, biome);
        },
        canPost: async (channelId) => {
            const channel = await textChannel(channelId);
            const me = guild.members.me;
            if (!channel || !me) return false;
            return channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]) ?? false;
        },
        pingProblem: (userId, roleId) => pingProblem(guild, userId, roleId),
        postProblem: (userId, channelId) => postProblem(guild, userId, channelId),
        networkStatus: async () => (await getNetworkGuild(guild.id))?.status ?? NetworkStatus.NONE,
        sendTest: async (biome, mode, adminId) => {
            const config =
                mode === "instant"
                    ? await getForwardConfig(guild.id, biome)
                    : (await getDelayedForwardConfigs(guild.id)).find((d) => d.biome === biome);
            const channel = config ? await textChannel(config.channel_id) : null;
            if (!config || !channel) throw new Error("No channel to send the test to.");
            await channel.send(
                buildTestForwardPost({
                    biome,
                    roleId: config.role_id,
                    adminId,
                    jumpLink: `https://discord.com/channels/${guild.id}/${channel.id}`,
                    delayed: mode === "delayed",
                    flavorText: getBiomeFlavorText(biome),
                    quickJoin: await isFlagEnabled(guild.id, "QUICK_JOIN_BUTTON"),
                }),
            );
        },
    };
}

type Ctx = HandlerContext<ForwardsState, void>;

const byBiome = <T extends { biome: string }>(rows: T[]) => Object.fromEntries(rows.map((r) => [r.biome, r]));

const emptyDraft = (): ForwardsAllDraft => ({ channelId: null, delayS: null, samePings: false });

/**
 * `/admin forwarding`: where each find gets posted. Instant and Delayed are separate lists, and every
 * action (edit, test, stop, "Set for all") touches only the open one. Editor selects save on change.
 */
export function forwardsView(deps: ForwardsDeps): ViewDefinition<ForwardsState, void, ForwardsInput> {
    /** The fresh rows, for a decision that must not trust the state. */
    async function freshRows() {
        const [now, late] = await Promise.all([deps.getForwards(), deps.getDelayedForwards()]);
        return { now, late };
    }

    /** Re-reads both forwards and checks the bot can still post in each channel. */
    async function reload(s: ForwardsState): Promise<void> {
        const { now, late } = await freshRows();
        s.forwards = byBiome(now);
        s.delayed = byBiome(late);
        const ids = [...new Set([...now, ...late].map((f) => f.channel_id))];
        const ok = await Promise.all(ids.map((id) => deps.canPost(id)));
        s.blocked = ids.filter((_, i) => !ok[i]);
    }

    /** The first newly picked channel or role this person may not use. What was already stored is not asked about. */
    async function pickProblem(userId: string, channelIds: string[], roleIds: string[]): Promise<string | null> {
        for (const id of new Set(channelIds)) {
            const problem = await deps.postProblem(userId, id);
            if (problem) return problem;
        }
        for (const id of new Set(roleIds)) {
            const problem = await deps.pingProblem(userId, id);
            if (problem) return problem;
        }
        return null;
    }

    // --- Editor: each select saves on change ---

    /** Saves one field of the open mode's forward; a cleared channel asks to stop it. */
    async function save(c: Ctx, patch: { channelId?: string | null; roleId?: string | null; delayS?: number }): Promise<void> {
        const { biome, mode } = c.state;
        if (!biome) return;
        const current = currentForward(c.state, biome);
        const channelId = patch.channelId === undefined ? (current?.channel_id ?? null) : patch.channelId;
        if (!channelId) {
            if (patch.roleId || patch.delayS !== undefined) await c.notify("Pick the channel first.");
            else if (current) await stop(c);
            return;
        }
        const refusal = await pickProblem(c.user.id, patch.channelId ? [patch.channelId] : [], patch.roleId ? [patch.roleId] : []);
        if (refusal) {
            await c.notify(refusal);
            return;
        }
        const roleId = patch.roleId === undefined ? (current?.role_id ?? null) : patch.roleId;
        if (mode === "instant") await deps.setForward(biome, channelId, roleId);
        else await deps.setDelayed(biome, channelId, roleId, patch.delayS ?? c.state.delayed[biome]?.delay_s ?? DEFAULT_DELAY_S);
        await reload(c.state);
    }

    /** Asks, then removes the open mode's forward only; the other mode's stays. */
    async function stop(c: Ctx): Promise<void> {
        const { biome, mode } = c.state;
        if (!biome) return;
        const name = formatBiomeName(biome);
        const delayed = mode === "delayed";
        const body: string[] = [];
        if (delayed && c.state.forwards[biome]) body.push("Its instant post stays.");
        if (!delayed && hasDelay(biome) && c.state.delayed[biome]) body.push("Its delayed post stays.");
        if (!delayed && showNetworkNotes(c.state) && isRare(biome)) body.push(NETWORK_NOTE);
        const stopped = await c.open(
            confirm({
                name: "biomehunt.forwards-stop",
                title: delayed ? `Stop the delayed post for ${name}?` : `Stop posting ${name}?`,
                body: body.join("\n"),
                color: RED,
                confirmLabel: delayed ? "Stop delayed post" : "Stop posting",
                confirmStyle: ButtonStyle.Danger,
                cancelStyle: ButtonStyle.Secondary,
                onConfirm: async () => {
                    if (delayed) await deps.removeDelayed(biome);
                    else await deps.removeForward(biome);
                    return EmbedFormatter.success("Stopped.");
                },
            }),
            undefined,
        );
        if (!stopped) return;
        await reload(c.state);
        c.state.screen = "list";
    }

    const test = async (c: Ctx) => {
        const { biome, mode } = c.state;
        const config = biome ? currentForward(c.state, biome) : undefined;
        if (!biome || !config) {
            await c.notify("Pick a channel first.");
            return;
        }
        try {
            await deps.sendTest(biome, mode, c.user.id);
        } catch {
            await c.notify(`I couldn't post in <#${config.channel_id}>.`);
            return;
        }
        await c.notify(`Test post sent to <#${config.channel_id}>.`);
    };

    // --- Set for all ---

    interface AllWrite {
        biome: string;
        channelId: string;
        roleId: string | null;
        delayS: number;
        /** What this changes: null where the stored value stays. */
        newChannel: string | null;
        newRole: string | null;
    }

    /**
     * What "Set for all" would change in the open mode, from a fresh read: the writes (only those that
     * differ from what is stored) and one line per value they would overwrite.
     */
    async function planAll(s: ForwardsState): Promise<{ writes: AllWrite[]; lines: string[] }> {
        const d = s.all;
        const { now, late } = await freshRows();
        const nowByBiome = byBiome(now);
        const lateByBiome = byBiome(late);
        const writes: AllWrite[] = [];
        const lines: string[] = [];
        const pings = (roleId: string | null) => (roleId ? `<@&${roleId}>` : "nobody");
        for (const biome of tabBiomes(s.tab)) {
            const name = formatBiomeName(biome);
            if (s.mode === "instant") {
                const cur = nowByBiome[biome];
                if (!d.channelId || cur?.channel_id === d.channelId) continue;
                writes.push({
                    biome,
                    channelId: d.channelId,
                    roleId: cur?.role_id ?? null,
                    delayS: 0,
                    newChannel: d.channelId,
                    newRole: null,
                });
                if (cur) lines.push(`${name} is posted in <#${cur.channel_id}> now.`);
                continue;
            }
            const cur = lateByBiome[biome];
            const channelId = d.channelId ?? cur?.channel_id;
            if (!channelId) continue;
            const roleId = d.samePings ? (nowByBiome[biome]?.role_id ?? null) : (cur?.role_id ?? null);
            const delayS = d.delayS ?? cur?.delay_s ?? DEFAULT_DELAY_S;
            if (cur && cur.channel_id === channelId && cur.role_id === roleId && cur.delay_s === delayS) continue;
            writes.push({
                biome,
                channelId,
                roleId,
                delayS,
                newChannel: channelId === cur?.channel_id ? null : channelId,
                newRole: roleId === cur?.role_id ? null : roleId,
            });
            if (!cur) continue;
            if (cur.channel_id !== channelId || cur.delay_s !== delayS)
                lines.push(`${name} is posted in <#${cur.channel_id}> after ${cur.delay_s} seconds now.`);
            if (cur.role_id !== roleId) lines.push(`${name} will ping ${pings(roleId)} instead of ${pings(cur.role_id)}.`);
        }
        return { writes, lines };
    }

    async function applyWrites(s: ForwardsState, writes: AllWrite[], userId: string): Promise<void> {
        const picked = (ids: Array<string | null>) => ids.filter((id) => id !== null);
        const refusal = await pickProblem(userId, picked(writes.map((w) => w.newChannel)), picked(writes.map((w) => w.newRole)));
        if (refusal) throw new UserFacingError(refusal);
        for (const w of writes) {
            if (s.mode === "instant") await deps.setForward(w.biome, w.channelId, w.roleId);
            else await deps.setDelayed(w.biome, w.channelId, w.roleId, w.delayS);
        }
        await reload(s);
    }

    const apply = async (c: Ctx) => {
        const { state } = c;
        const { writes, lines } = await planAll(state);
        if (writes.length === 0) {
            await c.notify("Nothing to change.");
            return;
        }
        if (lines.length === 0) {
            try {
                await applyWrites(state, writes, c.user.id);
            } catch (err) {
                if (!(err instanceof UserFacingError)) throw err;
                await c.notify(err.message);
                return;
            }
            state.screen = "list";
            return;
        }
        const count = tabBiomes(state.tab).length;
        const applied = await c.open(
            confirm({
                name: "biomehunt.forwards-apply-all",
                title: `Apply to all ${count} ${TAB_NOUN[state.tab] ?? "biomes"}?`,
                body: lines.join("\n"),
                color: ORANGE,
                confirmLabel: `Apply to all ${count}`,
                confirmStyle: ButtonStyle.Primary,
                cancelStyle: ButtonStyle.Secondary,
                onConfirm: async () => {
                    await applyWrites(state, writes, c.user.id);
                    return EmbedFormatter.success("Applied.");
                },
            }),
            undefined,
        );
        if (applied) state.screen = "list";
    };

    return defineView<ForwardsState, void, ForwardsInput>({
        name: "biomehunt.forwards",
        initial: async (input) => {
            const state: ForwardsState = {
                screen: "list",
                mode: "instant",
                setup: input.setup ?? false,
                tab: "rare",
                page: 0,
                biome: null,
                forwards: {},
                delayed: {},
                blocked: [],
                network: await deps.networkStatus(),
                all: emptyDraft(),
            };
            await reload(state);
            return state;
        },
        render: renderForwards,
        on: {
            ...paginationHandlers<ForwardsState>({ pages: (s) => forwardPages(s.tab) }),
            ...Object.fromEntries(
                FORWARD_MODES.map(({ key }) => [
                    `mode:${key}`,
                    (c: Ctx) => {
                        const tab = modeTabs(key).some((t) => t.key === c.state.tab) ? c.state.tab : "rare";
                        Object.assign(c.state, { mode: key, tab, page: tab === c.state.tab ? c.state.page : 0, screen: "list" });
                    },
                ]),
            ),
            ...Object.fromEntries(
                FORWARD_TABS.map((t) => [
                    `tab:${t.key}`,
                    (c: Ctx) => {
                        Object.assign(c.state, { tab: t.key, page: 0, screen: "list" });
                    },
                ]),
            ),
            ...Object.fromEntries(
                Array.from({ length: FORWARDS_PER_PAGE }, (_, slot) => [
                    `edit:${slot}`,
                    (c: Ctx) => {
                        const biome = tabBiomes(c.state.tab)[c.state.page * FORWARDS_PER_PAGE + slot];
                        if (biome) Object.assign(c.state, { biome, screen: "editor" });
                    },
                ]),
            ),
            close: (c) => c.done(),
            back: (c) => {
                c.state.screen = "list";
            },

            channel: (c) => save(c, { channelId: c.values[0] ?? null }),
            role: (c) => save(c, { roleId: c.values[0] ?? null }),
            delay: (c) => save(c, { delayS: Number(c.values[0]) }),
            test,
            stop,

            all: (c) => {
                c.state.all = emptyDraft();
                c.state.screen = "all";
            },
            allChannel: (c) => {
                c.state.all.channelId = c.values[0] ?? null;
            },
            allDelay: (c) => {
                c.state.all.delayS = Number(c.values[0]);
            },
            allSame: (c) => {
                c.state.all.samePings = !c.state.all.samePings;
            },
            apply,
        },
    });
}
