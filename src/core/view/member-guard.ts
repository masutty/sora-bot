/** The `allowed` of a View for members with a permission: the command's own rule, asked again on every click. */
import { type GuildMember, type PermissionResolvable, PermissionsBitField } from "discord.js";
import { config } from "@/config";
import { youNeed } from "@/utils/permission-names";

type Rule = PermissionResolvable | ((member: GuildMember) => boolean | Promise<boolean>);

/** Passes members with the permission (Administrator always has it), or the ones a function of yours accepts. */
export function memberGuard(
    guild: { members: { fetch(userId: string): Promise<GuildMember> } },
    rule: Rule,
    refusal?: string,
): (userId: string) => Promise<true | string> {
    const text =
        refusal ??
        (typeof rule === "function" ? "You can't change this anymore." : youNeed(PermissionsBitField.resolve(rule), "use this menu"));
    return async (userId) => {
        // From the cache, which the member events keep current: no request per click.
        const member = await guild.members.fetch(userId).catch(() => null);
        if (!member) return text;
        return (await (typeof rule === "function" ? rule(member) : member.permissions.has(rule))) ? true : text;
    };
}

/** The same for menus of bot owners. */
export const ownerGuard = (userId: string): true | string =>
    config.bot.ownerIds.includes(userId) ? true : "Only a bot owner can use this menu.";
