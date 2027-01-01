import type * as grantsRepo from "../repository/grants.repository";
import { VanityError } from "../types";

export type VanityRepo = Pick<
    typeof grantsRepo,
    "addVanityRole" | "isVanityRole" | "listVanityRoles" | "deleteRole" | "grant" | "revoke" | "listUserRoles" | "listRoleMembers"
>;

/** The Discord side of vanity roles, injected so tests never touch a client. */
export interface VanityDiscord {
    /** Why `actorId` can't have the bot give the role, or null. */
    canGive(guildId: string, actorId: string, roleId: string): Promise<string | null>;
    /** Why `actorId` may not hand this role to others, or null: also a staff role of any module. */
    handOutProblem(guildId: string, actorId: string, roleId: string): Promise<string | null>;
    isStaffRole(guildId: string, roleId: string): Promise<boolean>;
    /** False when the role is gone, managed, or not below the bot's highest role. */
    canBotGive(guildId: string, roleId: string): Promise<boolean>;
    /** The warning for a role carrying staff permissions, or null. */
    danger(guildId: string, roleId: string): string | null;
    /** False when the role was deleted (even while the bot was offline). */
    roleExists(guildId: string, roleId: string): boolean;
    /** Which of these members have the role on, asked in bulk (members not in the server are left out). */
    holding(guildId: string, roleId: string, userIds: string[]): Promise<string[]>;
    /** The member's role ids, or null when they're not in the server. */
    memberRoles(guildId: string, userId: string): Promise<string[] | null>;
    add(guildId: string, userId: string, roleId: string): Promise<void>;
    remove(guildId: string, userId: string, roleId: string): Promise<void>;
}

export interface ApplyResult {
    text: string;
    /** The page's roles the member has now. */
    on: string[];
}

const ROLE_FAILED = "so check my role position.";

export interface VanityChoices {
    roles: { id: string; on: boolean }[];
    /** Granted roles the bot can't give anymore. */
    unreachable: string[];
}

const mentions = (ids: string[]) => ids.map((id) => `<@&${id}>`).join(", ");
const users = (ids: string[]) => ids.map((id) => `<@${id}>`).join(", ");

