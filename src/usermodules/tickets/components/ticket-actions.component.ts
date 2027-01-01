import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType,
    ContainerBuilder,
    type MessageActionRowComponentBuilder,
    type MessageComponentInteraction,
    MessageFlags,
    type ModalSubmitInteraction,
    PermissionFlagsBits,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    UserSelectMenuBuilder,
} from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { defineComponent, waitForModal } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import { ACT_PREFIX } from "../constants/ids.constants";
import { type AccessMember, canClose, canManage, canTakeover } from "../services/access";
import type { ActionInput } from "../services/ticket.service";
import { type ActionService, defaultService } from "../services/ticket-actions.service";
import { getGuild, getTicket, getType, listTypes } from "../services/ticket-queries";
import { settings } from "../settings";
import type { GuildRow, Priority, TicketRow, TypeRow } from "../types";
import { closedText, closeWarning } from "../views/close.render";
import { noticeEdit, privateNotice } from "./notice";

const logger = new Logger("tickets");

const GONE = "This ticket no longer exists.";
const EXPIRED = "This confirmation expired. Press the button on the ticket again.";
const PRIORITIES: Priority[] = ["low", "normal", "high", "urgent"];
const REASON_MAX = 1000;
const EPHEMERAL_V2 = MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral;

export interface TicketContext {
    ticket: TicketRow;
    guild: GuildRow;
    type: TypeRow | null;
}

export interface TicketActionsDeps {
    now(): number;
    load(ticketId: number): Promise<TicketContext | null>;
    listTypes(guildId: string): Promise<TypeRow[]>;
    service(client: BotClient): ActionService;
    waitForModal: typeof waitForModal;
}

async function loadContext(ticketId: number): Promise<TicketContext | null> {
    const ticket = await getTicket(ticketId);
    if (!ticket) return null;
    const [guild, type] = await Promise.all([getGuild(ticket.guild_id), ticket.type_id ? getType(ticket.type_id) : Promise.resolve(null)]);
    return { ticket, guild, type };
}

const defaultDeps: TicketActionsDeps = { now: Date.now, load: loadContext, listTypes, service: defaultService, waitForModal };

/** The clicker as the access rules see them. */
export function accessMember(interaction: MessageComponentInteraction | ModalSubmitInteraction): AccessMember {
    const roles = interaction.member?.roles;
    return {
        id: interaction.user.id,
        roleIds: Array.isArray(roles) ? roles : roles ? [...roles.cache.keys()] : [],
        hasAdministrator: interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false,
    };
}

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;

const idOf = (ticketId: number, ...rest: (string | number)[]) => [ACT_PREFIX, ticketId, ...rest].join(":");

const button = (customId: string, label: string, style: ButtonStyle) =>
    new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);

function confirmCard(text: string, confirm: ButtonBuilder, cancelId: string) {
    const row: Row = new ActionRowBuilder();
    row.addComponents(confirm, button(cancelId, "Cancel", ButtonStyle.Secondary));
    return {
        components: [new ContainerBuilder().addTextDisplayComponents((td) => td.setContent(text)).addActionRowComponents(row)],
        flags: EPHEMERAL_V2,
        allowedMentions: NO_PINGS,
    };
}

const typeAccess = (ctx: TicketContext) => ctx.type;

