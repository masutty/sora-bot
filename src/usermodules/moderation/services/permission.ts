import { PermissionFlagsBits } from "discord.js";
import { ModerationError, type ModSettings } from "../types";

/** The native permission a moderation action needs while no moderator role is set. */
export type ModAction = "moderate" | "kick" | "ban" | "messages" | "roles";

export const NATIVE_PERMISSION: Record<ModAction, bigint> = {
    moderate: PermissionFlagsBits.ModerateMembers,
    kick: PermissionFlagsBits.KickMembers,
    ban: PermissionFlagsBits.BanMembers,
    messages: PermissionFlagsBits.ManageMessages,
    roles: PermissionFlagsBits.ManageRoles,
};

/** A guild member as slash, prefix and component interactions give it (role list or role manager). */
export interface ModMember {
    permissions: { has(permission: bigint): boolean } | null;
    roles?: string[] | { cache: { has(id: string): boolean } };
}

type RoleSettings = Pick<ModSettings, "moderator_role_ids">;

const hasRole = (member: ModMember, roleId: string) =>
    Array.isArray(member.roles) ? member.roles.includes(roleId) : (member.roles?.cache.has(roleId) ?? false);

/** With moderator roles set: one of them or Administrator. Without: the native permission of the action. */
export function canModerate(member: ModMember, action: ModAction, settings: RoleSettings): boolean {
    const permissions = member.permissions;
    if (settings.moderator_role_ids.length > 0) {
        return (
            (permissions?.has(PermissionFlagsBits.Administrator) ?? false) || settings.moderator_role_ids.some((id) => hasRole(member, id))
        );
    }
    return permissions?.has(NATIVE_PERMISSION[action]) ?? false;
}

export function assertCanModerate(member: ModMember, action: ModAction, settings: RoleSettings): void {
    if (canModerate(member, action, settings)) return;
    const roles = settings.moderator_role_ids.map((id) => `<@&${id}>`).join(" or ");
    throw new ModerationError(roles ? `You need ${roles} to do that.` : "You don't have permission to do that.");
}

/** `moderator settings`: Administrator or Manage Server, never a moderator role. */
export const canManageSettings = (member: ModMember): boolean => member.permissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
