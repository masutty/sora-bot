/**
 * `defineComponent` - persistent components: buttons/selects on a message that outlives any View
 * session (e.g. after a bot restart). A cog declares WHAT it owns (a customId prefix) and how to
 * handle a click; the router owns matching a click to its owner and running it in a trace - a
 * module never listens for `interactionCreate` itself for this.
 */
import { type MessageComponentInteraction, MessageFlags, type ModalSubmitInteraction } from "discord.js";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import { newTraceRef, runWithTrace } from "@/utils/trace";
import type { BotClient } from "../bot-client";
import { describeFailure } from "../command/failure";
import { type CooldownRule, cooldownText, slowDownText, takeClickSlot, takeCooldown } from "../limits/cooldown";
import { botBanReply } from "../moderation/bot-ban";
import { isModuleRunning } from "../modules/module-state";
import { deliverModal } from "../view/modal-waits";
import { answerOrphanClick, answerOrphanModal, hasLiveView } from "../view/orphan-click";

const logger = new Logger("core.component");

export const MODULE_OFF = "This module is off in this server.";

/**
 * A persistent component, declared with `defineComponent`. A cog lists these in `components: [...]`
 * (see `Cog.components`); the cog loader routes every button/select interaction to the one owning
 * its customId.
 */
export interface ComponentDefinition {
    /**
     * The customId prefix this component owns - must be `<cog>:<feature>` (checked when the cog
     * loads: `<cog>` must be this component's own cog's name - a typo'd prefix fails the load
     * instead of silently never routing). Routes any interaction whose customId starts with
     * `prefix + ":"`.
     */
    prefix: string;
    /**
     * Fixed legacy customIds this component still answers to, matched by EXACT equality (never as
     * a prefix) - e.g. a bare pre-`defineComponent` button id with no dynamic `:`-segments at all,
     * so a component already out on an old message doesn't dead-end forever. Routed to the same
     * `handle`, with an empty `parts` array; NOT checked against the cog name (may predate it).
     */
    legacyIds?: string[];
    /** Still answers in a server that switched its cog off - for finishing what already exists, e.g. closing an open ticket. */
    worksWhenOff?: boolean;
    /**
     * How often it can be clicked, all its buttons and selects together. Form submits never count. When the
     * handler itself refuses people, or opens a form first, call `useCooldown` there instead, so those cost nothing.
     */
    cooldown?: CooldownRule;
    /** `parts`: the customId's `:`-separated segments after the matched prefix. */
    handle: (interaction: MessageComponentInteraction, parts: string[], client: BotClient) => void | Promise<void>;
    /**
     * Submits of a modal whose customId starts with this prefix. Unlike `waitForModal`, it still gets a
     * form that was open during a restart. Leave it out when the component waits for its own submits. The id comes from the client: check again who may submit.
     */
    handleModal?: (interaction: ModalSubmitInteraction, parts: string[], client: BotClient) => void | Promise<void>;
}

/** Declares a component - see `ComponentDefinition`. */
export function defineComponent(def: ComponentDefinition): ComponentDefinition {
    return def;
}

/**
 * Throws if `def.prefix` doesn't start with `<cogName>:` - called when a cog loads.
 */
export function validateComponentPrefix(cogName: string, def: ComponentDefinition): void {
    const required = `${cogName}:`;
    if (!def.prefix.startsWith(required)) {
        throw new Error(`Component prefix "${def.prefix}" must start with "${required}" (its own cog's name)`);
    }
}

/**
 * The component (and its `parts`) that owns `customId` - `undefined` if none does. `prefix`
 * matches as `prefix + ":"` (an id that merely starts with a bare prefix, no `:` after it, does
 * NOT match); each `legacyIds` entry matches only by EXACT equality to the whole `customId`, never
 * as a prefix, and always yields an empty `parts` array.
 */
export function matchComponent(
    components: ComponentDefinition[],
    customId: string,
): { component: ComponentDefinition; parts: string[] } | undefined {
    for (const component of components) {
        const marker = `${component.prefix}:`;
        if (customId.startsWith(marker)) {
            return { component, parts: customId.slice(marker.length).split(":") };
        }
        if (component.legacyIds?.includes(customId)) {
            return { component, parts: [] };
        }
    }
    return undefined;
}

/**
 * Routes one button/select interaction: matches its customId against every loaded cog's
 * components and, on a hit, runs `handle` inside `runWithTrace({ ref: newTraceRef(), command:
 * "component:<prefix>", userId, userTag, guildId })`. A throw/rejection from `handle` is logged,
 * not re-thrown - routing keeps working for the next interaction. An id nothing owns is silently
 * ignored (no log, no throw). Returns whether something handled it (informational only).
 */
export async function dispatchComponent(client: BotClient, interaction: MessageComponentInteraction): Promise<boolean> {
    return dispatchTo(client, interaction, (component) => (parts) => component.handle(interaction, parts, client));
}

/** The same for a modal submit, for the components that declare `handleModal`. Others wait for theirs themselves. */
export async function dispatchModal(client: BotClient, interaction: ModalSubmitInteraction): Promise<boolean> {
    return dispatchTo(client, interaction, ({ handleModal }) => handleModal && ((parts) => handleModal(interaction, parts, client)));
}

