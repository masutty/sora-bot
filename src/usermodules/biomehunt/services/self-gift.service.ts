import type { Guild } from "discord.js";
import { handOutProblem } from "@/define";
import { getGuildBadgeRole } from "../repository/badges.repository";
import { listLiveItems } from "../repository/shop.repository";
import { type Badge, BiomeHuntError } from "../types";

/*
 * An admin's own profile must not become a way to a role they couldn't give themselves. Checked before they
 * give themselves something; what they give others is not stopped.
 */

async function requireMayHandOut(guild: Guild, adminId: string, roleIds: Array<string | null>, what: string): Promise<void> {
    for (const roleId of new Set(roleIds)) {
        const problem = roleId ? await handOutProblem(guild, adminId, roleId) : null;
        if (problem) throw new BiomeHuntError(`You can't ${what}, because it leads to <@&${roleId}>. ${problem}`);
    }
}

/** Seeds buy every role of the shop. */
export async function checkOwnSeeds(guild: Guild, adminId: string): Promise<void> {
    const roleIds = (await listLiveItems(guild.id)).map((item) => item.role_id);
    await requireMayHandOut(guild, adminId, roleIds, "add Seeds to yourself");
}

/** A badge gives the role the server set for it. */
export async function checkOwnBadge(guild: Guild, adminId: string, badge: Badge): Promise<void> {
    await requireMayHandOut(guild, adminId, [await getGuildBadgeRole(guild.id, badge)], "give yourself this badge");
}
