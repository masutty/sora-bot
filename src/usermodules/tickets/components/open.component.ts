import {
    ActionRowBuilder,
    ButtonBuilder,
    type ButtonInteraction,
    ButtonStyle,
    ComponentType,
    MessageFlags,
    type ModalSubmitInteraction,
    type StringSelectMenuInteraction,
    TextDisplayBuilder,
} from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { defineComponent, UserFacingError, useCooldown, waitForModal } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import { CONFIRM_PREFIX, confirmCustomId, OPEN_PREFIX, PICK_PREFIX } from "../constants/ids.constants";
import { currentPanelMessage, type PanelPayload } from "../services/panel.service";
import { defaultTicketDeps, type OpenInput, type OpenResult, openTicket } from "../services/ticket.service";
import { getType } from "../services/ticket-queries";
import { settings } from "../settings";
import type { Question, TicketAnswer, TypeRow } from "../types";
import { typeTitle } from "../views/settings.screens";
import { noticeEdit, privateNotice } from "./notice";

const logger = new Logger("tickets");

const UNAVAILABLE = "This ticket type is no longer available.";
const FAILED = "Something went wrong, the ticket was not opened.";
const CANCELLED = "No ticket was opened.";
const OPENING = "Opening your ticket...";
const ANSWER_MAX = 1000;

export interface OpenComponentDeps {
    getType(typeId: number): Promise<TypeRow | null>;
    /** The panel message as it is now, or null when the panel is gone. */
    panelMessage(panelId: number, guildId: string): Promise<PanelPayload | null>;
    open(client: BotClient, input: OpenInput): Promise<OpenResult>;
    waitForModal: typeof waitForModal;
}

const defaultDeps: OpenComponentDeps = {
    getType,
    panelMessage: currentPanelMessage,
    open: (client, input) => openTicket(defaultTicketDeps(client), input),
    waitForModal,
};

const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));
const resultText = (result: OpenResult) => (result.ok ? `Your ticket is open: <#${result.channelId}>` : result.reason);

/** Where the click came from: a panel, or the private question that `confirm_open` asks first. */
type Source = "button" | "select" | "confirm";
type Clicked = ButtonInteraction | StringSelectMenuInteraction;

/** Modal inputs for the questions of a type; input ids are `q<index>`. */
function modalFor(modalId: string, type: TypeRow) {
    return {
        custom_id: modalId,
        title: type.name.slice(0, settings.limits.modalTitle),
        components: type.questions.slice(0, settings.maxQuestions).map((q: Question, index: number) => ({
            type: ComponentType.Label as const,
            label: q.label.slice(0, settings.limits.inputLabel),
            component: {
                type: ComponentType.TextInput as const,
                custom_id: `q${index}`,
                style: q.long ? 2 : 1,
                required: q.required,
                max_length: ANSWER_MAX,
                ...(q.placeholder ? { placeholder: q.placeholder.slice(0, settings.limits.placeholder) } : {}),
            },
        })),
    };
}

function readAnswers(type: TypeRow, submit: ModalSubmitInteraction): TicketAnswer[] {
    const answers: TicketAnswer[] = [];
    type.questions.slice(0, settings.maxQuestions).forEach((q, index) => {
        const value = submit.fields.getTextInputValue(`q${index}`).trim();
        if (value) answers.push({ label: q.label, value });
    });
    return answers;
}

/** The question before a ticket opens. It works after a restart, so it has no time limit. */
const confirmQuestion = (type: TypeRow) => ({
    components: [
        new TextDisplayBuilder().setContent(`Do you really want to open this ticket?\n> ${typeTitle(type)}`),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(confirmCustomId(type.id, "yes")).setLabel("Open ticket").setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(confirmCustomId(type.id, "no")).setLabel("Cancel").setStyle(ButtonStyle.Secondary),
        ),
    ],
    flags: MessageFlags.IsComponentsV2 as number,
    allowedMentions: NO_PINGS,
});
type ConfirmQuestion = ReturnType<typeof confirmQuestion>;
const editOf = (body: string | ConfirmQuestion) => (typeof body === "string" ? noticeEdit(body) : body);

/**
 * Takes the click or the modal submit and returns the function that sends the final text privately.
 * A select puts the panel message back to its start (so picking the same type twice fires) and answers
 * with a follow-up; a button defers a private reply and edits it. The question is replaced, so its buttons can't be
 * pressed again.
 */
