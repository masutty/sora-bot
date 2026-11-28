import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    type MessageActionRowComponentBuilder,
    type MessageMentionOptions,
    SeparatorSpacingSize,
    TextDisplayBuilder,
} from "discord.js";
import { effectiveStaffRoles } from "../services/access";
import { renderTemplate } from "../services/template";
import { settings } from "../settings";
import type { GuildRow, TicketRow, TypeRow } from "../types";

/** Prefix of the ticket message buttons: `tickets:act:<ticketId>:<action>`. */
export const ACT_PREFIX = "tickets:act";

export type TicketAction = "claim" | "unclaim" | "takeover" | "close" | "reason" | "manage";

export const actCustomId = (ticketId: number, action: TicketAction) => `${ACT_PREFIX}:${ticketId}:${action}`;

/** Longest answer shown in the ticket message. */
const ANSWER_MAX = 600;
/** Text of a Components V2 message: every text display counts. */
const TEXT_LIMIT = 4000;
/** Longest mention line and welcome text, so the answers keep room. */
const MENTION_MAX = 400;
const WELCOME_MAX = 1500;

export interface TicketMessageOptions {
    authorUsername: string;
    serverName: string;
}

/** What the caller sends or edits with; it adds `MessageFlags.IsComponentsV2`. */
export interface TicketMessagePayload {
    components: (ContainerBuilder | TextDisplayBuilder | ActionRowBuilder<MessageActionRowComponentBuilder>)[];
    allowedMentions: MessageMentionOptions;
}

type GuildRoles = Pick<GuildRow, "guild_id" | "staff_role_ids">;
type TypeView = Pick<TypeRow, "name" | "emoji" | "color" | "welcome_message" | "mention_mode" | "mention_role_ids" | "staff_role_ids">;

/** Roles pinged by a new ticket, per the type's mention mode. */
export function mentionRoleIds(
    guild: GuildRoles,
    type: Pick<TypeRow, "mention_mode" | "mention_role_ids" | "staff_role_ids"> | null,
): string[] {
    if (!type || type.mention_mode === "none") return [];
    const ids = type.mention_mode === "roles" ? type.mention_role_ids : effectiveStaffRoles(guild, type);
    return [...new Set(ids)].filter((id) => id !== guild.guild_id);
}

/** The value as a block quote of at most `max` characters (cut with an ellipsis). */
function quote(value: string, max: number): string {
    const text = value.replace(/\r/g, "").trim();
    let cut = Math.min(text.length, ANSWER_MAX);
    for (;;) {
        const shown = cut < text.length ? `${text.slice(0, Math.max(0, cut - 1))}…` : text;
        const quoted = shown
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n");
        if (quoted.length <= max || cut <= 1) return quoted;
        cut = Math.max(1, cut - (quoted.length - max));
    }
}

/** The author mention plus as many role mentions as fit `MENTION_MAX`. */
function mentionLineOf(authorId: string, roles: string[]): { line: string; shown: string[] } {
    let line = `<@${authorId}>`;
    const shown: string[] = [];
    for (const id of roles) {
        const next = `${line} <@&${id}>`;
        if (next.length > MENTION_MAX) break;
        line = next;
        shown.push(id);
    }
    return { line, shown };
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function actionRow(ticket: TicketRow): ActionRowBuilder<MessageActionRowComponentBuilder> {
    const button = (action: TicketAction, label: string, style: ButtonStyle) =>
        new ButtonBuilder().setCustomId(actCustomId(ticket.id, action)).setLabel(label).setStyle(style);
    const buttons = ticket.claimed_by
        ? [button("unclaim", "Unclaim", ButtonStyle.Secondary), button("takeover", "Take over", ButtonStyle.Primary)]
        : [button("claim", "Claim", ButtonStyle.Success)];
    buttons.push(
        button("close", "Close", ButtonStyle.Danger),
        button("reason", "Close with reason", ButtonStyle.Danger),
        button("manage", "Manage", ButtonStyle.Secondary),
    );
    const row = new ActionRowBuilder<MessageActionRowComponentBuilder>();
    row.addComponents(buttons);
    return row;
}

/** The control message of a ticket channel: mention line, info container and action row. Pure. */
export function buildTicketMessage(
    ticket: TicketRow,
    type: TypeView | null,
    guild: GuildRoles,
    opts: TicketMessageOptions,
): TicketMessagePayload {
    const { line: mentionLine, shown: roles } = mentionLineOf(ticket.author_id, mentionRoleIds(guild, type));

    const typeName = type?.name ?? ticket.type_name;
    const emoji = type?.emoji ? `${type.emoji} ` : "";
    const rendered = renderTemplate(type?.welcome_message || settings.defaultWelcome, {
        user: `<@${ticket.author_id}>`,
        username: opts.authorUsername,
        type: typeName,
        number: ticket.number,
        channel: ticket.channel_id ? `<#${ticket.channel_id}>` : "this channel",
        server: opts.serverName,
    });

    const welcome = rendered.length > WELCOME_MAX ? `${rendered.slice(0, WELCOME_MAX - 1)}…` : rendered;

    const info = [
        `- **Opened by:** <@${ticket.author_id}>`,
        `- **Claimed by:** ${ticket.claimed_by ? `<@${ticket.claimed_by}>` : "Not claimed"}`,
    ];
    if (ticket.priority !== "normal") info.push(`- **Priority:** ${capitalize(ticket.priority)}`);

    const divider = (c: ContainerBuilder) => c.addSeparatorComponents((s) => s.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    const heading = `## ${emoji}${typeName} #${ticket.number}\n${welcome}`;
    const infoText = info.join("\n");
    const container = new ContainerBuilder()
        .setAccentColor(type?.color ?? settings.accentColor)
        .addTextDisplayComponents((td) => td.setContent(heading));
    divider(container).addTextDisplayComponents((td) => td.setContent(infoText));
    if (ticket.answers.length > 0) {
        // What the header leaves of the 4000 characters is shared by the answers.
        const left = TEXT_LIMIT - mentionLine.length - heading.length - infoText.length - ticket.answers.length;
        const each = Math.floor(left / ticket.answers.length);
        const blocks = ticket.answers.map((a) => {
            const title = `**${a.label}**\n`;
            return `${title}${quote(a.value, Math.max(2, each - title.length))}`;
        });
        divider(container).addTextDisplayComponents((td) => td.setContent(blocks.join("\n")));
    }

    return {
        components: [new TextDisplayBuilder().setContent(mentionLine), container, actionRow(ticket)],
        allowedMentions: { users: [ticket.author_id], roles },
    };
}
