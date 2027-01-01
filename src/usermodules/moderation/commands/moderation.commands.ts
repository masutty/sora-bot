import {
    ApplicationCommandOptionType,
    ButtonStyle,
    type GuildMember,
    PermissionFlagsBits,
    SlashCommandBuilder,
    type SlashCommandOptionsOnlyBuilder,
    type SlashCommandSubcommandBuilder,
} from "discord.js";
import { requireSnowflake } from "@/core/command/command-args";
import { type CommandDefinition, confirm, defineCommand, type GuildCommandContext, memberGuard, type ViewDefinition } from "@/define";
import { CommandCategory } from "@/types";
import { formatTime } from "@/utils/format";
import { permissionName } from "@/utils/permission-names";
import * as casesRepo from "../repository/cases.repository";
import * as settingsRepo from "../repository/settings.repository";
import * as templatesRepo from "../repository/templates.repository";
import type { CaseService } from "../services/case.service";
import { normalizeCaseId } from "../services/case-id";
import { assertBotCanClear, type ClearChannel, clearCommandMessages, clearRecentMessages } from "../services/clear";
import { splitDuration, splitWeight } from "../services/parse-args";
import { assertCanModerate, canManageSettings, canModerate, type ModAction, NATIVE_PERMISSION } from "../services/permission";
import { caseService } from "../services/runtime";
import { checkTemplate, findTemplate, templateLine } from "../services/templates";
import { settings } from "../settings";
import { type CaseRow, ModerationError } from "../types";
import { type Confirmation, caseRef, confirmation, plainReply } from "../views/case.render";
import { caseView } from "../views/case.view";
import { casesView } from "../views/cases.view";
import { modstatsText } from "../views/modstats.render";
import { settingsView } from "../views/settings.view";
import { warnsText } from "../views/warns.render";

type Builder = SlashCommandOptionsOnlyBuilder;

/** What the commands need beyond the service, injected so their tests never hit the database. */
export interface ModCommandDeps {
    service: CaseService;
    repo: Pick<
        typeof casesRepo,
        | "getCase"
        | "listEvents"
        | "listUserCases"
        | "countUserCases"
        | "listRecentCases"
        | "countRecentCases"
        | "activeWarns"
        | "staffStats"
    > &
        Pick<typeof settingsRepo, "getSettings" | "updateSettings" | "getThresholds" | "replaceThresholds"> &
        Pick<typeof templatesRepo, "listTemplates" | "saveTemplate" | "deleteTemplate">;
}

const defaultDeps = (ctx: GuildCommandContext): ModCommandDeps => ({
    service: caseService(ctx.client),
    repo: { ...casesRepo, ...settingsRepo, ...templatesRepo },
});

// ─── Argument helpers ─────────────────────────────────────────────────────────

const userId = async (ctx: GuildCommandContext): Promise<string> => {
    const user = await ctx.args.getUser("user");
    if (!user) throw new ModerationError("Missing required argument: `user`");
    return user.id;
};

const caseId = (ctx: GuildCommandContext, name = "case"): string => {
    const id = normalizeCaseId(ctx.args.getString(name, true));
    if (!id) throw new ModerationError("That is not a Case ID.");
    return id;
};

const reasonOf = (ctx: GuildCommandContext): string | undefined => ctx.args.getString("reason") || undefined;

/** A duration with a unit (`30m`, `1h30m`, `7d`); anything else is refused. */
function requireDuration(text: string): number {
    const split = splitDuration(text);
    if (split.seconds === null || split.reason !== "") throw new ModerationError("Duration needs a unit, like 30m, 1h30m or 7d.");
    return split.seconds;
}

/**
 * Slash has separate options; prefix has `weight:N` or a leading `Nx` in the reason text (unless `reason:` was named).
 * A reason that is only a template's name or number is that template's text, read like a typed one on either mode.
 */
async function weightAndReason(
    ctx: GuildCommandContext,
    repo: ModCommandDeps["repo"],
): Promise<{ weight: number; reason: string | undefined }> {
    const typed = (ctx.args.getString("reason") ?? "").trim();
    const template = typed && !/\s/.test(typed) ? findTemplate(await repo.listTemplates(ctx.guild.id), typed) : null;
    const text = template?.text ?? typed;
    const named = ctx.args.getInteger("weight");
    const parseText = named === null && (template !== null || (ctx.raw.kind === "prefix" && !ctx.args.isNamed("reason")));
    const split = parseText ? splitWeight(text) : { weight: named ?? 1, reason: text };
    if (split.weight < 1) throw new ModerationError("Weight must be 1 or more.");
    return { weight: split.weight, reason: split.reason || undefined };
}

