import {
    MessageFlags,
    PermissionFlagsBits,
    SlashCommandBuilder,
    type StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    TextDisplayBuilder,
} from "discord.js";
import { confirm, defineCommand, defineView, type GuildCommandContext, type ViewDefinition } from "@/define";
import { CommandCategory } from "@/types";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import { type ActionService, defaultService } from "../components/ticket-actions.component";
import { buildSetupContext, buildSetupDeps, setupFlow } from "../flows/setup.flow";
import { getGuild } from "../repository/guilds.repository";
import { getTicketByChannel } from "../repository/tickets.repository";
import { getType, listTypes } from "../repository/types.repository";
import { type AccessMember, canClose, canManage, canTakeover, isTicketAdmin } from "../services/access";
import { type GuildRow, type TicketRow, TicketsError, type TypeRow } from "../types";
import { buildConfigDeps, configView } from "../views/config.view";
import { buildPanelManagerDeps, panelManagerView } from "../views/panel-manager.view";

const NOT_IN_TICKET = "Use this inside a ticket channel.";
const ADMIN_ONLY = "Only Ticket Admins can use this.";
const RED = 0xda373c;

/** What the command needs that would otherwise be a database or Discord call, injected so its tests never hit either. */
export interface TicketCommandDeps {
    ticketByChannel(channelId: string): Promise<TicketRow | null>;
    getGuild(guildId: string): Promise<GuildRow>;
    getType(typeId: number): Promise<TypeRow | null>;
    listTypes(guildId: string): Promise<TypeRow[]>;
    service: ActionService;
    openSetup(ctx: GuildCommandContext): Promise<unknown>;
    openConfig(ctx: GuildCommandContext): Promise<unknown>;
    openPanels(ctx: GuildCommandContext): Promise<unknown>;
}

export function defaultTicketCommandDeps(ctx: GuildCommandContext): TicketCommandDeps {
    return {
        ticketByChannel: getTicketByChannel,
        getGuild,
        getType,
        listTypes,
        service: defaultService(ctx.client),
        openSetup: (c) => c.open(setupFlow(buildSetupDeps(c), buildSetupContext(c)), undefined, { ephemeral: true }),
        openConfig: (c) =>
            c.open(
                configView(
                    buildConfigDeps(c, {
                        openPanels: async (child) => {
                            await child.open(panelManagerView(buildPanelManagerDeps(c)), undefined);
                        },
                    }),
                ),
                undefined,
                { ephemeral: true },
            ),
        openPanels: (c) => c.open(panelManagerView(buildPanelManagerDeps(c)), undefined, { ephemeral: true }),
    };
}

export function buildTicketOptions() {
    return new SlashCommandBuilder()
        .addSubcommand((s) => s.setName("setup").setDescription("Set up tickets for this server."))
        .addSubcommand((s) => s.setName("config").setDescription("Change the ticket settings and types."))
        .addSubcommand((s) => s.setName("panel").setDescription("Manage the ticket panels."))
        .addSubcommand((s) =>
            s
                .setName("add")
                .setDescription("Add a member to this ticket.")
                .addUserOption((o) => o.setName("user").setDescription("Member to add").setRequired(true)),
        )
        .addSubcommand((s) =>
            s
                .setName("remove")
                .setDescription("Remove a member from this ticket.")
                .addUserOption((o) => o.setName("user").setDescription("Member to remove").setRequired(true)),
        )
        .addSubcommand((s) => s.setName("claim").setDescription("Claim this ticket."))
        .addSubcommand((s) => s.setName("unclaim").setDescription("Release this ticket."))
        .addSubcommand((s) => s.setName("takeover").setDescription("Take this ticket from its claimer."))
        .addSubcommand((s) =>
            s
                .setName("close")
                .setDescription("Close this ticket.")
                .addStringOption((o) => o.setName("reason").setDescription("Why it is closed").setMaxLength(1000)),
        )
        .addSubcommand((s) => s.setName("transfer").setDescription("Move this ticket to another type."));
}

/** The command's user as the access rules see them. */
function accessMember(ctx: GuildCommandContext): AccessMember {
    return {
        id: ctx.user.id,
        roleIds: [...ctx.member.roles.cache.keys()],
        hasAdministrator: ctx.member.permissions.has(PermissionFlagsBits.Administrator),
    };
}