/** The manage menu: member selects, a transfer select (other enabled types) and a priority select. */
async function manageMenu(deps: TicketActionsDeps, ctx: TicketContext, note?: string) {
    const { ticket } = ctx;
    const container = new ContainerBuilder().addTextDisplayComponents((td) =>
        td.setContent([`**Manage ticket #${ticket.number}**`, note].filter(Boolean).join("\n")),
    );
    const userSelect = (action: string, placeholder: string) => {
        const row: Row = new ActionRowBuilder();
        row.addComponents(new UserSelectMenuBuilder().setCustomId(idOf(ticket.id, action)).setPlaceholder(placeholder));
        return row;
    };
    container.addActionRowComponents(userSelect("add", "Add member"), userSelect("remove", "Remove member"));

    const others = (await deps.listTypes(ticket.guild_id)).filter((t) => t.enabled && t.id !== ticket.type_id).slice(0, 25);
    if (others.length > 0) {
        const row: Row = new ActionRowBuilder();
        row.addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(idOf(ticket.id, "transfer"))
                .setPlaceholder("Transfer to another type")
                .addOptions(others.map((t) => new StringSelectMenuOptionBuilder().setLabel(t.name.slice(0, 100)).setValue(String(t.id)))),
        );
        container.addActionRowComponents(row);
    }
    const priority: Row = new ActionRowBuilder();
    priority.addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(idOf(ticket.id, "priority"))
            .setPlaceholder("Priority")
            .addOptions(
                PRIORITIES.map((p) =>
                    new StringSelectMenuOptionBuilder()
                        .setLabel(p.charAt(0).toUpperCase() + p.slice(1))
                        .setValue(p)
                        .setDefault(p === ticket.priority),
                ),
            ),
    );
    container.addActionRowComponents(priority);
    return { components: [container], flags: EPHEMERAL_V2, allowedMentions: NO_PINGS };
}

async function runModal(
    deps: TicketActionsDeps,
    interaction: MessageComponentInteraction,
    title: string,
    text: string,
    modalId: string,
    label: string,
): Promise<{ reason: string; submit: ModalSubmitInteraction } | null> {
    if (!interaction.isButton()) return null;
    await interaction.showModal({
        custom_id: modalId,
        title: title.slice(0, settings.limits.modalTitle),
        components: [
            { type: ComponentType.TextDisplay, content: text },
            {
                type: ComponentType.Label,
                label,
                component: { type: ComponentType.TextInput, custom_id: "reason", style: 2, required: true, max_length: REASON_MAX },
            },
        ],
    });
    const submit = await deps.waitForModal(modalId, interaction.user.id, settings.modalWaitMs);
    if (!submit) return null;
    await submit.deferReply({ flags: MessageFlags.Ephemeral });
    return { reason: submit.fields.getTextInputValue("reason").trim(), submit };
}