/** Slash has separate options; prefix has `duration:X` or a leading duration in the reason text (unless `reason:` was named). */
function durationAndReason(ctx: GuildCommandContext): { durationS: number | null; reason: string | undefined } {
    const text = ctx.args.getString("reason") ?? "";
    const named = ctx.args.getString("duration");
    const parseText = ctx.raw.kind === "prefix" && named === null && !ctx.args.isNamed("reason");
    const split = parseText ? splitDuration(text) : { seconds: named === null ? null : requireDuration(named), reason: text };
    return { durationS: split.seconds, reason: split.reason || undefined };
}

/** The confirmation: ephemeral on slash (the answer is for the moderator; the Case Channel holds the record). */
async function say(ctx: GuildCommandContext, text: string): Promise<void> {
    await ctx.reply(plainReply(text), { ephemeral: ctx.mode === "slash" });
}

/** What an Auto-Punishment did, for the warn confirmation: "Auto-Punishment muted them too". */
const AUTO_DONE: Partial<Record<CaseRow["kind"], string>> = { mute: "muted", kick: "kicked", ban: "banned" };

/** The confirmation of an action. */
async function done(ctx: GuildCommandContext, c: Confirmation): Promise<void> {
    await ctx.reply(confirmation(c), { ephemeral: ctx.mode === "slash" });
}

/** The confirmation of a case just made: its own reason and DM state. */
const madeOf = (summary: string, row: CaseRow, notes?: string[]): Confirmation => ({
    summary,
    cases: [row],
    reason: row.reason,
    dmFailed: row.dm_delivered === false,
    notes,
});

/** The confirmation of an action on a member: asked first when the target is staff, or for a ban when the server asks. */
interface Guard {
    userId: string;
    /** The permission of the command, asked again on the answer. */
    needs: ModAction;
    /** The question's verb: "Ban" asks "Ban @user?". */
    verb: string;
    action?: "mute" | "kick" | "ban";
    roleId?: string;
    ban?: boolean;
}

/** `view` for who passes `enforce` with the same action, asked again on every use. */
function forModerators<S, R, I>(
    ctx: GuildCommandContext,
    repo: Pick<ModCommandDeps["repo"], "getSettings">,
    action: ModAction,
    view: ViewDefinition<S, R, I>,
): ViewDefinition<S, R, I> {
    const rule = async (member: GuildMember) => canModerate(member, action, await repo.getSettings(ctx.guild.id));
    return { ...view, allowed: memberGuard(ctx.guild, rule, "You don't have permission to do that.") };
}

/**
 * Runs an action on a member. A refusal comes first, so the question is only asked for an action
 * that would go through; then the moderator confirms when the target is staff or the server asks before bans.
 */
async function guarded(
    ctx: GuildCommandContext,
    { service, repo }: ModCommandDeps,
    { needs, ...guard }: Guard,
    run: () => Promise<Confirmation>,
): Promise<void> {
    const { confirm: ask, staff } = await service.preflight({ guildId: ctx.guild.id, moderatorId: ctx.user.id, ...guard });
    if (!ask) {
        await done(ctx, await run());
        return;
    }
    const question = confirm({
        name: "moderation.confirm",
        title: `${guard.verb} <@${guard.userId}>?`,
        body: staff ? "They are staff." : "",
        color: settings.punishColor,
        confirmLabel: guard.verb,
        confirmStyle: ButtonStyle.Danger,
        cancelStyle: ButtonStyle.Secondary,
        onConfirm: async () => confirmation(await run()),
    });
    await ctx.open(forModerators(ctx, repo, needs, question), undefined, { ephemeral: ctx.mode === "slash" });
}

