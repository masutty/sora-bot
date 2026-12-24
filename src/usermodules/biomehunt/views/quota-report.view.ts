import { ActionRowBuilder, type ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, SeparatorSpacingSize } from "discord.js";
import { defineView, type HandlerContext, paginationHandlers, paginationRow, type ViewDefinition, type ViewPayload } from "@/define";
import { unix } from "@/utils/format";
import { hitCount, type QuotaDayReport, type QuotaMember } from "../services/quota.service";
import { formatHm, formatLeft, WEEK_GROUPS, type WeekGroup, type WeekMember, type WeekReport } from "../services/weekly-minimum.service";

/** Members per page - with a mention and a time each, far under Discord's 4000-character text limit. */
export const QUOTA_MEMBERS_PER_PAGE = 20;

export type QuotaDay = "today" | "yesterday";
export type QuotaWeek = "week" | "lastWeek";
export type QuotaTab = QuotaDay | QuotaWeek;

function addDivider(container: ContainerBuilder): void {
    container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
}

/**
 * A member's time at a fixed width - "7h 12m", "0h 05m", padded left to fit double-digit hours - so
 * the times line up as a column at the start of every line.
 */
function formatHmFixed(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return `${h}h ${String(m).padStart(2, "0")}m`.padStart(7, " ");
}

export function quotaPageCount(report: { members: unknown[] }): number {
    return Math.max(1, Math.ceil(report.members.length / QUOTA_MEMBERS_PER_PAGE));
}

const memberLine = (m: QuotaMember) => `> \`${formatHmFixed(m.activeSeconds)}\` <@${m.discordUserId}>`;

/**
 * One page of the member list (most active first), split into labelled groups - "- `✅ Hit · N`" then
 * "- `⏳ Not yet · N`" (or "❌ Missed" once the day is over), members quoted under each, one per line.
 * A group's label shows on every page that has some of its members, always with the group's full count.
 * One text block per group, so Discord puts a gap between them.
 */
function memberPage(members: QuotaMember[], target: number, page: number, inProgress: boolean): string[] {
    if (members.length === 0) return ["-# Nobody"];
    const hits = hitCount(members, target);
    const from = page * QUOTA_MEMBERS_PER_PAGE;
    const slice = members.slice(from, from + QUOTA_MEMBERS_PER_PAGE);
    const pageHits = slice.filter((m) => m.activeSeconds >= target);
    const pageMisses = slice.filter((m) => m.activeSeconds < target);

    const blocks: string[] = [];
    if (pageHits.length > 0) blocks.push(`- \`✅ Hit · ${hits}\`\n${pageHits.map(memberLine).join("\n")}`);
    if (pageMisses.length > 0) {
        const label = inProgress ? "⏳ Not yet" : "❌ Missed";
        blocks.push(`- \`${label} · ${members.length - hits}\`\n${pageMisses.map(memberLine).join("\n")}`);
    }
    return blocks;
}

/** One quota day's card, for one quota role and one page of its members. */
export function buildQuotaDayContainer(report: QuotaDayReport, label: string, roleIndex: number, page: number): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(0x5865f2);
    // The window's last minute, so it reads "21:00 to 20:59" instead of ending on the next day's start.
    const displayEnd = unix(new Date(report.end.getTime() - 60_000));
    container.addTextDisplayComponents((td) =>
        td.setContent(`## Quotas · ${label}\n> -# from <t:${unix(report.start)}:f> to <t:${displayEnd}:f>`),
    );
    addDivider(container);

    const role = report.roles[roleIndex];
    if (!role) {
        container.addTextDisplayComponents((td) => td.setContent("-# No quota roles configured - create one with `/admin quotas`."));
        return container;
    }

    const target = role.quota_target_seconds;
    const lines = [`### <@&${role.role_id}>`, `-# Target: \`${formatHm(target)}\` per day`];
    if (role.quota_window_hours !== 24) {
        lines.push(`-# ⚠️ This role really counts the last ${role.quota_window_hours}h - this view only looks at the quota day.`);
    }
    container.addTextDisplayComponents((td) => td.setContent(lines.join("\n")));
    for (const block of memberPage(report.members, target, page, report.inProgress)) {
        container.addTextDisplayComponents((td) => td.setContent(block));
    }
    return container;
}

const WEEK_LABELS: Record<WeekGroup, string> = {
    below: "❌ Below",
    hit: "✅ Reached",
    new: "🆕 New this week",
    paused: "⏸️ Paused",
    exempt: "🛡️ Exempt",
};

/** One week against the weekly minimum: the members below first, with their channel and what is left. */
export function buildWeekContainer(report: WeekReport, label: string, page: number): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(0x5865f2);
    const displayEnd = unix(new Date(report.end.getTime() - 60_000));
    container.addTextDisplayComponents((td) =>
        td.setContent(
            `## Weekly minimum, ${label.toLowerCase()}\n> -# from <t:${unix(report.start)}:f> to <t:${displayEnd}:f>\n-# Target: \`${formatHm(report.targetS)}\``,
        ),
    );
    addDivider(container);
    const line = (m: WeekMember) => {
        const left = m.group === "below" && report.inProgress ? `, \`${formatLeft(report.targetS, m.activeSeconds)}\` left` : "";
        return `> \`${formatHmFixed(m.activeSeconds)}\` <@${m.discordUserId}> <#${m.channelId}>${left}`;
    };
    const slice = report.members.slice(page * QUOTA_MEMBERS_PER_PAGE, (page + 1) * QUOTA_MEMBERS_PER_PAGE);
    if (slice.length === 0) container.addTextDisplayComponents((td) => td.setContent("-# Nobody"));
    for (const group of WEEK_GROUPS) {
        const shown = slice.filter((m) => m.group === group);
        if (shown.length === 0) continue;
        const total = report.members.filter((m) => m.group === group).length;
        const name = group === "below" && report.inProgress ? "⏳ Not yet" : WEEK_LABELS[group];
        container.addTextDisplayComponents((td) => td.setContent(`- \`${name}: ${total}\`\n${shown.map(line).join("\n")}`));
    }
    return container;
}

