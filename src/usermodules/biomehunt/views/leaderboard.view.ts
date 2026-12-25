import { ContainerBuilder, MessageFlags, SeparatorSpacingSize } from "discord.js";
import {
    type CommandContext,
    defineView,
    paginationHandlers,
    paginationRow,
    type RenderKit,
    type ViewDefinition,
    type ViewPayload,
} from "@/define";
import { NO_PINGS } from "@/utils/format";
import { formatBiomeName, getAllBiomes, getBiomesByCategory, MAX_DISCORD_CHOICES } from "../constants/biomes.constants";
import { getAllMerchants, getMerchant } from "../constants/merchants.constants";
import { isFlagEnabled } from "../repository/flags.repository";
import {
    type FilteredMetric,
    getLeaderboard,
    getLeaderboardFilterKeys,
    type LeaderboardMetric,
    type LeaderboardPeriod,
    type LeaderboardRow,
} from "../repository/leaderboard.repository";

export const LEADERBOARD_PER_PAGE = 10;

const METRICS: Array<{ key: LeaderboardMetric; label: string }> = [
    { key: "hours", label: "Hours" },
    { key: "rares", label: "Rares" },
    { key: "session", label: "Longest session" },
    { key: "biomes", label: "Biomes" },
    { key: "merchants", label: "Merchants" },
    { key: "seeds", label: "Seeds" },
];

const PERIODS: Array<{ key: LeaderboardPeriod; label: string }> = [
    { key: "week", label: "Last 7 days" },
    { key: "month", label: "Last 30 days" },
    { key: "all", label: "All time" },
];

const FILTERS: Record<FilteredMetric, { all: string; label(key: string): string }> = {
    biomes: { all: "All biomes", label: formatBiomeName },
    merchants: { all: "All merchants", label: (key) => getMerchant(key)?.label ?? key },
};

/** The filter select's "everything" value - lowercase, so no biome or merchant key can match it. */
const ALL_VALUE = "all";

const MEDALS = ["🥇", "🥈", "🥉"];

/** What the View needs that would otherwise be a DB call, injected so tests never touch it. */
export interface LeaderboardDeps {
    /** The server's ranked members for a ranking, period and filter (see `getLeaderboard`). */
    load(metric: LeaderboardMetric, period: LeaderboardPeriod, filter: string | null): Promise<LeaderboardRow[]>;
    /** The biomes or merchants the filter select offers, in the order shown. */
    loadFilters(metric: FilteredMetric): Promise<string[]>;
}

export interface LeaderboardInput {
    /** Discord id of the member who opened it - the one the viewer block is about. */
    viewerId: string;
    /** The server's economy is on - the Seeds ranking is only offered then. */
    economy: boolean;
    /** The first ranking (Hours, last 7 days). */
    rows: LeaderboardRow[];
}

interface LeaderboardState extends LeaderboardInput {
    metric: LeaderboardMetric;
    period: LeaderboardPeriod;
    /** `null` = every biome or merchant. */
    filter: string | null;
    /** What the current ranking can be narrowed to, empty when it can't be. */
    filters: string[];
    page: number;
}

const isFiltered = (metric: LeaderboardMetric): metric is FilteredMetric => metric === "biomes" || metric === "merchants";

/** Rares first, then the registry order; keys no longer registered go last. */
export function sortBiomeFilters(keys: string[]): string[] {
    const biomes = getAllBiomes();
    const ordered = [...biomes.filter((b) => b.category === "rare"), ...biomes.filter((b) => b.category !== "rare")];
    return sortLike(keys, ordered);
}

function sortLike(keys: string[], order: Array<{ key: string }>): string[] {
    const found = new Set(keys);
    const known = order.map((o) => o.key).filter((key) => found.has(key));
    return [...known, ...keys.filter((key) => !known.includes(key))];
}