/** The confirmation of revoked cases: the revoked ones are shown, with the reason of the revoking. */
const undoneOf = (summary: string, rows: CaseRow[], reason: string | undefined): Confirmation => ({
    summary,
    cases: rows,
    reason: reason ?? settings.defaultReason,
});
const undid = async (ctx: GuildCommandContext, summary: string, rows: CaseRow[], reason: string | undefined) =>
    done(ctx, undoneOf(summary, rows, reason));

async function start(ctx: GuildCommandContext): Promise<void> {
    await ctx.defer({ ephemeral: ctx.mode === "slash" });
}

// ─── Handlers ─────────────────────────────────────────────────────────────────

/** The server's recent Cases, or only its warns. */
const recentView = (guildId: string, repo: ModCommandDeps["repo"], kind: "warn" | null) =>
    casesView({
        userId: null,
        title: kind ? "Recent warns" : "Recent cases",
        count: () => repo.countRecentCases(guildId, kind),
        list: (limit, offset) => repo.listRecentCases(guildId, kind, { limit, offset }),
    });

const ids = (rows: CaseRow[]) => rows.map(caseRef).join(", ");

export const handlers = {
    async warn(ctx: GuildCommandContext, deps: ModCommandDeps) {
        const { service, repo } = deps;
        const user = await userId(ctx);
        await start(ctx);
        const { weight, reason } = await weightAndReason(ctx, repo);
        await guarded(ctx, deps, { userId: user, needs: "moderate", verb: "Warn" }, async () => {
            const out = await service.warn({ guildId: ctx.guild.id, userId: user, moderatorId: ctx.user.id, reason, weight });
            const notes = [
                ...(out.auto ? [`Auto-Punishment ${AUTO_DONE[out.auto.kind] ?? out.auto.kind} them too (${caseRef(out.auto)}).`] : []),
                ...(out.autoSkipped ? [out.autoSkipped] : []),
            ];
            return madeOf(`**Warned** <@${user}>`, out.case, notes);
        });
    },

    async unwarn(ctx: GuildCommandContext, deps: ModCommandDeps) {
        const { service, repo } = deps;
        const id = caseId(ctx);
        await start(ctx);
        const warn = await repo.getCase(ctx.guild.id, id);
        const run = async (): Promise<Confirmation> => {
            const out = await service.unwarn({ guildId: ctx.guild.id, caseId: id, by: ctx.user.id, reason: reasonOf(ctx) });
            return {
                summary: `**Unwarned** <@${out.case.user_id}>`,
                cases: [out.case],
                reason: out.case.end_note ?? settings.defaultReason,
                notes: out.undone.length > 0 ? [`Also revoked: ${ids(out.undone)}`] : [],
            };
        };
        // An unknown case is left to the service to refuse.
        if (!warn || warn.kind !== "warn") return done(ctx, await run());
        await guarded(ctx, deps, { userId: warn.user_id, needs: "moderate", verb: "Unwarn" }, run);
    },

    /** With a member, their active warns; without one, the server's recent warns. */
    async warns(ctx: GuildCommandContext, { repo }: ModCommandDeps) {
        const user = (await ctx.args.getUser("user"))?.id ?? null;
        if (!user) {
            await ctx.open(forModerators(ctx, repo, "moderate", recentView(ctx.guild.id, repo, "warn")), undefined, {
                ephemeral: ctx.mode === "slash",
            });
            return;
        }
        await start(ctx);
        const [warns, ladder] = await Promise.all([repo.activeWarns(ctx.guild.id, user, new Date()), repo.getThresholds(ctx.guild.id)]);
        await say(ctx, warnsText(user, warns, ladder));
    },

    async mute(ctx: GuildCommandContext, deps: ModCommandDeps) {
        const { service } = deps;
        const user = await userId(ctx);
        const durationS = requireDuration(ctx.args.getString("duration", true));
        await start(ctx);
        await guarded(ctx, deps, { userId: user, needs: "moderate", verb: "Mute", action: "mute" }, async () => {
            const row = await service.mute({
                guildId: ctx.guild.id,
                userId: user,
                moderatorId: ctx.user.id,
                reason: reasonOf(ctx),
                durationS,
            });
            return madeOf(`**Muted** <@${user}> for ${formatTime(durationS)}`, row);
        });
    },

    async unmute(ctx: GuildCommandContext, deps: ModCommandDeps) {
        const { service } = deps;
        const user = await userId(ctx);
        await start(ctx);
        await guarded(ctx, deps, { userId: user, needs: "moderate", verb: "Unmute", action: "mute" }, async () => {
            const rows = await service.unmute({ guildId: ctx.guild.id, userId: user, by: ctx.user.id, reason: reasonOf(ctx) });
            return undoneOf(`**Unmuted** <@${user}>`, rows, reasonOf(ctx));
        });
    },

    async temprole(ctx: GuildCommandContext, deps: ModCommandDeps) {
        const { service } = deps;
        const user = await userId(ctx);
        const role = await ctx.args.getRole("role");
        if (!role) throw new ModerationError("Missing required argument: `role`");
        if (ctx.args.getSubcommand() === "remove") {
            await start(ctx);
            await guarded(ctx, deps, { userId: user, needs: "roles", verb: "Remove the role from" }, async () => {
                const rows = await service.untemprole({
                    guildId: ctx.guild.id,
                    userId: user,
                    roleId: role.id,
                    by: ctx.user.id,
                    reason: reasonOf(ctx),
                });
                return undoneOf(`**Removed** <@&${role.id}> from <@${user}>`, rows, reasonOf(ctx));
            });
            return;
        }
        const durationS = requireDuration(ctx.args.getString("duration", true));
        await start(ctx);
        await guarded(ctx, deps, { userId: user, needs: "roles", verb: "Give the role to", roleId: role.id }, async () => {
            const row = await service.temprole({
                guildId: ctx.guild.id,
                userId: user,
                moderatorId: ctx.user.id,
                durationS,
                roleId: role.id,
            });
            return madeOf(`**Added** <@&${role.id}> to <@${user}> for ${formatTime(durationS)}`, row);
        });
    },

    async kick(ctx: GuildCommandContext, deps: ModCommandDeps) {
        const { service } = deps;
        const user = await userId(ctx);
        await start(ctx);
        await guarded(ctx, deps, { userId: user, needs: "kick", verb: "Kick", action: "kick" }, async () => {
            const row = await service.kick({ guildId: ctx.guild.id, userId: user, moderatorId: ctx.user.id, reason: reasonOf(ctx) });
            return madeOf(`**Kicked** <@${user}>`, row);
        });
    },

    async ban(ctx: GuildCommandContext, deps: ModCommandDeps) {
        const { service } = deps;
        const user = await userId(ctx);
        await start(ctx);
        const { durationS, reason } = durationAndReason(ctx);
        await guarded(ctx, deps, { userId: user, needs: "ban", verb: "Ban", action: "ban", ban: true }, async () => {
            const row = await service.ban({ guildId: ctx.guild.id, userId: user, moderatorId: ctx.user.id, reason, durationS });
            return madeOf(`**Banned** <@${user}> ${durationS === null ? "permanently" : `for ${formatTime(durationS)}`}`, row);
        });
    },

    async softban(ctx: GuildCommandContext, deps: ModCommandDeps) {
        const { service } = deps;
        const user = await userId(ctx);
        await start(ctx);
        await guarded(ctx, deps, { userId: user, needs: "ban", verb: "Softban", action: "ban", ban: true }, async () => {
            const row = await service.softban({ guildId: ctx.guild.id, userId: user, moderatorId: ctx.user.id, reason: reasonOf(ctx) });
            return madeOf(`**Softbanned** <@${user}>`, row);
        });
    },

    async unban(ctx: GuildCommandContext, { service }: ModCommandDeps) {
        const user = requireSnowflake(ctx.args.getString("id", true));
        await start(ctx);
        const rows = await service.unban({ guildId: ctx.guild.id, userId: user, by: ctx.user.id, reason: reasonOf(ctx) });
        await undid(ctx, `**Unbanned** <@${user}>`, rows, reasonOf(ctx));
    },

    /** With a member, their Cases; without one, the server's recent Cases. */
    async cases(ctx: GuildCommandContext, { repo }: ModCommandDeps) {
        const user = (await ctx.args.getUser("user"))?.id ?? null;
        const guildId = ctx.guild.id;
        const view = user
            ? casesView({
                  userId: user,
                  count: () => repo.countUserCases(guildId, user),
                  list: (limit, offset) => repo.listUserCases(guildId, user, { limit, offset }),
              })
            : recentView(guildId, repo, null);
        await ctx.open(forModerators(ctx, repo, "moderate", view), undefined, { ephemeral: ctx.mode === "slash" });
    },

    async case(ctx: GuildCommandContext, { repo, service }: ModCommandDeps) {
        const id = caseId(ctx, "id");
        await start(ctx);
        const row = await repo.getCase(ctx.guild.id, id);
        if (!row) throw new ModerationError("No Case with that ID.");
        const guildId = ctx.guild.id;
        const view = caseView({
            guildId,
            row,
            service,
            reload: async () => {
                const now = (await repo.getCase(guildId, id)) ?? row;
                const trigger = now.triggered_by ? await repo.getCase(guildId, now.triggered_by) : null;
                return { row: now, events: await repo.listEvents(id), trigger };
            },
        });
        await ctx.open(forModerators(ctx, repo, "moderate", view), undefined, { ephemeral: ctx.mode === "slash" });
    },

    async reason(ctx: GuildCommandContext, { service }: ModCommandDeps) {
        const id = caseId(ctx, "id");
        await start(ctx);
        const row = await service.editReason({
            guildId: ctx.guild.id,
            caseId: id,
            reason: ctx.args.getString("text", true),
            by: ctx.user.id,
            admin: canManageSettings(ctx.member),
        });
        await say(ctx, `Updated the reason of ${caseRef(row)}.`);
    },

    async stats(ctx: GuildCommandContext, { repo }: ModCommandDeps) {
        const staff = (await ctx.args.getUser("staff"))?.id ?? null;
        await start(ctx);
        const day = 86_400_000;
        const windows = [
            { label: "7 days", since: new Date(Date.now() - 7 * day) },
            { label: "30 days", since: new Date(Date.now() - 30 * day) },
            { label: "All time", since: null },
        ];
        const stats = await Promise.all(
            windows.map(async ({ label, since }) => ({ label, rows: await repo.staffStats(ctx.guild.id, staff, since) })),
        );
        await say(ctx, modstatsText(staff, stats));
    },

    /** `moderator template add|edit|remove|list`: managing needs the settings permission, listing only moderation. */
    async template(ctx: GuildCommandContext, { repo }: ModCommandDeps) {
        const guildId = ctx.guild.id;
        const templates = await repo.listTemplates(guildId);
        const sub = ctx.args.getSubcommand();
        if (sub === "list") {
            await say(
                ctx,
                `**Warn templates**\n${templates.length === 0 ? "There are no templates." : templates.map(templateLine).join("\n")}`,
            );
            return;
        }
        if (sub === "add") {
            const saved = checkTemplate(templates, {
                number: null,
                name: ctx.args.getString("name", true),
                text: ctx.args.getString("text", true),
            });
            await repo.saveTemplate(guildId, saved);
            await say(ctx, `Saved the template \`${saved.name}\`.`);
            return;
        }
        const found = findTemplate(templates, ctx.args.getString("template", true));
        if (!found) throw new ModerationError("No template with that name or number.");
        if (sub === "remove") {
            await repo.deleteTemplate(guildId, found.number);
            await say(ctx, `Deleted the template \`${found.name}\`.`);
            return;
        }
        await repo.saveTemplate(guildId, checkTemplate(templates, { ...found, text: ctx.args.getString("text", true) }));
        await say(ctx, `Updated the template \`${found.name}\`.`);
    },

    async settings(ctx: GuildCommandContext, { repo }: ModCommandDeps) {
        const isAdministrator = async (userId: string) => {
            const member = await ctx.guild.members.fetch({ user: userId, force: true }).catch(() => null);
            return member?.permissions.has(PermissionFlagsBits.Administrator) ?? false;
        };
        const view = settingsView({ guildId: ctx.guild.id, isAdministrator, ...repo });
        await ctx.open({ ...view, allowed: memberGuard(ctx.guild, canManageSettings, SETTINGS_REFUSED) }, undefined);
    },

    /** Deletes `amount` messages before the invocation; on prefix the invocation goes too and the note removes itself. */
    async clear(ctx: GuildCommandContext) {
        const amount = ctx.args.getInteger("amount", true);
        const channel = clearableChannel(ctx);
        if (ctx.mode === "slash") await ctx.defer({ ephemeral: true });
        const invocation = ctx.raw.kind === "prefix" ? ctx.raw.message : null;
        const count = await clearRecentMessages(channel as unknown as ClearChannel, {
            count: amount,
            beforeId: invocation?.id,
            now: Date.now(),
        });
        await invocation?.delete().catch(() => {});
        await notice(ctx, channel, count);
    },

    /** Prefix only: the reply is public and removed after a few seconds, and the invocation itself goes with the rest. */
    async mclear(ctx: GuildCommandContext) {
        if (ctx.raw.kind !== "prefix") throw new ModerationError("`mclear` only works as a prefix command.");
        const channel = clearableChannel(ctx);
        const count = await clearCommandMessages(channel as unknown as ClearChannel, {
            prefix: ctx.invokePrefix,
            commandNames: COMMAND_NAMES,
            botId: botIdOf(ctx),
            now: Date.now(),
            invocationId: ctx.raw.message.id,
        });
        await ctx.raw.message.delete().catch(() => {});
        await notice(ctx, channel, count);
    },
};

