/**
 * The roles that make someone staff in a module (ticket staff, moderators...). A module says how to read
 * its own with `staffRoles` on its cog, and every module that gives a role asks here first: otherwise
 * anyone who may give roles could make themselves staff of another module.
 */
import { type Guild, type GuildMember, PermissionFlagsBits } from "discord.js";
import { Logger } from "@/utils/logging";

const logger = new Logger("core.roles.staff");

/** The ids of a module's staff roles in a server, from its cache or the database. */
export type StaffRoleReader = (guildId: string) => readonly string[] | Promise<readonly string[]>;

declare module "../../types" {
    interface Cog {
        /** The roles that make someone staff in this module. Only Discord's Administrator may hand them out through the bot, also while the module is off. */
        staffRoles?: StaffRoleReader;
    }
}

const readers = new Map<string, StaffRoleReader>();

/** The cog loader calls it: a cog declares `staffRoles` instead. Unloading a cog keeps them; `undefined` is for a cog that has none. */
export function registerStaffRoles(module: string, read: StaffRoleReader | undefined): void {
    if (read) readers.set(module, read);
    else readers.delete(module);
}

/** Whether any module uses this role for its staff. Yes when a module can't be read: better to refuse than to make someone staff. */
export async function isStaffRole(guildId: string, roleId: string): Promise<boolean> {
    const answers = await Promise.all(
        [...readers].map(async ([module, read]) => {
            try {
                return (await read(guildId)).includes(roleId);
            } catch (err) {
                logger.error(err instanceof Error ? err : new Error(String(err)), { module, guildId, phase: "read staff roles" });
                return true;
            }
        }),
    );
    return answers.includes(true);
}

export const STAFF_ROLE_REFUSAL = "Only members with Discord's Administrator permission can hand out a staff role.";

type Giver = Pick<GuildMember, "id" | "roles" | "permissions">;

/**
 * Why this person may not hand out this role, or null: a staff role of any module, a role not below
 * theirs, or one with a permission they don't have. Discord's Administrator may hand out any. Ask when
 * the role is picked and again when the bot gives it. It says nothing about the bot's own limits (`roleProblem`).
 */
export async function handOutProblem(guild: Guild, userId: string, roleId: string): Promise<string | null> {
    // From the cache: the member events keep it current.
    const giver: Giver | null = await guild.members.fetch(userId).catch(() => null);
    if (!giver) return "You are not in this server anymore.";
    if (giver.permissions.has(PermissionFlagsBits.Administrator)) return null;
    const role = guild.roles.cache.get(roleId);
    if (!role) return "That role no longer exists.";
    if (await isStaffRole(guild.id, roleId)) return STAFF_ROLE_REFUSAL;
    if (role.position >= giver.roles.highest.position) return "Your highest role is not above that role.";
    if (!giver.permissions.has(role.permissions)) return "That role has permissions you don't have.";
    return null;
}
