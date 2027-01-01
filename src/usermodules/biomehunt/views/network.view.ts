import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, SeparatorSpacingSize } from "discord.js";
import type { ViewPayload } from "@/define";
import { NO_PINGS } from "@/utils/format";
import type { ServerCard } from "../services/network-eligibility.service";
import type { NetworkAlertRow } from "../types";
import { serverNameLink } from "./network-mirror.view";

const NETWORK_COLOR = 0x8b5cf6;
/** Customid prefix of the Approve/Reject buttons on a join request DM - routed by `network-review.component.ts`. */
export const NETWORK_REVIEW_PREFIX = "biomehunt:network-review";

/** A single Components V2 container as a whole reply - mentions are shown, never pinged. */
export function v2(container: ContainerBuilder): ViewPayload {
    return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: NO_PINGS };
}

function cardLines(card: ServerCard): string {
    return [
        `Active members (7d): **${card.activeMembers}**`,
        `Macro hours: **${card.macroHours7d}h** (7d), **${card.macroHours30d}h** (30d)`,
    ].join("\n");
}

export interface JoinRequestParams {
    guildId: string;
    guildName: string;
    /** The server's invite - its name links to it when set. */
    inviteUrl?: string | null;
    card: ServerCard;
    /** Set once an owner decided - the buttons are then replaced by who decided. */
    decided?: { approved: boolean; byUserId: string };
}

/** The join request a bot owner gets by DM. */
export function buildJoinRequestContainer(p: JoinRequestParams): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(NETWORK_COLOR);
    container.addTextDisplayComponents((td) =>
        td.setContent(`## Network join request\n${serverNameLink(p.guildName, p.inviteUrl ?? null)} (\`${p.guildId}\`)`),
    );
    container.addSeparatorComponents((s) => s.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents((td) => td.setContent(cardLines(p.card)));

    const decided = p.decided;
    if (decided) {
        container.addTextDisplayComponents((td) =>
            td.setContent(`${decided.approved ? "✅ Approved" : "❌ Rejected"} by <@${decided.byUserId}>`),
        );
        return container;
    }

    container.addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
                .setCustomId(`${NETWORK_REVIEW_PREFIX}:${p.guildId}:approve`)
                .setLabel("Approve")
                .setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`${NETWORK_REVIEW_PREFIX}:${p.guildId}:reject`).setLabel("Reject").setStyle(ButtonStyle.Danger),
        ),
    );
    return container;
}

const ALERT_DETAIL_MAX = 200;

/** `/network-admin lookup`'s alert history: one line per alert (first line of its details, cut short). */
export function formatAlertLines(alerts: NetworkAlertRow[]): string {
    if (alerts.length === 0) return "No alerts.";
    return alerts
        .map((a) => {
            const first = a.details.split("\n")[0];
            const detail = first.length > ALERT_DETAIL_MAX ? `${first.slice(0, ALERT_DETAIL_MAX)}...` : first;
            return `- <t:${Math.floor(a.created_at.getTime() / 1000)}:R> \`${a.kind}\` ${detail}`;
        })
        .join("\n");
}

/** One server line in `/network-admin overview`. */
export interface OverviewServer {
    guildId: string;
    name: string;
    inviteUrl: string | null;
    forced: boolean;
    hasChannel: boolean;
    botInGuild: boolean;
}

/** The Network-wide numbers in `/network-admin overview` - the `*7d` ones over the last 7 days. */
export interface OverviewStats {
    posts7d: number;
    fakeVerdicts7d: number;
    multiMacro7d: number;
    /** Network Posts waiting to be sent (pending or mid fan-out). */
    queuedPosts: number;
    openVotes: number;
    bannedGuilds: number;
    bannedUsers: number;
}

const OVERVIEW_SERVERS_PER_PAGE = 15;

const count = (n: number, word: string) => `**${n}** ${word}${n === 1 ? "" : "s"}`;

/** Name (linked to the invite) and id, plus only what needs attention, as plain text. */
function overviewLine(s: OverviewServer): string {
    const flags = [
        s.forced ? "forced" : null,
        s.hasChannel ? null : "no Network channel",
        s.botInGuild ? null : "bot not in server",
    ].filter(Boolean);
    return [`- ${serverNameLink(s.name, s.inviteUrl)}`, `\`${s.guildId}\``, ...flags].join(", ");
}

function overviewPage(title: string, body: string): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(NETWORK_COLOR);
    container.addTextDisplayComponents((td) => td.setContent(`## ${title}`));
    container.addSeparatorComponents((s) => s.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents((td) => td.setContent(body));
    return container;
}

/** A sorted server list split into pages of `OVERVIEW_SERVERS_PER_PAGE`. */
function listPages(title: string, servers: OverviewServer[]): ContainerBuilder[] {
    const sorted = [...servers].sort((a, b) => a.name.localeCompare(b.name));
    const pages: ContainerBuilder[] = [];
    for (let i = 0; i < sorted.length; i += OVERVIEW_SERVERS_PER_PAGE) {
        const lines = sorted.slice(i, i + OVERVIEW_SERVERS_PER_PAGE).map(overviewLine);
        pages.push(overviewPage(`${title} (${sorted.length})`, lines.join("\n")));
    }
    return pages;
}

/**
 * `/network-admin overview`, as pages: a summary first (how many servers, the Network's numbers),
 * then the members, then the pending requests - each list sorted by name, 15 per page.
 */
export function buildNetworkOverviewPages(p: {
    members: OverviewServer[];
    pending: OverviewServer[];
    stats: OverviewStats;
}): ContainerBuilder[] {
    const s = p.stats;
    const summary = [
        `Members: **${p.members.length}**\nPending requests: **${p.pending.length}**`,
        "",
        `Last 7 days: ${count(s.posts7d, "post")}, ${count(s.fakeVerdicts7d, "fake verdict")}, ${count(s.multiMacro7d, "multi macro case")}`,
        `Right now: ${count(s.queuedPosts, "queued post")}, ${count(s.openVotes, "open vote")}`,
        `Banned: ${count(s.bannedGuilds, "server")}, ${count(s.bannedUsers, "user")}`,
    ].join("\n");
    return [overviewPage("Network overview", summary), ...listPages("Members", p.members), ...listPages("Pending requests", p.pending)];
}