const botIdOf = (ctx: GuildCommandContext): string => (ctx.client.user as { id: string }).id;

/** The command's channel, once the bot is known to be able to bulk delete in it. */
function clearableChannel(ctx: GuildCommandContext) {
    const { channel } = ctx.raw.kind === "prefix" ? ctx.raw.message : ctx.raw.interaction;
    if (!channel || !("bulkDelete" in channel)) throw new ModerationError("I can't clear messages here.");
    assertBotCanClear(channel.permissionsFor(ctx.guild.members.me ?? botIdOf(ctx)));
    return channel;
}

/** "Cleared N messages.": ephemeral on slash, a public note that removes itself on prefix. */
async function notice(ctx: GuildCommandContext, channel: ReturnType<typeof clearableChannel>, count: number): Promise<void> {
    const text = `Cleared ${count} ${count === 1 ? "message" : "messages"}.`;
    if (ctx.mode === "slash") return say(ctx, text);
    const note = await channel.send(text);
    setTimeout(() => void note.delete().catch(() => {}), CLEAR_NOTE_MS).unref?.();
}

// ─── Definitions ──────────────────────────────────────────────────────────────

const CLEAR_NOTE_MS = 5000;

const user = (b: Builder, name = "user", description = "Member", required = true) =>
    b.addUserOption((o) => o.setName(name).setDescription(description).setRequired(required));
