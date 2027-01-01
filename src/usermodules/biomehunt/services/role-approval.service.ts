import type { Guild } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { isStaffRole } from "@/define";
import { approveRole, isRoleApproved, revokeRoleApproval } from "../repository/role-approvals.repository";
import { releaseRoleJobs } from "../repository/role-jobs.repository";
import type { RoleUse } from "../types";
import { clearLogDedup, guildLog } from "./guild-log.service";
import { isAdministrator } from "./staff.service";

/*
 * A role can become a staff role after it was picked for the shop, a quota, a badge or an activity status. The bot
 * then gives it only if an Administrator picked it for that while it already was one.
 */

const dedupKey = (roleId: string, use: RoleUse) => `staff-role:${use}:${roleId}`;

/** How an Administrator picks the role again. */
const PICK_AGAIN: Record<RoleUse, string> = {
    status: "clears it in `/admin settings` under Roles, and picks it again",
    quota: "presses Add quota in `/admin quotas` and picks it again",
    badge: "sets it again with `/admin badges-set`",
    shop: "opens its item in `/admin shop` and picks it again",
};

/**
 * Call when someone picks a role for `use`, and when a change makes the role easier to get (`picked` false), before
 * saving it. Only an Administrator's pick of a staff role approves it. Anyone else's change ends an older approval:
 * it was for something else than what is set now.
 */
export async function recordRolePick(guild: Guild, userId: string, roleId: string, use: RoleUse, picked = true): Promise<void> {
    if (!(await isAdministrator(guild, userId))) {
        await revokeRoleApproval(guild.id, roleId, use);
        return;
    }
    if (!picked) return;
    if (!(await isStaffRole(guild.id, roleId))) {
        await revokeRoleApproval(guild.id, roleId, use);
        return;
    }
    await approveRole(guild.id, roleId, use, userId);
    clearLogDedup(guild.id, dedupKey(roleId, use));
    await releaseRoleJobs(guild.id, roleId, use);
}

/** Whether the bot may give this role for `use` now. Removing one is never asked about. */
export async function mayGiveRole(guildId: string, roleId: string, use: RoleUse): Promise<boolean> {
    return !(await isStaffRole(guildId, roleId)) || (await isRoleApproved(guildId, roleId, use));
}

/** `mayGiveRole` that asks once per role: for one tick of a worker, which gives the same few roles to many members. */
export function createRoleGate(ask = mayGiveRole): typeof mayGiveRole {
    const answers = new Map<string, Promise<boolean>>();
    return (guildId, roleId, use) => {
        const key = `${guildId}:${roleId}:${use}`;
        const answer = answers.get(key) ?? ask(guildId, roleId, use);
        answers.set(key, answer);
        return answer;
    };
}

/** Tells the server's log, once per role and use, that the bot holds a staff role back and who can change that. */
export async function reportHeldRole(log: (entry: Parameters<typeof guildLog>[2]) => Promise<void>, roleId: string, use: RoleUse) {
    await log({
        kind: "warning",
        title: "⚠️ I didn't give a staff role",
        body: `<@&${roleId}> makes someone staff, so I only give it if a member with Discord's Administrator permission ${PICK_AGAIN[use]}.`,
        dedupKey: dedupKey(roleId, use),
    });
}

export const reportHeldRoleIn = (client: BotClient, guildId: string, roleId: string, use: RoleUse) =>
    reportHeldRole((entry) => guildLog(client, guildId, entry), roleId, use);