/** `tickets:act:<ticketId>:<action>[:<arg>]` - the buttons of a ticket message, plus their confirms and the manage menu. */
export function ticketActionsComponent(deps: TicketActionsDeps = defaultDeps) {
    return defineComponent({
        prefix: ACT_PREFIX,
        worksWhenOff: true,
        handle: async (interaction, parts, client) => {
            const ticketId = Number(parts[0]);
            const action = parts[1] ?? "";
            const arg = parts[2];
            const refuse = (text: string) => interaction.reply(privateNotice(text));

            const ctx = Number.isInteger(ticketId) ? await deps.load(ticketId) : null;
            if (!ctx || ctx.ticket.guild_id !== interaction.guildId) return void (await refuse(GONE));
            const actor = accessMember(interaction);
            const service = deps.service(client);
            const input: ActionInput = { ticketId, actor };

            // Buttons that finish with the control message re-rendered (done by the service) need only an ack.
            const quiet = async (run: () => Promise<{ ok: boolean; reason?: string }>) => {
                await interaction.deferUpdate();
                const result = await run();
                if (!result.ok) await interaction.followUp(privateNotice(result.reason as string));
            };
            const expired = () => deps.now() - (interaction.message?.createdTimestamp ?? 0) > settings.closeConfirmMs;

            switch (action) {
                case "claim":
                    return quiet(() => service.claim(input));
                case "unclaim":
                    return quiet(() => service.unclaim(input));

                case "takeover": {
                    const access = canTakeover(actor, ctx.guild, typeAccess(ctx), ctx.ticket);
                    if (!access.ok) return void (await refuse(access.reason));
                    const claimer = ctx.ticket.claimed_by as string;
                    const yes = button(idOf(ticketId, "takeover-yes", claimer), "Take over", ButtonStyle.Primary);
                    return void (await interaction.reply(
                        confirmCard(`**Take over this ticket?**\nCurrently handled by <@${claimer}>.`, yes, idOf(ticketId, "cancel")),
                    ));
                }
                case "takeover-yes": {
                    if (!interaction.isButton() || !arg) return;
                    if (deps.now() - (interaction.message.createdTimestamp ?? 0) > settings.takeoverConfirmMs) {
                        return void (await interaction.update(noticeEdit(EXPIRED)));
                    }
                    await interaction.deferUpdate();
                    const result = await service.takeover({ ...input, expectedClaimer: arg });
                    return void (await interaction.editReply(noticeEdit(result.ok ? "You took over this ticket." : result.reason)));
                }

                case "close": {
                    const access = canClose(actor, ctx.guild, typeAccess(ctx), ctx.ticket);
                    if (!access.ok) return void (await refuse(access.reason));
                    const yes = button(idOf(ticketId, "close-yes"), "Close", ButtonStyle.Danger);
                    return void (await interaction.reply(
                        confirmCard(`**Close ticket #${ctx.ticket.number}?**\n${closeWarning(ctx.guild)}`, yes, idOf(ticketId, "cancel")),
                    ));
                }
                case "close-yes": {
                    if (expired()) return void (await interaction.update(noticeEdit(EXPIRED)));
                    await interaction.deferUpdate();
                    const result = await service.close(input);
                    // The channel is deleted on success, so the edit may fail.
                    return void (await interaction
                        .editReply(noticeEdit(result.ok ? closedText(ctx.ticket.number, result.dmFailed) : result.reason))
                        .catch(() => {}));
                }

                case "reason": {
                    const access = canClose(actor, ctx.guild, typeAccess(ctx), ctx.ticket);
                    if (!access.ok) return void (await refuse(access.reason));
                    const modalId = idOf(ticketId, "reason-modal", interaction.id);
                    const asked = await runModal(
                        deps,
                        interaction,
                        `Close ticket #${ctx.ticket.number}`,
                        closeWarning(ctx.guild),
                        modalId,
                        "Reason",
                    );
                    if (!asked) return;
                    // Roles can change while someone types: the service checks the ones they have now.
                    const result = await service.close({ ticketId, actor: accessMember(asked.submit), reason: asked.reason });
                    return void (await asked.submit
                        .editReply(noticeEdit(result.ok ? closedText(ctx.ticket.number, result.dmFailed) : result.reason))
                        .catch(() => {}));
                }

                case "manage": {
                    const access = canManage(actor, ctx.guild, typeAccess(ctx), ctx.ticket);
                    if (!access.ok) return void (await refuse(access.reason));
                    return void (await interaction.reply(await manageMenu(deps, ctx)));
                }
                case "add":
                case "remove":
                case "transfer":
                case "priority": {
                    const value = interaction.isUserSelectMenu() || interaction.isStringSelectMenu() ? interaction.values[0] : undefined;
                    if (!value) return;
                    await interaction.deferUpdate();
                    const done = await runManage(service, input, action, value);
                    const fresh = (await deps.load(ticketId)) ?? ctx;
                    const { components } = await manageMenu(deps, fresh, done);
                    return void (await interaction.editReply({
                        components,
                        flags: MessageFlags.IsComponentsV2,
                        allowedMentions: NO_PINGS,
                    }));
                }

                case "cancel":
                    return void (await interaction.update(noticeEdit("Cancelled.")));
                default:
                    logger.warn(`Unknown ticket action "${action}"`);
                    return void (await refuse("This button is not valid."));
            }
        },
    });
}

/** Runs one manage select and returns the line the menu shows: the result or the service's reason. */
async function runManage(service: ActionService, input: ActionInput, action: string, value: string): Promise<string> {
    switch (action) {
        case "add": {
            const r = await service.addMember({ ...input, userId: value });
            return r.ok ? `Added <@${value}>.` : r.reason;
        }
        case "remove": {
            const r = await service.removeMember({ ...input, userId: value });
            return r.ok ? `Removed <@${value}>.` : r.reason;
        }
        case "transfer": {
            const r = await service.transfer({ ...input, newTypeId: Number(value) });
            if (!r.ok) return r.reason;
            return `Transferred to **${r.ticket.type_name}**.${r.unclaimedId ? ` <@${r.unclaimedId}> no longer holds it.` : ""}`;
        }
        default: {
            const r = await service.setPriority({ ...input, priority: value as Priority });
            return r.ok ? `Priority set to ${value}.` : r.reason;
        }
    }
}