const text = (b: Builder, name: string, description: string, required = false) =>
    b.addStringOption((o) => o.setName(name).setDescription(description).setRequired(required));

const reason = (b: Builder) => b.addStringOption((o) => o.setName("reason").setDescription("Why").setMaxLength(settings.maxReason));
const caseOption = (b: Builder, name = "case") => text(b, name, "Case ID", true);

interface Spec {
    name: string;
    description: string;
    action: ModAction;
    /** The handler to run when it is not the one named like the command. */
    handler?: keyof typeof handlers;
    modes?: "prefix";
    build: (b: SlashCommandBuilder) => unknown;
    /** Prefix-only: options that are never filled by position. */
    namedOnly?: string[];
}

const casesSpec: Spec = {
    name: "cases",
    description: "List the cases of a member, or the recent ones.",
    action: "moderate",
    build: (b) => user(b, "user", "Member, empty for recent cases", false),
};

const SPECS: Spec[] = [
    {
        name: "warn",
        description: "Warn a member.",
        action: "moderate",
        namedOnly: ["weight"],
        build: (b) => {
            user(b);
            b.addIntegerOption((o) =>
                o.setName("weight").setDescription("How many warns this counts as").setMinValue(1).setMaxValue(settings.maxWeight),
            );
            reason(b);
        },
    },
    { name: "unwarn", description: "Revoke a warn.", action: "moderate", build: (b) => reason(caseOption(b)) },
    {
        name: "warns",
        description: "Show the active warns of a member, or the recent ones.",
        action: "moderate",
        build: (b) => user(b, "user", "Member, empty for recent warns", false),
    },
    {
        name: "mute",
        description: "Time a member out.",
        action: "moderate",
        build: (b) => reason(text(user(b), "duration", "30m, 1h30m, 7d (28d at most)", true)),
    },
    { name: "unmute", description: "Lift a member's timeout.", action: "moderate", build: (b) => reason(user(b)) },
    {
        name: "temprole",
        description: "Give a role for a while.",
        action: "roles",
        build: (b) => {
            b.addSubcommand((sub) =>
                sub
                    .setName("add")
                    .setDescription("Give a role for a while.")
                    .addUserOption((o) => o.setName("user").setDescription("Member").setRequired(true))
                    .addStringOption((o) => o.setName("duration").setDescription("30m, 1h30m, 7d").setRequired(true))
                    .addRoleOption((o) => o.setName("role").setDescription("Role to give").setRequired(true)),
            ).addSubcommand((sub) =>
                sub
                    .setName("remove")
                    .setDescription("Take a temporary role away early.")
                    .addUserOption((o) => o.setName("user").setDescription("Member").setRequired(true))
                    .addRoleOption((o) => o.setName("role").setDescription("Role to remove").setRequired(true))
                    .addStringOption((o) => o.setName("reason").setDescription("Why").setMaxLength(settings.maxReason)),
            );
        },
    },
    { name: "kick", description: "Kick a member.", action: "kick", build: (b) => reason(user(b)) },
    {
        name: "ban",
        description: "Ban a member or a user ID.",
        action: "ban",
        namedOnly: ["duration"],
        build: (b) => reason(text(user(b), "duration", "Like 30m, 1h30m or 7d, empty for permanent")),
    },
    { name: "softban", description: "Ban and unban to delete a day of messages.", action: "ban", build: (b) => reason(user(b)) },
    { name: "unban", description: "Unban a user.", action: "ban", build: (b) => reason(text(b, "id", "User ID", true)) },
    casesSpec,
    { ...casesSpec, name: "modlogs", handler: "cases" },
    { name: "case", description: "Show a case and its history.", action: "moderate", build: (b) => caseOption(b, "id") },
    {
        name: "reason",
        description: "Change the reason of a case.",
        action: "moderate",
        build: (b) =>
            caseOption(b, "id").addStringOption((o) =>
                o.setName("text").setDescription("New reason").setRequired(true).setMaxLength(settings.maxReason),
            ),
    },
    {
        name: "clear",
        description: "Delete recent messages in this channel.",
        action: "messages",
        build: (b) =>
            b.addIntegerOption((o) =>
                o.setName("amount").setDescription("How many messages").setRequired(true).setMinValue(1).setMaxValue(settings.maxClear),
            ),
    },
    {
        name: "mclear",
        description: "Delete recent moderation commands and my replies.",
        action: "messages",
        modes: "prefix",
        build: () => {},
    },
];

