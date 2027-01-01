import { ButtonStyle, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, TextDisplayBuilder } from "discord.js";
import { confirm, defineCommand, type GuildCommandContext } from "@/define";
import { CommandCategory } from "@/types";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import { type AccessMember, canClose, canManage, canTakeover, isTicketAdmin } from "../services/access";
import { isSetUp, setupReads } from "../services/setup.service";
import { type ActionService, defaultService } from "../services/ticket-actions.service";
import { getGuild, getTicketByChannel, getType, listTypes } from "../services/ticket-queries";
import { type GuildRow, type TicketRow, TicketsError, type TypeRow } from "../types";
import { closedText, closeWarning } from "../views/close.render";
import { ADMIN_ONLY } from "../views/guard";
import { settingsFor, setupFor } from "../views/open";
import { transferView } from "../views/transfer.view";

const NOT_IN_TICKET = "Use this inside a ticket channel.";
const RED = 0xda373c;

/** What the command needs that would otherwise be a database or Discord call, injected so its tests never hit either. */
export interface TicketCommandDeps {
    ticketByChannel(channelId: string): Promise<TicketRow | null>;
    getGuild(guildId: string): Promise<GuildRow>;
    getType(typeId: number): Promise<TypeRow | null>;
    listTypes(guildId: string): Promise<TypeRow[]>;
    service: ActionService;
    openSetup(ctx: GuildCommandContext): Promise<unknown>;
    openSettings(ctx: GuildCommandContext): Promise<unknown>;
    isSetUp(guild: GuildRow): Promise<boolean>;
}

export function defaultTicketCommandDeps(ctx: GuildCommandContext): TicketCommandDeps {
    return {
        ticketByChannel: getTicketByChannel,
        getGuild,
        getType,
        listTypes,
        service: defaultService(ctx.client),
        openSetup: (c) => c.open(setupFor(c), {}, { ephemeral: true }),
        openSettings: (c) => c.open(settingsFor(c), undefined, { ephemeral: true }),
        isSetUp: async (guild) =>
            isSetUp(guild, ...(await Promise.all([listTypes(guild.guild_id), setupReads.listPanels(guild.guild_id)]))),
    };
}

export function buildTicketOptions() {
    return new SlashCommandBuilder()
        .addSubcommand((s) => s.setName("setup").setDescription("Set up tickets for this server."))
        .addSubcommand((s) => s.setName("settings").setDescription("Change panels, ticket types, roles, logs and limits."))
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

/** The command's user as the access rules see them now: a menu asks again on its click, and the member events keep `ctx.member` current. */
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

/** `closedToo`: a closed ticket whose channel is still there. */
async function requireTicket(ctx: GuildCommandContext, deps: TicketCommandDeps, closedToo = false): Promise<Found> {
    const ticket = await deps.ticketByChannel(currentChannelId(ctx));
    if (!ticket || (ticket.status !== "open" && !closedToo) || ticket.guild_id !== ctx.guild.id) throw new TicketsError(NOT_IN_TICKET);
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

export async function runTicket(ctx: GuildCommandContext, deps: TicketCommandDeps): Promise<void> {
    const sub = ctx.args.getSubcommand();
    const actor = accessMember(ctx);

    switch (sub) {
        case "setup":
        case "settings": {
            const guild = await deps.getGuild(ctx.guild.id);
            if (!isTicketAdmin(actor, guild)) throw new TicketsError(ADMIN_ONLY);
            await ctx.defer({ ephemeral: true });
            // A server with nothing set has nothing to show in settings.
            if (sub === "setup" || !(await deps.isSetUp(guild))) await deps.openSetup(ctx);
            else await deps.openSettings(ctx);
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
                        const r = await deps.service.takeover({ ticketId: ticket.id, actor: accessMember(ctx), expectedClaimer: claimer });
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
            const { ticket, guild, type } = await requireTicket(ctx, deps, true);
            const reason = ctx.args.getString("reason")?.trim() || null;
            if (reason) {
                await ctx.defer({ ephemeral: true });
                // The channel is deleted only after the answer, so the answer never meets a deleted channel.
                const r = await deps.service.close({ ticketId: ticket.id, actor, reason, deferDelete: true });
                await say(ctx, r.ok ? closedText(ticket.number, r.dmFailed) : r.reason, true);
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
                        body: closeWarning(guild),
                        color: RED,
                        confirmLabel: "Close",
                        confirmStyle: ButtonStyle.Danger,
                        onConfirm: async () => {
                            const r = await deps.service.close({ ticketId: ticket.id, actor: accessMember(ctx), deferDelete: true });
                            if (!r.ok) throw new TicketsError(r.reason);
                            finish = r.finish;
                            return EmbedFormatter.success(closedText(ticket.number, r.dmFailed));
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
                        const r = await deps.service.transfer({ ticketId: ticket.id, actor: accessMember(ctx), newTypeId });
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
    description: "Set up and manage support tickets.",
    category: CommandCategory.UTILITY,
    showOnHelp: true,
    guildOnly: true,
    options: buildTicketOptions(),

    async run(ctx) {
        await runTicket(ctx, defaultTicketCommandDeps(ctx));
    },
});