export interface QuotaStatsInput {
    reports: Record<QuotaDay, QuotaDayReport>;
    /** Only in a server with a weekly minimum. */
    weeks?: Record<QuotaWeek, WeekReport> | null;
    /** The tab to open on; by default today, or this week when the server has no quota roles. */
    tab?: QuotaTab;
    /** Adds a Back button that ends the view - for opening it as a child. */
    child?: boolean;
    /** Quota role id -> its name, for the role select (a select option can't render a mention). */
    roleNames: Record<string, string>;
    /** Opens on this quota role. */
    roleId?: string;
}

interface QuotaStatsState extends QuotaStatsInput {
    tab: QuotaTab;
    roleIndex: number;
    page: number;
}

const TAB_LABELS: Record<QuotaTab, string> = { lastWeek: "Last week", week: "This week", yesterday: "Yesterday", today: "Today" };

/** Week tabs need a weekly minimum; day tabs hide when it is all the server has. */
function tabsOf(s: QuotaStatsInput): QuotaTab[] {
    const days: QuotaTab[] = s.weeks && s.reports.today.roles.length === 0 ? [] : ["yesterday", "today"];
    return s.weeks ? ["lastWeek", "week", ...days] : days;
}

const isWeek = (tab: QuotaTab): tab is QuotaWeek => tab === "week" || tab === "lastWeek";

const reportOf = (s: QuotaStatsState) => (isWeek(s.tab) ? s.weeks?.[s.tab] : undefined) ?? s.reports[isWeek(s.tab) ? "today" : s.tab];

/**
 * `/stats quotas`: one quota role at a time (a select picks it when there's more than one), its
 * members as one paginated list, tabs for the days, and tabs for the weeks when the server has a weekly
 * minimum. Everything is loaded upfront; switching the tab or the role goes back to page 1.
 */
export const quotaStatsView: ViewDefinition<QuotaStatsState, void, QuotaStatsInput> = defineView<QuotaStatsState, void, QuotaStatsInput>({
    name: "biomehunt.stats-quotas",
    initial: (input) => ({
        ...input,
        tab: input.tab ?? tabsOf(input).at(-1) ?? "today",
        roleIndex: Math.max(
            0,
            input.reports.today.roles.findIndex((r) => r.role_id === input.roleId),
        ),
        page: 0,
    }),
    render: (state, kit): ViewPayload => {
        const week = isWeek(state.tab) ? state.weeks?.[state.tab] : undefined;
        const report = state.reports[state.tab === "yesterday" ? "yesterday" : "today"];
        const pages = quotaPageCount(reportOf(state));
        const rows: ActionRowBuilder<ButtonBuilder>[] = [];

        const roleRow =
            !week && report.roles.length > 1
                ? [
                      kit.row(
                          kit.stringSelect("role", (s) =>
                              s.setPlaceholder("Quota role").addOptions(
                                  report.roles.slice(0, 25).map((r, i) => ({
                                      label: state.roleNames[r.role_id] ?? `Role ${r.role_id}`,
                                      value: String(i),
                                      default: i === state.roleIndex,
                                  })),
                              ),
                          ),
                      ),
                  ]
                : [];
        if ((week || report.roles.length > 0) && pages > 1) rows.push(paginationRow(kit, state.page, pages));
        rows.push(
            new ActionRowBuilder<ButtonBuilder>().addComponents(
                ...tabsOf(state).map((tab) =>
                    kit.button(`tab:${tab}`, (b) =>
                        b.setLabel(TAB_LABELS[tab]).setStyle(state.tab === tab ? ButtonStyle.Primary : ButtonStyle.Secondary),
                    ),
                ),
                ...(state.child ? [kit.button("back", (b) => b.setLabel("Back"))] : []),
            ),
        );

        return {
            flags: MessageFlags.IsComponentsV2,
            components: [
                week
                    ? buildWeekContainer(week, TAB_LABELS[state.tab], state.page)
                    : buildQuotaDayContainer(report, TAB_LABELS[state.tab], state.roleIndex, state.page),
                ...roleRow,
                ...rows,
            ],
        };
    },
    on: {
        ...paginationHandlers<QuotaStatsState>({ pages: (s) => quotaPageCount(reportOf(s)) }),
        back: (c) => c.done(),
        role: (c) => {
            c.state.roleIndex = Number(c.values[0]);
            c.state.page = 0;
        },
        ...Object.fromEntries(
            (Object.keys(TAB_LABELS) as QuotaTab[]).map((tab) => [
                `tab:${tab}`,
                (c: HandlerContext<QuotaStatsState, void>) => {
                    Object.assign(c.state, { tab, page: 0 });
                },
            ]),
        ),
    },
});
