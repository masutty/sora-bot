import type { GuildMember, User } from "discord.js";
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { config } from "../config";
import type { CommandDefinition } from "../types";
import { youNeed } from "../utils/permission-names";

interface GuardContext {
    user: User;
    member: GuildMember | null;
    /** The subcommand being run (`"sub"` or `"group:sub"`), for `staff`. */
    path?: string | null;
}

export async function checkGuards(ctx: GuardContext, cmd: CommandDefinition): Promise<string | null> {
    if (cmd.botOwnerOnly && !config.bot.ownerIds.includes(ctx.user.id)) {
        return "Only a bot owner can use this command.";
    }

    if (cmd.allowedUsers?.length && !cmd.allowedUsers.includes(ctx.user.id)) {
        return "You can't use this command.";
    }

    const isAdministrator = ctx.member?.permissions.has(PermissionFlagsBits.Administrator) ?? false;
    const isStaff = Boolean(cmd.adminOnly && !isAdministrator && ctx.member && cmd.staff?.allows(ctx.member, ctx.path ?? null));

    if (cmd.adminOnly && !isAdministrator && !isStaff) {
        return youNeed(PermissionFlagsBits.Administrator, "use this command");
    }

    if (cmd.permissions?.length) {
        const missing = cmd.permissions.filter((perm) => !ctx.member?.permissions.has(perm));
        if (missing.length) return youNeed(PermissionsBitField.resolve(missing), "use this command");
    }

    const requiredPerms = cmd.options?.toJSON().default_member_permissions;
    if (requiredPerms && !isStaff && !ctx.member?.permissions.has(BigInt(requiredPerms))) {
        return youNeed(BigInt(requiredPerms), "use this command");
    }

    return null;
}