const COMMAND_NAMES: ReadonlySet<string> = new Set([...SPECS.map((s) => s.name), "moderator"]);

/** The moderation permission of the member, read when the command runs (Discord's own command permissions are not used). */
async function enforce(ctx: GuildCommandContext, deps: ModCommandDeps, action: ModAction): Promise<void> {
    // Deleting messages is judged in the channel itself, like Discord does.
    const channelId = ctx.raw.kind === "prefix" ? ctx.raw.message.channelId : ctx.raw.interaction.channelId;
    const member =
        action === "messages" && channelId ? { permissions: ctx.member.permissionsIn(channelId), roles: ctx.member.roles } : ctx.member;
    assertCanModerate(member, action, await deps.repo.getSettings(ctx.guild.id));
}

/** Help and search only list a moderation command to members who pass `enforce`, and say who that is. */
function moderationAccess(action: ModAction): Pick<CommandDefinition, "visibleTo" | "access"> {
    return {
        visibleTo: async (member) => canModerate(member, action, await settingsRepo.getSettings(member.guild.id)),
        access: `Needs a moderator role, or ${permissionName(NATIVE_PERMISSION[action])} when the server has none.`,
    };
}

/** Commands whose first option is the target member also take it from the message they reply to. */
function startsWithUser(options: SlashCommandBuilder): boolean {
    const first = options.options[0]?.toJSON();
    return first?.type === ApplicationCommandOptionType.User && first.name === "user";
}

