import type { GuildMember } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { createFairRunner, type FairRunner } from "@/utils/fair-runner";
import { NO_PINGS, unix } from "@/utils/format";
import { Logger } from "@/utils/logging";
import {
    claimWeekClose,
    claimWeekReminder,
    getDueWeeklyMinimums,
    getWeekActivity,
    type WeekActivityRow,
} from "../repository/weekly-minimum.repository";
import { settings } from "../settings";
import type { WeeklyMinimum } from "../types";
import { type GuildLogEntry, guildLog } from "./guild-log.service";

const logger = new Logger("biomehunt.services.weekly-minimum");

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
/** Members named in the closing report; the rest are in `/stats quotas`. */
const REPORT_MEMBERS = 25;

/** "3h 12m" / "45m" / "0m". */
export function formatHm(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (h === 0) return `${m}m`;
    return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** What is left to the target, rounded up: "0m left" would read as done. */
export const formatLeft = (targetS: number, activeS: number) => formatHm(Math.ceil((targetS - activeS) / 60) * 60);

/** The fixed week that `now` is in, from one closing time to the next; `weeksBack` steps back whole weeks. */
export function weekWindow(closeDayUtc: number, closeHourUtc: number, now: Date, weeksBack = 0): { start: Date; end: Date } {
    const daysAhead = (closeDayUtc - now.getUTCDay() + 7) % 7;
    let end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + daysAhead, closeHourUtc);
    if (end <= now.getTime()) end += WEEK_MS;
    end -= weeksBack * WEEK_MS;
    return { start: new Date(end - WEEK_MS), end: new Date(end) };
}

/** Sets when the current week closes. A reminder that would already be late is skipped until next week. */
export function schedule(m: Omit<WeeklyMinimum, "next_close_at" | "reminded">, now: Date): WeeklyMinimum {
    const { end } = weekWindow(m.close_day_utc, m.close_hour_utc, now);
    return { ...m, next_close_at: end, reminded: end.getTime() - now.getTime() < DAY_MS };
}

export const WEEK_GROUPS = ["below", "hit", "new", "paused", "exempt"] as const;
export type WeekGroup = (typeof WEEK_GROUPS)[number];

export interface WeekMember {
    discordUserId: string;
    channelId: string;
    activeSeconds: number;
    group: WeekGroup;
}

export interface WeekReport {
    start: Date;
    end: Date;
    inProgress: boolean;
    targetS: number;
    /** Members below come first, the furthest from the target on top; then the other groups in `WEEK_GROUPS` order. */
    members: WeekMember[];
}

export const isExempt = (m: Pick<WeeklyMinimum, "exempt_role_ids" | "exempt_user_ids">, userId: string, roleIds: string[]) =>
    m.exempt_user_ids.includes(userId) || roleIds.some((id) => m.exempt_role_ids.includes(id));

/** Sorts members into groups. `rolesOf` gives null for someone who left the server: they are dropped. */
export function groupWeek(
    m: WeeklyMinimum,
    rows: WeekActivityRow[],
    weekStart: Date,
    rolesOf: (discordUserId: string) => string[] | null,
): WeekMember[] {
    const groupOf = (r: WeekActivityRow, roleIds: string[]): WeekGroup => {
        if (isExempt(m, r.discordUserId, roleIds)) return "exempt";
        if (r.activeSeconds >= m.target_seconds) return "hit";
        if (r.paused) return "paused";
        // Joined with the week already running: they never had the whole week.
        return r.joinedAt > weekStart ? "new" : "below";
    };
    return rows
        .flatMap((r) => {
            const roleIds = rolesOf(r.discordUserId);
            if (!roleIds) return [];
            const { discordUserId, channelId, activeSeconds } = r;
            return [{ discordUserId, channelId, activeSeconds, group: groupOf(r, roleIds) }];
        })
        .sort(
            (a, b) =>
                WEEK_GROUPS.indexOf(a.group) - WEEK_GROUPS.indexOf(b.group) ||
                (a.group === "below" ? a.activeSeconds - b.activeSeconds : b.activeSeconds - a.activeSeconds),
        );
}

/** `members` is the full member list: fetched once by the caller, since Discord limits how often it can be asked for. */
export async function loadWeekReport(
    m: WeeklyMinimum,
    members: ReadonlyMap<string, GuildMember>,
    weeksBack: number,
    now = new Date(),
): Promise<WeekReport> {
    const { start, end } = weekWindow(m.close_day_utc, m.close_hour_utc, now, weeksBack);
    const rows = await getWeekActivity(m.guild_id, start, end, now);
    const rolesOf = (id: string) => {
        const member = members.get(id);
        return member ? [...member.roles.cache.keys()] : null;
    };
    return { start, end, inProgress: now < end, targetS: m.target_seconds, members: groupWeek(m, rows, start, rolesOf) };
}

