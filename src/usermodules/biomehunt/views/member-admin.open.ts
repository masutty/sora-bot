import { type Guild, type GuildMember, RESTJSONErrorCodes } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import type { CommandArgs, CommandContext } from "@/define";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import { getUserByDiscordId, LEFT_AT_UNKNOWN, markMembersLeft } from "../repository/users.repository";
import { forStaff, staffLevel } from "../services/staff.service";
import { defaultLeftMemberDeps, leftMemberView } from "./left-member.view";
import { defaultMemberAdminDeps, memberAdminView } from "./member-admin.view";

/** Someone a staff member asked about; `member` is `null` when they are not in the server. */
export interface MemberTarget {
    id: string;
    member: GuildMember | null;
}

const USER_ID = /^(?:<@!?(\d+)>|(\d{17,20}))$/;

const NOT_IN_SERVER = "That user isn't in this server.";

/** `null` only when Discord says they are not a member. An outage throws, so nobody is taken as gone by mistake. */
export async function fetchMember(guild: Guild, userId: string): Promise<GuildMember | null> {
    try {
        return await guild.members.fetch(userId);
    } catch (err) {
        const code = (err as { code?: unknown } | null)?.code;
        if (code === RESTJSONErrorCodes.UnknownMember || code === RESTJSONErrorCodes.UnknownUser) return null;
        throw err;
    }
}

/**
 * The clicked, picked or typed user - `null` when the argument names nobody. It reads the raw value:
 * `getUser` and `getMember` refuse people who left or deleted their account.
 */
export async function resolveTarget(args: CommandArgs, guild: Guild, name = "user"): Promise<MemberTarget | null> {
    const match = args.getString(name)?.trim().match(USER_ID);
    const id = match?.[1] ?? match?.[2];
    if (!id) return null;
    return { id, member: await fetchMember(guild, id) };
}

/** The panel for someone who left, who has a profile here. */
export async function leftMemberPanel(client: BotClient, guild: Guild, userId: string, adminId: string, limited: boolean) {
    // In case the bot didn't see them leave.
    await markMembersLeft(guild.id, [userId], LEFT_AT_UNKNOWN);
    const name = await client.users.fetch(userId).then(
        (user) => user.username,
        () => userId,
    );
    const panel = leftMemberView(name, defaultLeftMemberDeps(client, guild, userId, adminId), { limited });
    return forStaff(guild, limited ? "mod" : "admin", panel);
}

/**
 * Opens the Member panel for `target`, the reduced one when they left, or says they are not in this server.
 * Shared by `/admin member` and the "Manage member" user context menu.
 */
export async function openMemberAdmin(ctx: CommandContext, guild: Guild, target: MemberTarget | null): Promise<void> {
    if (target?.member) {
        await ctx.defer();
        const deps = defaultMemberAdminDeps(ctx.client, guild, target.member, ctx.user.id);
        const limited = staffLevel(ctx.member) !== "admin";
        await ctx.open(forStaff(guild, limited ? "mod" : "admin", memberAdminView(target.member, deps, { limited })), undefined);
        return;
    }
    if (!target || !(await getUserByDiscordId(guild.id, target.id))) {
        await ctx.defer({ ephemeral: true });
        await ctx.reply({ ...EmbedFormatter.info(NOT_IN_SERVER), allowedMentions: NO_PINGS });
        return;
    }
    await ctx.defer();
    const limited = staffLevel(ctx.member) !== "admin";
    await ctx.open(await leftMemberPanel(ctx.client, guild, target.id, ctx.user.id, limited), undefined);
}