const currentChannelId = (ctx: GuildCommandContext): string =>
    ctx.raw.kind === "slash" ? (ctx.raw.interaction.channelId ?? "") : ctx.raw.message.channelId;

/** A private Components V2 line. */
const notice = (text: string) => ({
    components: [new TextDisplayBuilder().setContent(text)],
    flags: MessageFlags.IsComponentsV2 as const,
    allowedMentions: NO_PINGS,
});

interface Found {
    ticket: TicketRow;
    guild: GuildRow;
    type: TypeRow | null;
}

async function requireTicket(ctx: GuildCommandContext, deps: TicketCommandDeps): Promise<Found> {
    const ticket = await deps.ticketByChannel(currentChannelId(ctx));
    if (!ticket || ticket.status !== "open" || ticket.guild_id !== ctx.guild.id) throw new TicketsError(NOT_IN_TICKET);
    const [guild, type] = await Promise.all([
        deps.getGuild(ctx.guild.id),
        ticket.type_id ? deps.getType(ticket.type_id) : Promise.resolve(null),
    ]);
    return { ticket, guild, type };
}

/** Sends the one private result line; the channel may be gone after a close, so a failed reply is ignored there. */
async function say(ctx: GuildCommandContext, text: string, tolerant = false): Promise<void> {
    const sent = ctx.reply(notice(text), { ephemeral: true });
    if (tolerant) await sent.catch(() => {});
    else await sent;
}

interface TransferState {
    types: TypeRow[];
    line?: string;
}

function transferView(
    types: TypeRow[],
    run: (newTypeId: number) => Promise<string>,
    current: string,
): ViewDefinition<TransferState, void, void> {
    return defineView<TransferState, void, void>({
        name: "tickets.transfer",
        initial: () => ({ types }),
        render: (s, kit) => {
            if (s.line) return notice(s.line);
            return {
                flags: MessageFlags.IsComponentsV2,
                components: [
                    new TextDisplayBuilder().setContent(`**Transfer ticket**\nCurrent type: ${current}`),
                    kit.row(
                        kit.stringSelect("type", (m: StringSelectMenuBuilder) =>
                            m
                                .setPlaceholder("New type")
                                .addOptions(
                                    s.types.map((t) =>
                                        new StringSelectMenuOptionBuilder().setLabel(t.name.slice(0, 100)).setValue(String(t.id)),
                                    ),
                                ),
                        ),
                    ),
                ],
            };
        },
        on: {
            type: async (c) => {
                const value = Number(c.values[0]);
                if (!Number.isInteger(value)) return;
                const line = await run(value);
                c.done();
                return { ...c.state, line };
            },
        },
    });
}