function command(spec: Spec): CommandDefinition {
    const options = new SlashCommandBuilder();
    spec.build(options);
    const handler = handlers[spec.handler ?? (spec.name as keyof typeof handlers)];
    return defineCommand({
        name: spec.name,
        description: spec.description,
        category: CommandCategory.MODERATION,
        showOnHelp: true,
        aliasOf: spec.handler,
        guildOnly: true,
        ...moderationAccess(spec.action),
        modes: spec.modes,
        prefixNamedOnly: spec.namedOnly,
        prefixReplyUser: startsWithUser(options) ? "user" : undefined,
        options,
        run: async (ctx) => {
            const deps = defaultDeps(ctx);
            await enforce(ctx, deps, spec.action);
            await handler(ctx, deps);
        },
    });
}

const templateRef = (b: SlashCommandSubcommandBuilder) =>
    b.addStringOption((o) => o.setName("template").setDescription("Name or number").setRequired(true));

/** `/moderator settings`, `/moderator stats` and `/moderator template` - a command of its own so the name stays free of a verb. */
const moderator = defineCommand({
    name: "moderator",
    description: "Moderation settings.",
    category: CommandCategory.MODERATION,
    showOnHelp: true,
    guildOnly: true,
    ...moderationAccess("moderate"),
    onMissingSubcommand: "run",
    options: new SlashCommandBuilder()
        .addSubcommand((s) => s.setName("settings").setDescription("Open the moderation settings."))
        .addSubcommand((s) =>
            s
                .setName("stats")
                .setDescription("Show moderation activity.")
                .addUserOption((o) => o.setName("staff").setDescription("Staff member")),
        )
        .addSubcommandGroup((g) =>
            g
                .setName("template")
                .setDescription("Warn templates.")
                .addSubcommand((s) =>
                    s
                        .setName("add")
                        .setDescription("Save a warn template.")
                        .addStringOption((o) =>
                            o.setName("name").setDescription("One word").setRequired(true).setMaxLength(settings.maxTemplateName),
                        )
                        .addStringOption((o) =>
                            o.setName("text").setDescription("Like 1x Spamming").setRequired(true).setMaxLength(settings.maxReason),
                        ),
                )
                .addSubcommand((s) =>
                    templateRef(s.setName("edit").setDescription("Change the text of a warn template.")).addStringOption((o) =>
                        o.setName("text").setDescription("Like 1x Spamming").setRequired(true).setMaxLength(settings.maxReason),
                    ),
                )
                .addSubcommand((s) => templateRef(s.setName("remove").setDescription("Delete a warn template.")))
                .addSubcommand((s) => s.setName("list").setDescription("List the warn templates.")),
        ),
    run: async (ctx) => {
        const deps = defaultDeps(ctx);
        const sub = ctx.args.getSubcommand();
        if (ctx.args.getSubcommandGroup() === "template") {
            await enforce(ctx, deps, "moderate");
            if (sub !== "list" && !canManageSettings(ctx.member)) throw new ModerationError(SETTINGS_REFUSED);
            return handlers.template(ctx, deps);
        }
        if (sub === "stats") {
            await enforce(ctx, deps, "moderate");
            return handlers.stats(ctx, deps);
        }
        if (!canManageSettings(ctx.member)) throw new ModerationError(SETTINGS_REFUSED);
        return handlers.settings(ctx, deps);
    },
});

const SETTINGS_REFUSED = "You need Administrator or Manage Server to do that.";

/** Bot owner only: like `mclear`, for every bot command, and the bot's slash replies too. */
const bclear = defineCommand({
    name: "bclear",
    description: "Delete recent bot commands and my replies.",
    category: CommandCategory.MODERATION,
    showOnHelp: false,
    guildOnly: true,
    botOwnerOnly: true,
    modes: "prefix",
    run: async (ctx) => {
        const channel = clearableChannel(ctx);
        const count = await clearCommandMessages(channel as unknown as ClearChannel, {
            prefix: ctx.invokePrefix,
            commandNames: new Set(ctx.client.commands.getAll().map((c) => c.name.toLowerCase())),
            botId: botIdOf(ctx),
            now: Date.now(),
            slashReplies: true,
            invocationId: ctx.raw.kind === "prefix" ? ctx.raw.message.id : undefined,
        });
        if (ctx.raw.kind === "prefix") await ctx.raw.message.delete().catch(() => {});
        await notice(ctx, channel, count);
    },
});

export const moderationCommands: CommandDefinition[] = [...SPECS.map(command), moderator, bclear];