export function vanityService(repo: VanityRepo, discord: VanityDiscord) {
    /** Taking a role away needs the same rank as giving it. */
    const mustManage = async (guildId: string, by: string, roleId: string) => {
        const refusal = await discord.canGive(guildId, by, roleId);
        if (refusal) throw new VanityError(refusal);
    };
    /** Giving also asks about staff roles; taking one away doesn't, as it makes no one staff. */
    const mustGive = async (guildId: string, by: string, roleId: string) => {
        await mustManage(guildId, by, roleId);
        const refusal = await discord.handOutProblem(guildId, by, roleId);
        if (refusal) throw new VanityError(refusal);
    };
    /** A member may turn a role on only while the bot can give it, it carries no staff permission and no module made it a staff role. */
    const canTurnOn = async (guildId: string, roleId: string) =>
        (await discord.canBotGive(guildId, roleId)) && !discord.danger(guildId, roleId) && !(await discord.isStaffRole(guildId, roleId));

    return {
        mustManage,

        /** Makes a role a vanity role: whoever does it must be able to give it. */
        async makeVanity(guildId: string, by: string, roleId: string, opts: { orExisting?: boolean } = {}): Promise<string> {
            await mustGive(guildId, by, roleId);
            if (!(await repo.addVanityRole(guildId, roleId, by))) {
                const already = `<@&${roleId}> is already a vanity role.`;
                if (opts.orExisting) return already;
                throw new VanityError(already);
            }
            const danger = (await discord.isStaffRole(guildId, roleId))
                ? "⚠️ It is a staff role, so members can't turn it on."
                : discord.danger(guildId, roleId);
            return `<@&${roleId}> is now a vanity role.${danger ? `\n${danger}` : ""}`;
        },

        /** Stops a role being a vanity role; its grants go with it, the role stays on whoever has it. */
        async unmakeVanity(guildId: string, by: string, roleId: string): Promise<void> {
            await mustManage(guildId, by, roleId);
            await repo.deleteRole(guildId, roleId);
        },

        /** The server's vanity roles; roles deleted while the bot was offline are dropped here. */
        async roles(guildId: string) {
            const all = await repo.listVanityRoles(guildId);
            const live = [];
            for (const role of all) {
                if (discord.roleExists(guildId, role.roleId)) live.push(role);
                else await repo.deleteRole(guildId, role.roleId);
            }
            return live;
        },

        members: (guildId: string, roleId: string) => repo.listRoleMembers(guildId, roleId),

        /** The roles granted to a member. */
        granted: (guildId: string, userId: string) => repo.listUserRoles(guildId, userId),

        /** The members granted the role who have it on now. */
        async holders(guildId: string, roleId: string): Promise<string[]> {
            return discord.holding(guildId, roleId, await repo.listRoleMembers(guildId, roleId));
        },

        async grant({
            guildId,
            by,
            userIds,
            roleId,
        }: {
            guildId: string;
            by: string;
            userIds: string[];
            roleId: string;
        }): Promise<{ kind: "notVanity" } | { kind: "done"; text: string }> {
            if (!(await repo.isVanityRole(guildId, roleId))) return { kind: "notVanity" };
            await mustGive(guildId, by, roleId);
            const added: string[] = [];
            const had: string[] = [];
            for (const userId of userIds) ((await repo.grant(guildId, userId, roleId, by)) ? added : had).push(userId);
            const lines = [
                added.length ? `Granted <@&${roleId}> to ${users(added)}.` : null,
                had.length ? `${users(had)} already ${had.length === 1 ? "has" : "have"} <@&${roleId}>.` : null,
            ];
            return { kind: "done", text: lines.filter(Boolean).join("\n") };
        },

        /** Takes the permission only; `holding` are the members who still have the role on. */
        async revoke({
            guildId,
            by,
            userIds,
            roleId,
        }: {
            guildId: string;
            by: string;
            userIds: string[];
            roleId: string;
        }): Promise<{ text: string; holding: string[] }> {
            await mustManage(guildId, by, roleId);
            const revoked: string[] = [];
            for (const userId of userIds) if (await repo.revoke(guildId, userId, roleId)) revoked.push(userId);
            if (revoked.length === 0)
                throw new VanityError(
                    `${users(userIds)} ${userIds.length === 1 ? "doesn't" : "don't"} have <@&${roleId}> as a vanity role.`,
                );
            const missing = userIds.filter((id) => !revoked.includes(id));
            const lines = [`Revoked <@&${roleId}> from ${users(revoked)}.`, missing.length ? `${users(missing)} didn't have it.` : null];
            return { text: lines.filter(Boolean).join("\n"), holding: await discord.holding(guildId, roleId, revoked) };
        },

        /** Removes the role from a few members right away (for many, use the role batch). */
        async takeOff(guildId: string, userIds: string[], roleId: string): Promise<string> {
            const failed: string[] = [];
            for (const userId of userIds) await discord.remove(guildId, userId, roleId).catch(() => failed.push(userId));
            if (failed.length) throw new VanityError(`I couldn't remove <@&${roleId}> from ${users(failed)}, ${ROLE_FAILED}`);
            return `Took <@&${roleId}> off ${users(userIds)}.`;
        },

        async choices(guildId: string, userId: string): Promise<VanityChoices> {
            const granted = await repo.listUserRoles(guildId, userId);
            const has = new Set((await discord.memberRoles(guildId, userId)) ?? []);
            const result: VanityChoices = { roles: [], unreachable: [] };
            for (const id of granted) {
                if (!discord.roleExists(guildId, id)) {
                    await repo.deleteRole(guildId, id);
                    continue;
                }
                if (await canTurnOn(guildId, id)) result.roles.push({ id, on: has.has(id) });
                else result.unreachable.push(id);
            }
            return result;
        },

        /** Sets the roles of one page to `picked`: the rest of the member's roles stay as they are. A failed role doesn't stop the others. */
        async apply({
            guildId,
            userId,
            pageRoles,
            picked,
        }: {
            guildId: string;
            userId: string;
            pageRoles: string[];
            picked: string[];
        }): Promise<ApplyResult> {
            const granted = new Set(await repo.listUserRoles(guildId, userId));
            const has = new Set((await discord.memberRoles(guildId, userId)) ?? []);
            const want = new Set(picked);
            const page = pageRoles.filter((id) => granted.has(id));
            const added: string[] = [];
            const removed: string[] = [];
            const failed: string[] = [];
            for (const id of page) {
                const change = want.has(id) && !has.has(id) ? "add" : !want.has(id) && has.has(id) ? "remove" : null;
                if (!change) continue;
                if (change === "add" && !(await canTurnOn(guildId, id))) {
                    failed.push(id);
                    continue;
                }
                try {
                    await discord[change](guildId, userId, id);
                    (change === "add" ? added : removed).push(id);
                    if (change === "add") has.add(id);
                    else has.delete(id);
                } catch {
                    failed.push(id);
                }
            }
            const parts = [
                added.length ? `Added ${mentions(added)}.` : null,
                removed.length ? `Removed ${mentions(removed)}.` : null,
                failed.length ? `I couldn't change ${mentions(failed)}, ${ROLE_FAILED}` : null,
            ];
            return { text: parts.filter(Boolean).join(" ") || "Nothing changed.", on: page.filter((id) => has.has(id)) };
        },
    };
}

export type VanityService = ReturnType<typeof vanityService>;