/** The log channel post for a closed week, or null when nobody was in it. */
export function buildCloseEntry(report: WeekReport): GuildLogEntry | null {
    if (report.members.length === 0) return null;
    const below = report.members.filter((m) => m.group === "below");
    const hit = report.members.filter((m) => m.group === "hit").length;
    const lines = below
        .slice(0, REPORT_MEMBERS)
        .map((m) => `- <@${m.discordUserId}> <#${m.channelId}> did \`${formatHm(m.activeSeconds)}\``);
    if (below.length > REPORT_MEMBERS) lines.push(`- and ${below.length - REPORT_MEMBERS} more`);
    return {
        kind: "report",
        title: "Weekly minimum",
        body: [
            `<t:${unix(report.start)}:D> to <t:${unix(report.end)}:D>`,
            `\`✅ ${hit} reached ${formatHm(report.targetS)}\` \`❌ ${below.length} below\``,
            ...(lines.length > 0 ? ["", ...lines] : []),
        ].join("\n"),
        footer: "Everyone is in `/stats quotas`, under Last week.",
    };
}

function buildReminder(member: WeekMember, report: WeekReport): string {
    const left = formatLeft(report.targetS, member.activeSeconds);
    return `⏰ <@${member.discordUserId}> you need \`${left}\` more macro time by <t:${unix(report.end)}:F> to reach this week's \`${formatHm(report.targetS)}\`.`;
}

export interface WeeklySweepDeps {
    due: typeof getDueWeeklyMinimums;
    claimClose: typeof claimWeekClose;
    claimReminder: typeof claimWeekReminder;
    /** Null when the bot isn't in that server now. */
    report(m: WeeklyMinimum, weeksBack: number, now: Date): Promise<WeekReport | null>;
    postReport(guildId: string, entry: GuildLogEntry): Promise<void>;
    remind(channelId: string, discordUserId: string, content: string): Promise<void>;
}

export function defaultWeeklySweepDeps(client: BotClient): WeeklySweepDeps {
    return {
        due: getDueWeeklyMinimums,
        claimClose: claimWeekClose,
        claimReminder: claimWeekReminder,
        report: async (m, weeksBack, now) => {
            const guild = client.guilds.cache.get(m.guild_id);
            return guild ? loadWeekReport(m, await guild.members.fetch(), weeksBack, now) : null;
        },
        postReport: (guildId, entry) => guildLog(client, guildId, entry),
        remind: async (channelId, discordUserId, content) => {
            const channel = await client.channels.fetch(channelId);
            if (channel?.isSendable()) await channel.send({ content, allowedMentions: { ...NO_PINGS, users: [discordUserId] } });
        },
    };
}

/**
 * Posts the report of every week that closed, and reminds members still below 24h before the next
 * close. The report is loaded before claiming, so a failed load is tried again; claiming before
 * sending means a crash can lose a post but never repeat one.
 */
export async function runWeeklyMinimums(
    deps: WeeklySweepDeps,
    now = new Date(),
    runner: FairRunner = createFairRunner(settings.queues.weeklyMinimum),
): Promise<void> {
    const skip = runner.skip();
    const due = await deps.due(now, new Date(now.getTime() + DAY_MS), [...skip.keys, ...skip.guilds], settings.queues.weeklyMinimum.total);
    await runner.run(
        due,
        (m) => ({ guildId: m.guild_id, key: m.guild_id }),
        async (m) => {
            const closed = m.next_close_at <= now;
            const report = await deps.report(m, closed ? 1 : 0, now);
            if (!report) return "later";
            if (closed) {
                if (!(await deps.claimClose(m.guild_id, now, weekWindow(m.close_day_utc, m.close_hour_utc, now).end))) return;
                const entry = buildCloseEntry(report);
                if (entry) await deps.postReport(m.guild_id, entry);
                return;
            }
            if (!(await deps.claimReminder(m.guild_id))) return;
            for (const member of report.members.filter((x) => x.group === "below")) {
                await deps
                    .remind(member.channelId, member.discordUserId, buildReminder(member, report))
                    .catch((err) => logger.warn("Could not send a weekly reminder", { guildId: m.guild_id, error: String(err) }));
            }
        },
    );
}
