import type { GuildMember, User } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import { config } from "../config";
import type { CommandDefinition } from "../types";

interface GuardContext {
    user: User;
    member: GuildMember | null;
    /** The subcommand being run (`"sub"` or `"group:sub"`), for `staff`. */
    path?: string | null;
}

export async function checkGuards(ctx: GuardContext, cmd: CommandDefinition): Promise<string | null> {
    if (cmd.botOwnerOnly && !config.bot.ownerIds.includes(ctx.user.id)) {
        return "This command is restricted to my developers!";
    }

    if (cmd.allowedUsers?.length && !cmd.allowedUsers.includes(ctx.user.id)) {
        return "You don't have permission to run this command!";
    }

    const isAdministrator = ctx.member?.permissions.has(PermissionFlagsBits.Administrator) ?? false;
    const isStaff = Boolean(cmd.adminOnly && !isAdministrator && ctx.member && cmd.staff?.allows(ctx.member, ctx.path ?? null));

    if (cmd.adminOnly && !isAdministrator && !isStaff) {
        return "This command requires administrator permission!";
    }

    if (cmd.permissions?.length) {
        for (const perm of cmd.permissions) {
            if (!ctx.member?.permissions.has(perm)) {
                return "You don't have the required permissions to run this command.";
            }
        }
    }

    const requiredPerms = cmd.options?.toJSON().default_member_permissions;
    if (requiredPerms && !isStaff && !ctx.member?.permissions.has(BigInt(requiredPerms))) {
        return "You don't have permission to use this command.";
    }

    return null;
}
