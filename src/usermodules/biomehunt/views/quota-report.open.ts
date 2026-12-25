import type { Guild } from "discord.js";
import { getWeeklyMinimum } from "../repository/weekly-minimum.repository";
import { loadQuotaDayReport } from "../services/quota.service";
import { loadWeekReport } from "../services/weekly-minimum.service";
import type { QuotaStatsInput } from "./quota-report.view";

/**
 * Today's and yesterday's quota reports, and the two weeks when the server has a weekly minimum. Members who left the server keep their hunter profile, but
 * shouldn't pad the "not yet" list - so only members the guild still has count (needs the GuildMembers intent).
 */
export async function loadQuotaStatsInput(guild: Guild): Promise<QuotaStatsInput> {
    const members = await guild.members.fetch();
    const isInGuild = (discordUserId: string) => members.has(discordUserId);
    const now = new Date();
    const minimum = await getWeeklyMinimum(guild.id);
    const [today, yesterday, week, lastWeek] = await Promise.all([
        loadQuotaDayReport(guild.id, 0, isInGuild, now),
        loadQuotaDayReport(guild.id, 1, isInGuild, now),
        minimum && loadWeekReport(minimum, members, 0, now),
        minimum && loadWeekReport(minimum, members, 1, now),
    ]);
    const roleNames = Object.fromEntries(
        today.roles.map((r) => [r.role_id, guild.roles.cache.get(r.role_id)?.name ?? `Role ${r.role_id}`]),
    );
    return { reports: { today, yesterday }, weeks: week && lastWeek ? { week, lastWeek } : null, roleNames };
}