async function tellPrivately(interaction: MessageComponentInteraction | ModalSubmitInteraction, text: string): Promise<void> {
    const payload = EmbedFormatter.error(text);
    await interaction.reply({ ...payload, flags: payload.flags | MessageFlags.Ephemeral }).catch(() => {});
}

async function dispatchTo(
    client: BotClient,
    interaction: MessageComponentInteraction | ModalSubmitInteraction,
    pick: (component: ComponentDefinition) => ((parts: string[]) => void | Promise<void>) | undefined,
): Promise<boolean> {
    for (const cog of client.cogs.values()) {
        const found = matchComponent(cog.components ?? [], interaction.customId);
        if (!found) continue;

        const { component, parts } = found;
        const run = pick(component);
        if (!run) continue;

        // A bot-wide ban (/bot ban) also covers buttons/selects - e.g. no Network or biome votes.
        const banned = await botBanReply(interaction.user.id);
        if (banned) {
            await interaction.reply({ ...banned, flags: banned.flags | MessageFlags.Ephemeral }).catch(() => {});
            return true;
        }

        if (!component.worksWhenOff && !isModuleRunning(interaction.guildId, cog.name)) {
            await tellPrivately(interaction, MODULE_OFF);
            return true;
        }

        if (component.cooldown && interaction.isMessageComponent()) {
            const rule = { ...component.cooldown, key: component.cooldown.key ?? `component:${component.prefix}` };
            const verdict = takeCooldown(rule, { userId: interaction.user.id, guildId: interaction.guildId });
            if (!verdict.ok) {
                await tellPrivately(interaction, cooldownText(rule, verdict.waitMs));
                return true;
            }
        }

        const ref = newTraceRef();
        await runWithTrace(
            {
                ref,
                command: `component:${component.prefix}`,
                userId: interaction.user.id,
                userTag: interaction.user.username,
                guildId: interaction.guildId ?? undefined,
            },
            async () => {
                try {
                    await run(parts);
                } catch (err) {
                    const failure = describeFailure(err, { ref, userId: interaction.user.id, cog: cog.name });
                    if (failure.kind !== "user")
                        logger.error(err instanceof Error ? err : new Error(String(err)), { component: component.prefix });
                    // Best-effort, and only if the user got no answer yet. After a defer, a follow-up fills the
                    // pending reply, or comes on its own when only the click was deferred.
                    if (interaction.replied) return;
                    const { text: content, components } = failure;
                    const answer = { content, components, flags: MessageFlags.Ephemeral as const, allowedMentions: NO_PINGS };
                    await (interaction.deferred ? interaction.followUp(answer) : interaction.reply(answer)).catch(() => {});
                }
            },
        );
        return true;
    }
    return false;
}

export interface RouteComponentDeps {
    hasLiveView: (messageId: string) => boolean;
    answerOrphanClick: (interaction: MessageComponentInteraction) => Promise<void>;
}

/**
 * Every button/select interaction goes through here: a persistent component's goes to its owner
 * (`dispatchComponent`), a live View's is left to the View's own collector, and anything else
 * (a View that died with a restart, a removed component) gets `answerOrphanClick` - never
 * Discord's "This interaction failed".
 */
export async function routeComponent(
    client: BotClient,
    interaction: MessageComponentInteraction,
    deps: RouteComponentDeps = { hasLiveView, answerOrphanClick },
): Promise<void> {
    const slot = takeClickSlot(interaction);
    if (!slot.ok) {
        // Told once per window; the clicks after that only stop the button from spinning.
        if (slot.first) await tellPrivately(interaction, slowDownText(slot.waitMs));
        else await interaction.deferUpdate().catch(() => {});
        return;
    }
    if (await dispatchComponent(client, interaction)) return;
    if (deps.hasLiveView(interaction.message.id)) return;
    await deps.answerOrphanClick(interaction);
}

/** How long a component that waits for its own form has to answer the submit, well inside Discord's 3 seconds. */
const OWN_SUBMIT_MS = 1_500;

export interface RouteModalDeps {
    answerOrphanModal: (interaction: ModalSubmitInteraction) => Promise<void>;
    wait: (ms: number) => Promise<void>;
}

/**
 * Every form submit goes through here: to whoever waits for it (`waitForModal`: Views, and components that
 * ask), else to the component with a `handleModal`. One nobody waits for anymore gets its text back.
 */
export async function routeModal(
    client: BotClient,
    interaction: ModalSubmitInteraction,
    deps: RouteModalDeps = { answerOrphanModal, wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
): Promise<void> {
    if (deliverModal(interaction)) return;
    if (await dispatchModal(client, interaction)) return;
    // A component can also listen with discord.js's own awaitModalSubmit, which can't be seen from here.
    const owned = [...client.cogs.values()].some((cog) => matchComponent(cog.components ?? [], interaction.customId));
    if (owned) {
        await deps.wait(OWN_SUBMIT_MS);
        if (interaction.replied || interaction.deferred) return;
    }
    await deps.answerOrphanModal(interaction);
}
