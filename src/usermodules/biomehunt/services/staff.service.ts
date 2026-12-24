import { type Guild, type GuildMember, type MessageComponentInteraction, PermissionFlagsBits } from "discord.js";
import type { StaffAccess } from "@/types";
import { deleteStaffRoles, getAllStaffRoles, replaceStaffRoles, type StaffRoleRow } from "../repository/staff-roles.repository";
import type { StaffLevel, StaffRoles } from "../types";

/** Every server's staff roles, kept in memory: they are read on each command, vote click and slash sync. */
const rolesByGuild = new Map<string, StaffRoles>();

const none = (): StaffRoles => ({ admin: [], mod: [] });

export function cacheStaffRoles(rows: StaffRoleRow[]): void {
    rolesByGuild.clear();
    for (const { guild_id, role_id, level } of rows) {
        const roles = rolesByGuild.get(guild_id) ?? none();
        roles[level].push(role_id);
        rolesByGuild.set(guild_id, roles);
    }
}

/** Runs before login, so the first slash sync already knows which servers have staff roles. */
export async function loadStaffRoles(): Promise<void> {
    cacheStaffRoles(await getAllStaffRoles());
}

export const getStaffRoles = (guildId: string): StaffRoles => rolesByGuild.get(guildId) ?? none();

export function hasStaffRoles(guildId: string): boolean {
    const { admin, mod } = getStaffRoles(guildId);
    return admin.length + mod.length > 0;
}

/** Saves one level's roles. True when the server went from having no staff roles to some, or back: its `/` list changes. */
export async function setStaffRoles(guildId: string, level: StaffLevel, roleIds: string[]): Promise<boolean> {
    const before = hasStaffRoles(guildId);
    await replaceStaffRoles(guildId, level, roleIds);
    rolesByGuild.set(guildId, { ...getStaffRoles(guildId), [level]: [...roleIds] });
    return before !== hasStaffRoles(guildId);
}

/**
 * Drops staff roles deleted in Discord. True when none is left, so the commands must go back to
 * administrators only. Without this they would stay listed for every member with nothing to clear.
 */
export async function forgetStaffRoles(guildId: string, isGone: (roleId: string) => boolean, remove = deleteStaffRoles): Promise<boolean> {
    const { admin, mod } = getStaffRoles(guildId);
    const gone = [...new Set([...admin, ...mod])].filter(isGone);
    if (gone.length === 0) return false;
    await remove(guildId, gone);
    const keep = (ids: string[]) => ids.filter((id) => !gone.includes(id));
    rolesByGuild.set(guildId, { admin: keep(admin), mod: keep(mod) });
    return !hasStaffRoles(guildId);
}

function levelOf(guildId: string, isAdministrator: boolean, roleIds: string[]): StaffLevel | null {
    if (isAdministrator) return "admin";
    const { admin, mod } = getStaffRoles(guildId);
    if (roleIds.some((id) => admin.includes(id))) return "admin";
    return roleIds.some((id) => mod.includes(id)) ? "mod" : null;
}

/** What a member may do with the bot. Discord's Administrator is always "admin"; with both kinds of role the higher one wins. */
export function staffLevel(member: GuildMember | null | undefined): StaffLevel | null {
    if (!member) return null;
    return levelOf(member.guild.id, member.permissions.has(PermissionFlagsBits.Administrator), [...member.roles.cache.keys()]);
}

/** The same for whoever clicked a button. */
export function clickerLevel(
    interaction: Pick<MessageComponentInteraction, "guildId" | "member" | "memberPermissions">,
): StaffLevel | null {
    const isAdministrator = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false;
    const roles = interaction.member?.roles;
    const roleIds = Array.isArray(roles) ? roles : [...(roles?.cache.keys() ?? [])];
    return levelOf(interaction.guildId ?? "", isAdministrator, roleIds);
}

const fetchMember = (guild: Guild, userId: string) => guild.members.fetch(userId).catch(() => null);

/** The same for a user id, read now: a menu left open doesn't outlive the role that opened it. */
export const staffLevelOf = async (guild: Guild, userId: string) => staffLevel(await fetchMember(guild, userId));

/** Discord's own Administrator, not a staff role: only these may choose the staff roles. */
export async function isAdministrator(guild: Guild, userId: string): Promise<boolean> {
    return (await fetchMember(guild, userId))?.permissions.has(PermissionFlagsBits.Administrator) ?? false;
}

/**
 * Why this person can't have the bot hand out a role (status, quota, badge, shop), or null. Discord's
 * Administrator may pick any; a staff role must not become a way to a role Discord wouldn't let its holder give.
 */
export async function handOutProblem(guild: Guild, userId: string, roleId: string): Promise<string | null> {
    const giver = await fetchMember(guild, userId);
    if (giver?.permissions.has(PermissionFlagsBits.Administrator)) return null;
    const { admin, mod } = getStaffRoles(guild.id);
    if (admin.includes(roleId) || mod.includes(roleId))
        return "Only members with Discord's Administrator permission can hand out a staff role.";
    const role = guild.roles.cache.get(roleId);
    if (!giver || !role) return "That role no longer exists.";
    if (role.position >= giver.roles.highest.position) return "Your highest role is not above that role.";
    if (!giver.permissions.has(role.permissions)) return "That role has permissions you don't have.";
    return null;
}

/** Help line of the commands staff roles open. */
export const STAFF_ACCESS = "Needs Administrator, or a staff role from `/admin settings`.";

/** A command's `staff`: administrator roles run all of it, moderator roles only what `moderator` allows. */
export function staffAccess(moderator: (path: string | null) => boolean): StaffAccess {
    return {
        openIn: hasStaffRoles,
        allows: (member, path) => {
            const level = staffLevel(member);
            return level === "admin" || (level === "mod" && moderator(path));
        },
    };
}