export async function runTicket(ctx: GuildCommandContext, deps: TicketCommandDeps): Promise<void> {
    const sub = ctx.args.getSubcommand();
    const actor = accessMember(ctx);

    switch (sub) {
        case "setup":
        case "config":
        case "panel": {
            const guild = await deps.getGuild(ctx.guild.id);
            if (!isTicketAdmin(actor, guild)) throw new TicketsError(ADMIN_ONLY);
            if (sub === "setup") await deps.openSetup(ctx);
            else if (sub === "config") await deps.openConfig(ctx);
            else await deps.openPanels(ctx);
            return;
        }
        case "add":
        case "remove": {
            const user = await ctx.args.getUser("user");
            if (!user) throw new TicketsError("Choose a member.");
            const { ticket } = await requireTicket(ctx, deps);
            await ctx.defer({ ephemeral: true });
            const input = { ticketId: ticket.id, actor };
            if (sub === "add") {
                const r = await deps.service.addMember({ ...input, userId: user.id });
                await say(ctx, r.ok ? `Added <@${user.id}>.` : r.reason);
            } else {
                const r = await deps.service.removeMember({ ...input, userId: user.id });
                await say(ctx, r.ok ? `Removed <@${user.id}>.` : r.reason);
            }
            return;
        }
        case "claim":
        case "unclaim": {
            const { ticket } = await requireTicket(ctx, deps);
            await ctx.defer({ ephemeral: true });
            const input = { ticketId: ticket.id, actor };
            const r = sub === "claim" ? await deps.service.claim(input) : await deps.service.unclaim(input);
            await say(ctx, r.ok ? (sub === "claim" ? "You claimed this ticket." : "You released this ticket.") : r.reason);
            return;
        }
        case "takeover": {
            const { ticket, guild, type } = await requireTicket(ctx, deps);
            const access = canTakeover(actor, guild, type, ticket);
            if (!access.ok) throw new TicketsError(access.reason);
            const claimer = ticket.claimed_by as string;
            await ctx.open(
                confirm({
                    name: "tickets.takeover",
                    title: "Take over this ticket?",
                    body: `Currently handled by <@${claimer}>.`,
                    confirmLabel: "Take over",
                    onConfirm: async () => {
                        const r = await deps.service.takeover({ ticketId: ticket.id, actor, expectedClaimer: claimer });
                        if (!r.ok) throw new TicketsError(r.reason);
                        return EmbedFormatter.success("You took over this ticket.");
                    },
                }),
                undefined,
                { ephemeral: true },
            );
            return;
        }
        case "close": {
            const { ticket, guild, type } = await requireTicket(ctx, deps);
            const reason = ctx.args.getString("reason")?.trim() || null;
            if (reason) {
                await ctx.defer({ ephemeral: true });
                // The channel is deleted only after the answer, so the answer never meets a deleted channel.
                const r = await deps.service.close({ ticketId: ticket.id, actor, reason, deferDelete: true });
                await say(ctx, r.ok ? `Ticket #${ticket.number} closed.` : r.reason, true);
                if (r.ok) await r.finish();
                return;
            }
            const access = canClose(actor, guild, type, ticket);
            if (!access.ok) throw new TicketsError(access.reason);
            // The confirm paints its final screen after `onConfirm`, so the channel is deleted once that is done.
            let finish: (() => Promise<void>) | undefined;
            try {
                await ctx.open(
                    confirm({
                        name: "tickets.close",
                        title: `Close ticket #${ticket.number}?`,
                        body: "The channel is deleted and a transcript is saved.",
                        color: RED,
                        confirmLabel: "Close",
                        onConfirm: async () => {
                            const r = await deps.service.close({ ticketId: ticket.id, actor, deferDelete: true });
                            if (!r.ok) throw new TicketsError(r.reason);
                            finish = r.finish;
                            return EmbedFormatter.success(`Ticket #${ticket.number} closed.`);
                        },
                    }),
                    undefined,
                    { ephemeral: true },
                );
            } finally {
                await finish?.();
            }
            return;
        }
        case "transfer": {
            const { ticket, guild, type } = await requireTicket(ctx, deps);
            const access = canManage(actor, guild, type, ticket);
            if (!access.ok) throw new TicketsError(access.reason);
            const others = (await deps.listTypes(ctx.guild.id)).filter((t) => t.enabled && t.id !== ticket.type_id).slice(0, 25);
            if (others.length === 0) throw new TicketsError("There is no other ticket type to move this ticket to.");
            await ctx.open(
                transferView(
                    others,
                    async (newTypeId) => {
                        const r = await deps.service.transfer({ ticketId: ticket.id, actor, newTypeId });
                        if (!r.ok) return r.reason;
                        return `Transferred to **${r.ticket.type_name}**.${r.unclaimedId ? ` <@${r.unclaimedId}> no longer holds it.` : ""}`;
                    },
                    type?.name ?? ticket.type_name,
                ),
                undefined,
                { ephemeral: true },
            );
            return;
        }
        default:
            await ctx.replyUsage();
    }
}

export default defineCommand({
    name: "ticket",
    description: "Open and manage support tickets.",
    category: CommandCategory.UTILITY,
    showOnHelp: true,
    guildOnly: true,
    options: buildTicketOptions(),
    // The settings screens are private to the admin: slash only, like their Ticket Admin check.
    subcommandModes: { setup: "slash", config: "slash", panel: "slash" },

    async run(ctx) {
        await runTicket(ctx, defaultTicketCommandDeps(ctx));
    },
});