async function acknowledge(
    target: Clicked | ModalSubmitInteraction,
    source: Source,
    deps: OpenComponentDeps,
    panelId: number,
): Promise<(body: string | ConfirmQuestion) => Promise<unknown>> {
    if (source === "confirm") {
        await (target as Clicked).update(noticeEdit(OPENING));
        return (body) => target.editReply(editOf(body));
    }
    if (source === "select") {
        const updatable = target as Clicked;
        try {
            const payload = await deps.panelMessage(panelId, target.guildId as string);
            if (payload)
                await updatable.update({
                    components: payload.components,
                    flags: MessageFlags.IsComponentsV2,
                    allowedMentions: payload.allowedMentions,
                });
            else await updatable.deferUpdate();
        } catch (err) {
            // Discord can refuse a panel it once took (a deleted emoji, a dead image). The ticket still opens.
            logger.warn(`Could not reset the panel message: ${asError(err).message}`);
            await updatable.deferUpdate();
        }
        return (body) => target.followUp({ ...editOf(body), flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
    }
    await target.deferReply({ flags: MessageFlags.Ephemeral });
    return (body) => target.editReply(editOf(body));
}

/** Puts the panel message back to its start through the bot; a failure is ignored. */
async function resetPanel(interaction: StringSelectMenuInteraction, deps: OpenComponentDeps, panelId: number): Promise<void> {
    try {
        const payload = await deps.panelMessage(panelId, interaction.guildId as string);
        if (!payload) return;
        await interaction.message.edit({
            components: payload.components,
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: payload.allowedMentions,
        });
    } catch (err) {
        logger.warn(`Could not reset the panel message: ${asError(err).message}`);
    }
}

/** What a check refused with, or null: the select must go back to its start before anyone is told. */
function refusalOf(check: () => void): string | null {
    try {
        check();
        return null;
    } catch (err) {
        if (err instanceof UserFacingError) return err.message;
        throw err;
    }
}

async function handleOpen(
    interaction: Clicked,
    client: BotClient,
    deps: OpenComponentDeps,
    panelId: number,
    typeId: number,
    source: Source,
) {
    const type = Number.isInteger(typeId) ? await deps.getType(typeId) : null;
    if (!type || type.guild_id !== interaction.guildId || !type.enabled) {
        if (source === "confirm") await interaction.update(noticeEdit(UNAVAILABLE));
        else await interaction.reply(privateNotice(UNAVAILABLE));
        return;
    }

    const who = { userId: interaction.user.id, guildId: interaction.guildId };
    // Asked before the form, so nobody fills in one that will be refused, and counted only when the ticket is opened.
    const wait = refusalOf(() => useCooldown(settings.openCooldown, who, { charge: false }));
    if (wait) {
        await (await acknowledge(interaction, source, deps, panelId))(wait);
        return;
    }

    if (type.confirm_open && source !== "confirm") {
        await (await acknowledge(interaction, source, deps, panelId))(confirmQuestion(type));
        return;
    }

    let target: Clicked | ModalSubmitInteraction = interaction;
    let answers: TicketAnswer[] = [];
    if (type.questions.length > 0) {
        const modalId = `${OPEN_PREFIX}:modal:${type.id}:${interaction.id}`;
        await interaction.showModal(modalFor(modalId, type));
        const waiting = deps.waitForModal(modalId, interaction.user.id, settings.modalWaitMs);
        // A dismissed modal sends nothing back, so the select would keep the chosen option and picking it again would not fire.
        if (source === "select") await resetPanel(interaction as StringSelectMenuInteraction, deps, panelId);
        const submit = await waiting;
        if (!submit) return;
        target = submit;
        answers = readAnswers(type, submit);
    }

    const late = refusalOf(() => useCooldown(settings.openCooldown, who));
    const send = await acknowledge(target, source, deps, panelId);
    if (late) {
        await send(late);
        return;
    }
    try {
        const result = await deps.open(client, {
            guildId: type.guild_id,
            member: { id: interaction.user.id, username: interaction.user.username },
            typeId: type.id,
            answers,
        });
        await send(resultText(result));
    } catch (err) {
        logger.error(asError(err));
        await send(FAILED).catch(() => {});
        throw err;
    }
}

/** `tickets:open:<panelId>:<typeId>` - a panel button. With questions it asks them in a modal first. */
export function openComponent(deps: OpenComponentDeps = defaultDeps) {
    return defineComponent({
        prefix: OPEN_PREFIX,
        handle: async (interaction, parts, client) => {
            if (!interaction.isButton()) return;
            await handleOpen(interaction, client, deps, Number(parts[0]), Number(parts[1]), "button");
        },
    });
}

/** `tickets:pick:<panelId>` - the select of a panel (value = type id). */
export function pickComponent(deps: OpenComponentDeps = defaultDeps) {
    return defineComponent({
        prefix: PICK_PREFIX,
        handle: async (interaction, parts, client) => {
            if (!interaction.isStringSelectMenu()) return;
            await handleOpen(interaction, client, deps, Number(parts[0]), Number(interaction.values[0]), "select");
        },
    });
}

/** `tickets:confirm:<typeId>:<yes|no>` - the answer to the question before a ticket opens. The form, if any, comes after it. */
export function confirmComponent(deps: OpenComponentDeps = defaultDeps) {
    return defineComponent({
        prefix: CONFIRM_PREFIX,
        handle: async (interaction, parts, client) => {
            if (!interaction.isButton()) return;
            if (parts[1] === "yes") await handleOpen(interaction, client, deps, 0, Number(parts[0]), "confirm");
            else await interaction.update(noticeEdit(CANCELLED));
        },
    });
}
