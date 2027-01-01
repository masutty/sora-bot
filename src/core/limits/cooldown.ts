/** How often something can be used: the `cooldown` of commands and components, `useCooldown`, and the general limits. */
import { config } from "../../config";
import type { CommandDefinition } from "../../types";
import { UserFacingError } from "../command/user-facing-error";
import { clickVerdicts, cooldownStore, type WindowLimit, type WindowVerdict } from "./cooldown-store";

export interface CooldownRule {
    /** Uses allowed in the window. Default: `config.ui.cooldown.uses`. */
    uses?: number;
    windowMs: number;
    /** Who shares the uses: each user, or everyone in the server. Default: `config.ui.cooldown.scope`. */
    scope?: "user" | "server";
    /** Everything with the same key shares the uses. Commands and components have one of their own. */
    key?: string;
}

declare module "../../types" {
    interface CommandDefinitionBase {
        /** How often the command can be used, counted right before it runs: a use the guards refuse is free. Bot owners have no limit. Aliases share it. */
        cooldown?: CooldownRule;
        /** The same for one subcommand, instead of `cooldown`. Keyed `"sub"`, `"group"` (shared by every sub in it) or `"group:sub"` (most specific wins). */
        subcommandCooldowns?: Record<string, CooldownRule>;
    }
}

export interface CooldownActor {
    userId: string;
    guildId?: string | null;
}

const isExempt = (userId: string) => config.bot.ownerIds.includes(userId);

/** Outside a server there is no one to share with, so a server cooldown counts per user there. */
function toWindow(rule: CooldownRule & { key: string }, who: CooldownActor): WindowLimit {
    const scope = rule.scope ?? config.ui.cooldown.scope;
    const subject = scope === "server" && who.guildId ? `g:${who.guildId}` : `u:${who.userId}`;
    return { key: `${rule.key}|${subject}`, uses: rule.uses ?? config.ui.cooldown.uses, windowMs: rule.windowMs };
}

export function waitText(ms: number): string {
    const seconds = Math.max(1, Math.ceil(ms / 1000));
    const [n, unit] =
        seconds < 90 ? [seconds, "second"] : seconds < 5400 ? [Math.ceil(seconds / 60), "minute"] : [Math.ceil(seconds / 3600), "hour"];
    return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

export const slowDownText = (waitMs: number) => `Slow down. Try again in ${waitText(waitMs)}.`;

export const cooldownText = (rule: CooldownRule, waitMs: number) =>
    (rule.scope ?? config.ui.cooldown.scope) === "server"
        ? `This was just used in this server. Try again in ${waitText(waitMs)}.`
        : `You just used this. Try again in ${waitText(waitMs)}.`;

/** Counts one use. Bot owners are never refused. */
export function takeCooldown(rule: CooldownRule & { key: string }, who: CooldownActor, now = Date.now()): WindowVerdict {
    return isExempt(who.userId) ? { ok: true } : cooldownStore.take([toWindow(rule, who)], now);
}

/**
 * The same limit for work that no command or component starts directly (a button of a View, a form).
 * Counts one use, or throws a UserFacingError that says how long to wait. `{ charge: false }` only
 * asks, for refusing before someone fills in a form.
 */
export function useCooldown(rule: CooldownRule & { key: string }, who: CooldownActor, { charge = true } = {}): void {
    if (isExempt(who.userId)) return;
    const window = [toWindow(rule, who)];
    const verdict = charge ? cooldownStore.take(window, Date.now()) : cooldownStore.check(window, Date.now());
    if (!verdict.ok) throw new UserFacingError(cooldownText(rule, verdict.waitMs));
}

/** The cooldown of one call: the most specific of `"group:sub"`, `"group"` and the command's own. */
export function commandCooldown(def: CommandDefinition, subcommand: string | null): (CooldownRule & { key: string }) | null {
    const own = def.subcommandCooldowns ?? {};
    const group = subcommand?.includes(":") ? (subcommand.split(":")[0] as string) : null;
    const path = [subcommand, group].find((k) => k !== null && own[k]) ?? null;
    const rule = path === null ? def.cooldown : own[path];
    return rule ? { ...rule, key: rule.key ?? ["command", def.name, path].filter(Boolean).join(":") } : null;
}

const general = (kind: string, limits: readonly { uses: number; windowMs: number }[], userId: string, now: number): WindowVerdict => {
    if (isExempt(userId)) return { ok: true };
    return cooldownStore.take(
        limits.map((limit) => ({ ...limit, key: `${kind}:${limit.windowMs}|u:${userId}` })),
        now,
    );
};

/** The limit on everything one user runs, slash and prefix together. */
export const takeCommandSlot = (userId: string, now = Date.now()) => general("commands", config.ui.commandLimits, userId, now);

/**
 * The same for clicks, looser. The component router and a View's collector both get every click, so the
 * first to ask counts it and the other reads that answer: the router tells the user, the View ignores it.
 */
export function takeClickSlot(interaction: { user: { id: string } }, now = Date.now()): WindowVerdict {
    const known = clickVerdicts.get(interaction);
    if (known) return known;
    const verdict = general("clicks", config.ui.clickLimits, interaction.user.id, now);
    clickVerdicts.set(interaction, verdict);
    return verdict;
}
