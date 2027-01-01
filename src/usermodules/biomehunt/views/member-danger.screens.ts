/** Unlink, Reset and Delete everything: shared by the member panel and the panel of someone who left. */
import type { BotClient } from "@/core/bot-client";
import { describeCommandError } from "@/core/command/user-facing-error";
import type { HandlerContext } from "@/define";
import { Logger } from "@/utils/logging";
import { countSessionsForUser, getBiomeCounts } from "../repository/activity.repository";
import { getUserBadges } from "../repository/badges.repository";
import { insertMemberLog } from "../repository/member-log.repository";
import { getUserByDiscordId } from "../repository/users.repository";
import { deleteMemberEverything, type ResetTotals, resetMemberProgress, unlinkMember } from "../services/member.service";
import { BiomeHuntError, type MemberLogEntry } from "../types";
import { plural } from "./member-admin.screens";

const logger = new Logger("biomehunt.views.member-danger");

export interface DangerDeps {
    unlink(): Promise<void>;
    /** What a reset would erase, read now. */
    resetPreview(): Promise<ResetTotals>;
    reset(): Promise<ResetTotals>;
    deleteEverything(): Promise<void>;
}

/** Writes to the member's log under `adminId`. A failed write never undoes or blocks the change. */
export function memberLogger(guildId: string, discordUserId: string, adminId: string) {
    return async (entry: MemberLogEntry): Promise<void> => {
        await insertMemberLog(guildId, discordUserId, adminId, entry).catch((err) =>
            logger.warn("Could not write the member log", { kind: entry.kind, error: String(err) }),
        );
    };
}

/** Works by id, so it serves members and people who left alike. */
export function defaultDangerDeps(client: BotClient, guildId: string, discordUserId: string, adminId: string): DangerDeps {
    const log = memberLogger(guildId, discordUserId, adminId);
    return {
        unlink: async () => {
            await unlinkMember(client, guildId, discordUserId);
            await log({ kind: "unlinked", detail: {} });
        },
        resetPreview: async () => {
            const user = await getUserByDiscordId(guildId, discordUserId);
            if (!user) throw new BiomeHuntError("That user has no profile yet.");
            const [sessions, biomes, badges] = await Promise.all([
                countSessionsForUser(user.id),
                getBiomeCounts(user.id),
                getUserBadges(user.id),
            ]);
            return {
                sessions,
                finds: biomes.reduce((sum, b) => sum + b.count, 0),
                badges: badges.length,
                seeds: user.seeds,
                xp: user.xp,
            };
        },
        reset: async () => {
            const totals = await resetMemberProgress(guildId, discordUserId);
            await log({ kind: "reset", detail: { ...totals } });
            return totals;
        },
        deleteEverything: async () => {
            await deleteMemberEverything(client, guildId, discordUserId);
            await log({ kind: "deleted_everything", detail: {} });
        },
    };
}

/** The "Gone: ..." line of a reset. */
function formatTotals(t: ResetTotals): string {
    return [
        plural(t.sessions, "session"),
        plural(t.finds, "biome find"),
        plural(t.badges, "badge"),
        `\`${t.seeds.toLocaleString("en-US")} 🌱\``,
        `\`${t.xp.toLocaleString("en-US")} XP\``,
    ].join(", ");
}

/**
 * The `unlink`, `reset` and `deleteAll` handlers. `after` redraws the panel once a change is made.
 */
export function dangerHandlers<S>(name: string, deps: DangerDeps, after: (c: HandlerContext<S, void>) => Promise<void>) {
    type Ctx = HandlerContext<S, void>;

    /** Runs a change; a failure the admin can act on is shown as a notice. */
    async function attempt<T>(c: Ctx, run: () => Promise<T>): Promise<{ value: T } | null> {
        try {
            return { value: await run() };
        } catch (err) {
            const described = describeCommandError(err);
            if (described.kind !== "user") throw err;
            await c.notify(described.message);
            return null;
        }
    }

    /** A danger-zone form: the description, then the member's name to confirm. */
    async function nameForm(c: Ctx, title: string, text: string, run: () => Promise<void>): Promise<void> {
        const values = await c.modal({
            title: `${title}: ${name}`.slice(0, 45),
            text,
            fields: [
                {
                    key: "confirm",
                    label: `Type ${name} to confirm`.length > 45 ? "Type their username to confirm" : `Type ${name} to confirm`,
                    placeholder: name,
                    required: true,
                    maxLength: 40,
                },
            ],
        });
        if (!values) return;
        if ((values.confirm ?? "").trim() !== name) {
            await c.notify(`Nothing was done. Type \`${name}\` to confirm.`);
            return;
        }
        await run();
    }

    return {
        unlink: async (c: Ctx) => {
            await nameForm(
                c,
                "Unlink, delete channel",
                "Deletes their macro channel. Profile, sessions, biomes, badges, quota status, Seeds and XP all stay. If they come back, `/bh setup` gives them a new channel and everything is still there.",
                async () => {
                    if (!(await attempt(c, () => deps.unlink()))) return;
                    await after(c);
                    await c.notify(`Unlinked ${name} and deleted their channel. Their data stays.`);
                },
            );
        },
        reset: async (c: Ctx) => {
            let gone = "";
            try {
                gone = formatTotals(await deps.resetPreview());
            } catch (err) {
                if (describeCommandError(err).kind !== "user") throw err;
                await c.notify("That user has no profile yet.");
                return;
            }
            await nameForm(
                c,
                "Reset member",
                `Erases their progress here: sessions, biomes, badges, quota status, Seeds and XP. Their macro channel and Flower stay, so they keep macroing from zero. Works on unlinked members too.\n\nGone: ${gone}.`,
                async () => {
                    const erased = await attempt(c, () => deps.reset());
                    if (!erased) return;
                    await after(c);
                    await c.notify(`Reset ${name}. Gone: ${formatTotals(erased.value)}.`);
                },
            );
        },
        deleteAll: async (c: Ctx) => {
            await nameForm(
                c,
                "Delete everything",
                "Deletes their whole profile here, macro channel included. If they run `/bh setup` again, they start as a new member.",
                async () => {
                    if (!(await attempt(c, () => deps.deleteEverything()))) return;
                    await after(c);
                    await c.notify(`Deleted everything for ${name}.`);
                },
            );
        },
    };
}