/** Seconds as `14h 30m` - or `45m` under an hour. */
export function formatHoursMinutes(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

const isDuration = (metric: LeaderboardMetric) => metric === "hours" || metric === "session";

function formatValue(metric: LeaderboardMetric, value: number): string {
    if (isDuration(metric)) return formatHoursMinutes(value);
    if (metric === "seeds") return `${value.toLocaleString("en-US")} 🌱`;
    return value.toLocaleString("en-US");
}

/** How far `value` is behind `above`, as the two are displayed - durations drop their seconds first. */
function gapLine(metric: LeaderboardMetric, above: LeaderboardRow, value: number): string {
    const shown = (v: number) => (isDuration(metric) ? v - (v % 60) : v);
    const gap = shown(above.value) - shown(value);
    return gap > 0 ? `${formatValue(metric, gap)} behind <@${above.discordUserId}>` : `Tied with <@${above.discordUserId}>`;
}

/** Number of pages for `count` ranked members (at least 1). */
export function leaderboardPageCount(count: number): number {
    return Math.max(1, Math.ceil(count / LEADERBOARD_PER_PAGE));
}

const offeredMetrics = (state: LeaderboardState) => METRICS.filter((m) => m.key !== "seeds" || state.economy);

/** The filter select's options, empty when it isn't shown. */
function offeredFilters(state: LeaderboardState): Array<{ value: string; label: string }> {
    const { metric, filters } = state;
    if (!isFiltered(metric) || filters.length === 0) return [];
    return [
        { value: ALL_VALUE, label: FILTERS[metric].all },
        ...filters.slice(0, MAX_DISCORD_CHOICES - 1).map((key) => ({ value: key, label: FILTERS[metric].label(key) })),
    ];
}

function selectRow(kit: RenderKit, key: string, options: Array<{ value: string; label: string }>, current: string) {
    return kit.row(kit.stringSelect(key, (s) => s.addOptions(options.map((o) => ({ ...o, default: o.value === current })))));
}

/** One page (0-based) of the ranking, its selects on top and the viewer's position at the bottom when they are ranked. */
function buildLeaderboard(state: LeaderboardState, kit: RenderKit): ContainerBuilder {
    const { rows, metric, page, viewerId } = state;
    const container = new ContainerBuilder().setAccentColor(0x5865f2);
    const divider = () => container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    const text = (content: string) => container.addTextDisplayComponents((td) => td.setContent(content));

    text("## Leaderboard");
    const metrics = offeredMetrics(state).map((m) => ({ value: m.key, label: m.label }));
    container.addActionRowComponents(selectRow(kit, "metric", metrics, metric));
    const filters = offeredFilters(state);
    if (filters.length > 0) container.addActionRowComponents(selectRow(kit, "filter", filters, state.filter ?? ALL_VALUE));
    const periods = PERIODS.map((p) => ({ value: p.key, label: p.label }));
    container.addActionRowComponents(selectRow(kit, "period", periods, state.period));
    divider();

    const start = page * LEADERBOARD_PER_PAGE;
    const lines = rows
        .slice(start, start + LEADERBOARD_PER_PAGE)
        .map((r, i) => `${MEDALS[start + i] ?? `\`#${start + i + 1}\``} <@${r.discordUserId}> \`${formatValue(metric, r.value)}\``);
    text(lines.length > 0 ? lines.join("\n") : "Nobody yet.");

    const own = rows.findIndex((r) => r.discordUserId === viewerId);
    if (own >= 0) {
        divider();
        const position = `**You're #${own + 1}** \`${formatValue(metric, rows[own].value)}\``;
        text(own === 0 ? position : `${position}\n${gapLine(metric, rows[own - 1], rows[own].value)}`);
    }
    return container;
}

/** The server leaderboard: one ranking at a time over the last 7 days, the last 30 days or all time. */
export function leaderboardView(deps: LeaderboardDeps): ViewDefinition<LeaderboardState, void, LeaderboardInput> {
    /** Loads the new ranking and goes to its first page. */
    const switchTo = async (state: LeaderboardState, change: Partial<Pick<LeaderboardState, "metric" | "period" | "filter">>) => {
        const metric = change.metric ?? state.metric;
        const period = change.period ?? state.period;
        const newMetric = metric !== state.metric;
        const filter = change.filter !== undefined ? change.filter : newMetric ? null : state.filter;
        const [rows, filters] = await Promise.all([
            deps.load(metric, period, filter),
            !newMetric ? state.filters : isFiltered(metric) ? deps.loadFilters(metric) : [],
        ]);
        Object.assign(state, { metric, period, filter, rows, filters, page: 0 });
    };

    return defineView<LeaderboardState, void, LeaderboardInput>({
        name: "biomehunt.leaderboard",
        initial: (input) => ({ ...input, metric: "hours", period: "week", filter: null, filters: [], page: 0 }),
        render: (state, kit): ViewPayload => {
            const pages = leaderboardPageCount(state.rows.length);
            return {
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: NO_PINGS,
                components: [buildLeaderboard(state, kit), ...(pages > 1 ? [paginationRow(kit, state.page, pages)] : [])],
            };
        },
        on: {
            ...paginationHandlers<LeaderboardState>({ pages: (s) => leaderboardPageCount(s.rows.length) }),
            metric: (c) => {
                const metric = offeredMetrics(c.state).find((m) => m.key === c.values[0])?.key;
                if (metric) return switchTo(c.state, { metric });
            },
            filter: (c) => {
                const value = offeredFilters(c.state).find((o) => o.value === c.values[0])?.value;
                if (value) return switchTo(c.state, { filter: value === ALL_VALUE ? null : value });
            },
            period: (c) => {
                const period = PERIODS.find((p) => p.key === c.values[0])?.key;
                if (period) return switchTo(c.state, { period });
            },
        },
    });
}

/** Opens the server leaderboard, on Hours over the last 7 days. Used by `/bh leaderboard` and its aliases. */
export async function openLeaderboardView(ctx: CommandContext, guildId: string, viewerId: string): Promise<void> {
    const rareBiomes = getBiomesByCategory("rare");
    const deps: LeaderboardDeps = {
        load: (metric, period, filter) => getLeaderboard(guildId, metric, period, rareBiomes, filter),
        loadFilters: async (metric) => {
            const keys = await getLeaderboardFilterKeys(guildId, metric);
            return metric === "biomes" ? sortBiomeFilters(keys) : sortLike(keys, getAllMerchants());
        },
    };
    const [economy, rows] = await Promise.all([isFlagEnabled(guildId, "EXPERIMENT_BIOME_ECONOMY"), deps.load("hours", "week", null)]);
    await ctx.open(leaderboardView(deps), { viewerId, economy, rows });
}
