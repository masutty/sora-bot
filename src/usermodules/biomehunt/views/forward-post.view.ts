import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    MessageFlags,
    type MessageMentionOptions,
    SectionBuilder,
    SeparatorSpacingSize,
    TextDisplayBuilder,
    ThumbnailBuilder,
} from "discord.js";
import type { ViewPayload } from "@/define";
import { ordinal } from "@/utils/format";
import { formatBiomeName, getBiomeColor, getBiomeIconUrl, getBiomeMeta, spoofBiomeName } from "../constants/biomes.constants";
import { merchantOfTarget } from "../constants/merchants.constants";
import { VOTE_EMOJIS } from "../constants/vote-emojis.constants";
import { VoteStatus } from "../types";
import { localVoteVerdict, type VoteOutcome, voteResultLine } from "./vote-outcome";

/** Customid prefix of the Real/Fake buttons on a forward - routed by `biome-vote.component.ts`. */
export const BIOME_VOTE_PREFIX = "biomehunt:vote";

export interface VoteRenderInfo {
    /** The vote's id - the middle segment of its buttons' customIds, and what "?" shows (unless `hideId`). */
    voteId: string;
    status: VoteStatus;
    /** Ballots so far - live while the vote is open, final once it is decided. */
    tally: { real: number; fake: number };
    /** Discord id of the deciding admin - only set for admin_confirmed/admin_denied. */
    decidedByUserId?: string;
    /** Prefix of the Real/Fake customIds. Default: the rare-biome vote. */
    prefix?: string;
    /** Keep the id out of "?" - for votes `/vote review` cannot resolve. */
    hideId?: boolean;
}

export interface ForwardContainerParams {
    biome: string;
    roleId: string | null;
    serverLink: string | null;
    jumpLink: string;
    /** The finder's Discord id - named in the card, never pinged (senders must only allow the role mention). Omit to not name them. */
    finderDiscordId?: string | null;
    /** How many times (including this one) the finder has found this biome - "3rd personal find". */
    findCount?: number | null;
    /** How many times (including this one) this biome was found in the server - "41st in this server". */
    serverFindCount?: number | null;
    /** When this biome was last found in the server - kept on the stored vote, no longer shown on the card. */
    lastSeenInServerAt?: Date | null;
    /** When this forward was posted - a relative `<t:R>` beside the ping, so busy channels don't need Discord's own timestamp. */
    sentAt?: Date;
    vote?: VoteRenderInfo;
    /** How the find's vote ended, as the result line alone - for the delayed card, which has no vote buttons. */
    outcome?: Omit<VoteOutcome, "tally"> | null;
    badges?: ForwardBadges;
    /** The biome's optional in-game style line (`getBiomeMeta(biome)?.flavorText`), shown small on its own line right under the title. */
    flavorText?: string | null;
    /** The guild's QUICK_JOIN_BUTTON flag: adds the Quick Join button when `serverLink` converts (see `quickJoinUrl`). */
    quickJoin?: boolean;
}

/**
 * A biome's flavor text as a small `-#` line (local forward card and Network Mirror). Markdown in it
 * is escaped, so e.g. `Signal_Received ... Island_SOL` never turns into italics.
 */
export function flavorLine(text: string): string {
    return `-# ${text.replace(/([_*~`|\\])/g, "\\$1")}`;
}

/** The finder/count inputs of a forward card, computed once per find and reused by the live forward, its vote, and the delayed forward. */
export type ForwardFindStats = Pick<ForwardContainerParams, "finderDiscordId" | "findCount" | "serverFindCount" | "lastSeenInServerAt">;

/**
 * A forward's `allowedMentions`: only its role may ping - the finder (and a deciding admin) are
 * named in the card but never pinged. A dry run pings nobody at all.
 */
export function forwardMentions(roleId: string | null, dryRun: boolean): MessageMentionOptions {
    return { parse: [], roles: roleId && !dryRun ? [roleId] : [] };
}

/** What sets a forward apart from a plain live one - shown as a quote line of chips, explained by the "?" button. */
export interface ForwardBadges {
    delayed?: boolean;
    /** A `/owner simulate-biome` dry run - also gets a "simulated" banner on top. */
    simulated?: boolean;
    /** A Network Mirror - relayed from another server in the Network. */
    network?: boolean;
    /** A Network Mirror of this server's own find - sent without a ping, since the local post already pinged. */
    home?: boolean;
    /** The card has the Quick Join button - explained by "?", never shown as a chip. */
    quickJoin?: boolean;
}

/** The redirect page (repo masutty/rr) that opens a `roblox://` deeplink. Discord link buttons only take http(s) URLs. */
export const QUICK_JOIN_BASE = "https://masutty.github.io/rr/";

export const FORWARD_INFO_PREFIX = "biomehunt:forward-info";

/** The flags in customId order - delayed and simulated always written, the later ones only up to the last set one. */
const FLAG_ORDER = ["delayed", "simulated", "network", "home", "quickJoin"] as const;

/** How many flags an id with a vote id carries: the four it always had, or five once Quick Join is set. */
const FLAGS_BEFORE_QUICK_JOIN = 4;

const VOTE_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

const isFlagPart = (part: string) => part === "0" || part === "1";

/**
 * `biomehunt:forward-info:<delayed>:<simulated>[:<network>[:<home>[:<quickJoin>]]]` (each 0|1),
 * plus - when the card has a vote - the first four flags (five with Quick Join) and the vote id
 * last. The reply needs nothing else, no DB lookup. Cards without Quick Join keep the exact old
 * shape, so buttons on posted messages still work.
 */
export function forwardInfoCustomId(badges: ForwardBadges, voteId?: string | null): string {
    const flags = FLAG_ORDER.map((key) => (badges[key] ? "1" : "0"));
    if (voteId)
        return `${FORWARD_INFO_PREFIX}:${[...flags.slice(0, badges.quickJoin ? FLAG_ORDER.length : FLAGS_BEFORE_QUICK_JOIN), voteId].join(":")}`;
    while (flags.length > 2 && flags[flags.length - 1] === "0") flags.pop();
    return `${FORWARD_INFO_PREFIX}:${flags.join(":")}`;
}

/** Inverse of `forwardInfoCustomId` (the parts after the prefix) - `null` if malformed. A vote id is never "0" or "1". */
export function parseForwardInfoParts(parts: string[]): { badges: ForwardBadges; voteId: string | null } | null {
    const last = parts[parts.length - 1];
    const hasId = last !== undefined && !isFlagPart(last);
    const flagParts = hasId ? parts.slice(0, -1) : parts;
    if (hasId && flagParts.length !== FLAGS_BEFORE_QUICK_JOIN && flagParts.length !== FLAG_ORDER.length) return null;
    if (flagParts.length < 2 || flagParts.length > FLAG_ORDER.length || !flagParts.every(isFlagPart)) return null;
    const voteId = hasId ? last : null;
    if (voteId !== null && !VOTE_ID_PATTERN.test(voteId)) return null;

    const badges: ForwardBadges = { delayed: flagParts[0] === "1", simulated: flagParts[1] === "1" };
    if (flagParts[2] === "1") badges.network = true;
    if (flagParts[3] === "1") badges.home = true;
    if (flagParts[4] === "1") badges.quickJoin = true;
    return { badges, voteId };
}

/**
 * Each forward type the "?" explains - deliberately vague: never how long the delay is, or that
 * other channels were pinged first. `chip: false` is explained but never shown in the badge line.
 */
const FORWARD_TYPE_INFO: Array<{ key: keyof ForwardBadges; emoji: string; name: string; description: string; chip?: false }> = [
    { key: "delayed", emoji: "⏳", name: "Delayed", description: "This forward was sent with a delay." },
    { key: "simulated", emoji: "🧪", name: "Simulated", description: "Not real, a bot developer is probably testing something!" },
    { key: "network", emoji: "🌐", name: "Network", description: "Shared through the Network." },
    { key: "home", emoji: "🏠", name: "Home", description: "Found in this server - no ping here, you already got the local post." },
    {
        key: "quickJoin",
        emoji: "⚡",
        name: "Quick Join",
        description: `Goes through [a small redirect page](${QUICK_JOIN_BASE}) that opens the server straight in the Roblox app, skipping the Roblox website.`,
        chip: false,
    },
];

/** The "?" button's ephemeral reply - a title, a divider, the vote id (if any), then each type as "- `emoji name`" with its explanation quoted under it. */
export function buildForwardInfoContainer(badges: ForwardBadges, voteId?: string | null): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(0x5865f2);
    container.addTextDisplayComponents((td) => td.setContent("## Extra information"));
    container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));

    const lines = FORWARD_TYPE_INFO.filter((t) => badges[t.key]).map((t) => `- \`${t.emoji} ${t.name}\`\n> ${t.description}`);
    if (voteId) lines.unshift(`- \`Vote ${voteId}\``);
    container.addTextDisplayComponents((td) => td.setContent(lines.join("\n")));

    return container;
}

function hasBadges(badges: ForwardBadges | undefined): badges is ForwardBadges {
    return Boolean(badges && FORWARD_TYPE_INFO.some((t) => badges[t.key]));
}

/** The badges as one quote line of chips - "> `⏳ Delayed` `🌐 Network`" - or `null` when there are none. */
export function forwardBadgeLine(badges: ForwardBadges | undefined): string | null {
    const chips = FORWARD_TYPE_INFO.filter((t) => t.chip !== false && badges?.[t.key]).map((t) => `\`${t.emoji} ${t.name}\``);
    return chips.length > 0 ? `> ${chips.join(" ")}` : null;
}

/** The "?" button (routed by `forward-info.component.ts`), or `null` when the card has nothing to explain: no badge, no Quick Join, no vote id. */
export function forwardInfoButton(badges: ForwardBadges | undefined, voteId?: string | null): ButtonBuilder | null {
    if (!hasBadges(badges) && !voteId) return null;
    return new ButtonBuilder()
        .setCustomId(forwardInfoCustomId(badges ?? {}, voteId))
        .setLabel("?")
        .setStyle(ButtonStyle.Secondary);
}

export type VoteDecision = "real" | "fake" | "tie" | null;

/**
 * The Real/Fake button pair: always the plain count as the label (0 stays "0"), the filled icon on
 * the side that is winning (both once a tie is decided), outlined otherwise. Disabled once the vote
 * is closed.
 */
export function voteButtons(
    customIds: { real: string; fake: string },
    tally: { real: number; fake: number },
    decision: VoteDecision,
    disabled: boolean,
): [ButtonBuilder, ButtonBuilder] {
    // Decided: the winner (both on a tie). Still open: whichever side is ahead.
    const realFilled = decision ? decision !== "fake" : !disabled && tally.real > tally.fake;
    const fakeFilled = decision ? decision !== "real" : !disabled && tally.fake > tally.real;
    return [
        new ButtonBuilder()
            .setCustomId(customIds.real)
            .setLabel(String(tally.real))
            .setEmoji(realFilled ? VOTE_EMOJIS.realFilled : VOTE_EMOJIS.realOutline)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(disabled),
        new ButtonBuilder()
            .setCustomId(customIds.fake)
            .setLabel(String(tally.fake))
            .setEmoji(fakeFilled ? VOTE_EMOJIS.fakeFilled : VOTE_EMOJIS.fakeOutline)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(disabled),
    ];
}

/** A closed local vote's decision for the buttons: the winning side, a tie, or `null` while open / with no votes. */
function decisionOf(vote: VoteRenderInfo): VoteDecision {
    if (vote.status === VoteStatus.OPEN || vote.status === VoteStatus.NO_VOTES) return null;
    const verdict = localVoteVerdict(vote.status);
    return verdict === "real" || verdict === "fake" ? verdict : "tie";
}

function localVoteButtons(vote: VoteRenderInfo): [ButtonBuilder, ButtonBuilder] {
    const prefix = vote.prefix ?? BIOME_VOTE_PREFIX;
    return voteButtons(
        { real: `${prefix}:${vote.voteId}:real`, fake: `${prefix}:${vote.voteId}:fake` },
        vote.tally,
        decisionOf(vote),
        vote.status !== VoteStatus.OPEN,
    );
}

/** The "Join Private Server" button every card with a server link starts its row with. */
export function privateServerButton(url: string): ButtonBuilder {
    return new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel("Join Private Server").setEmoji("📬");
}

const ROBLOX_HOSTS = new Set(["roblox.com", "www.roblox.com", "web.roblox.com"]);
const LINK_CODE = /^[\w-]+$/;
const PLACE_ID = /^\d+$/;

/** A query parameter, whatever its case - Roblox writes privateServerLinkCode in several casings. */
function paramOf(url: URL, name: string): string | null {
    const wanted = name.toLowerCase();
    for (const [key, value] of url.searchParams) if (key.toLowerCase() === wanted) return value;
    return null;
}

/**
 * The Quick Join URL for a server link, or `null` when it isn't a link the rr page can open. The
 * page builds the deeplink from these parameters and checks them the same way:
 * - `roblox.com/share?code=X` -> `?type=share&code=X`
 * - `roblox.com/games/ID/...?privateServerLinkCode=X` -> `?type=experience&place=ID&code=X`
 * - `roblox.com/games/ID/...` -> `?type=experience&place=ID` (a public server)
 */
export function quickJoinUrl(serverLink: string | null | undefined): string | null {
    if (!serverLink) return null;
    let url: URL;
    try {
        url = new URL(serverLink);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!ROBLOX_HOSTS.has(url.hostname.toLowerCase())) return null;

    const path = url.pathname.replace(/\/+$/, "").toLowerCase();
    const query = new URLSearchParams();
    if (path === "/share") {
        const code = paramOf(url, "code");
        const type = paramOf(url, "type");
        if (!code || !LINK_CODE.test(code) || (type && type.toLowerCase() !== "server")) return null;
        query.set("type", "share");
        query.set("code", code);
    } else {
        const game = path.match(/^(?:\/[a-z]{2}(?:-[a-z]{2})?)?\/games\/(\d+)(?:\/|$)/);
        if (!game || !PLACE_ID.test(game[1])) return null;
        const code = paramOf(url, "privateServerLinkCode");
        if (code !== null && !LINK_CODE.test(code)) return null;
        query.set("type", "experience");
        query.set("place", game[1]);
        if (code) query.set("code", code);
    }
    return `${QUICK_JOIN_BASE}?${query}`;
}

function epochOf(date: Date): number {
    return Math.floor(date.getTime() / 1000);
}

/** "**3rd** personal find, **41st** in this server" - empty if neither count is known. */
function findCountsLine(findCount: number | null | undefined, serverFindCount: number | null | undefined): string {
    const parts: string[] = [];
    if (findCount) parts.push(`**${ordinal(findCount)}** personal find`);
    if (serverFindCount) parts.push(`**${ordinal(serverFindCount)}** in this server`);
    return parts.join(", ");
}

/**
 * The title block: the title (a big "🎉 X found!" for rare biomes, the plain name otherwise), the
 * flavor text right under it, then the role ping and the relative time. The ping sits inside the
 * card, beside the picture, so title and picture start at its top edge.
 */
function titleBlock(params: ForwardContainerParams): string {
    const emoji = merchantOfTarget(params.biome)?.emoji;
    const name = spoofBiomeName(params.biome);
    const linked = params.serverLink ? `[${name}](${params.serverLink})` : name;
    // Outside the link: a custom emoji doesn't render in link text.
    const title = emoji ? `${emoji} ${linked}` : linked;
    const isRare = getBiomeMeta(params.biome)?.category === "rare";

    const lines: string[] = [isRare ? `## 🎉 ${title} found!` : `# ${title}`];
    if (params.flavorText) lines.push(flavorLine(params.flavorText));
    const ping = [params.roleId ? `<@&${params.roleId}>` : null, params.sentAt ? `<t:${epochOf(params.sentAt)}:R>` : null].filter(Boolean);
    if (ping.length > 0) lines.push(ping.join(" · "));
    return lines.join("\n");
}

/** The bullet block under the title: who found it, the counts, how the vote ended, then the badges - empty when there is nothing to say. */
function detailLines(params: ForwardContainerParams): string[] {
    const lines: string[] = [];
    if (params.finderDiscordId) lines.push(`- Found by <@${params.finderDiscordId}>`);
    const counts = findCountsLine(params.findCount, params.serverFindCount);
    if (counts) lines.push(`- ${counts}`);
    if (params.vote && params.vote.status !== VoteStatus.OPEN) {
        const verdict = localVoteVerdict(params.vote.status);
        lines.push(`- ${voteResultLine({ verdict, decidedBy: params.vote.decidedByUserId })}`);
    } else if (params.outcome) {
        lines.push(`- ${voteResultLine(params.outcome)}`);
    }
    const badgeLine = forwardBadgeLine(params.badges);
    if (badgeLine) lines.push(badgeLine);
    return lines;
}

/** The emoji-only Quick Join button for a converted server link (see `quickJoinUrl`). */
export function quickJoinButton(url: string): ButtonBuilder {
    return new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setEmoji("⚡");
}

/**
 * A card's button rows: `links` then `actions` (the votes and "?") in one row, or - with Quick
 * Join - the links on top and Quick Join leading the actions below, since a full row already holds 5.
 * Shared by the forward and the Network Mirror.
 */
export function cardButtonRows(
    links: ButtonBuilder[],
    actions: ButtonBuilder[],
    quickJoin: string | null,
): ActionRowBuilder<ButtonBuilder>[] {
    const row = (buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
    if (!quickJoin) return [row([...links, ...actions])];
    return [row(links), row([quickJoinButton(quickJoin), ...actions])];
}

function buildButtonRows(params: ForwardContainerParams): ActionRowBuilder<ButtonBuilder>[] {
    const links: ButtonBuilder[] = [];
    if (params.serverLink) links.push(privateServerButton(params.serverLink));
    links.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(params.jumpLink).setLabel("Jump to Message"));

    const quickJoin = params.quickJoin ? quickJoinUrl(params.serverLink) : null;
    const actions: ButtonBuilder[] = params.vote ? localVoteButtons(params.vote) : [];
    const info = forwardInfoButton({ ...params.badges, quickJoin: Boolean(quickJoin) }, params.vote?.hideId ? null : params.vote?.voteId);
    if (info) actions.push(info);
    return cardButtonRows(links, actions, quickJoin);
}

/**
 * Builds the biome forward Container from scratch - used for the initial send and every edit.
 * `jumpLink` must always be the ORIGINAL webhook message that triggered the forward - never
 * recomputed from the forward message's own identity, or edits will make it point to itself.
 */
export function buildForwardContainer(params: ForwardContainerParams): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(getBiomeColor(params.biome));
    if (params.badges?.simulated) {
        container.addTextDisplayComponents((td) => td.setContent("### 🧪 SIMULATED FORWARD - TESTING ONLY"));
        container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Large));
    }

    const heading = titleBlock(params);
    const iconUrl = getBiomeIconUrl(params.biome);
    if (iconUrl) {
        container.addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(new TextDisplayBuilder().setContent(heading))
                .setThumbnailAccessory(new ThumbnailBuilder({ media: { url: iconUrl } })),
        );
    } else {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(heading));
    }

    const details = detailLines(params);
    if (details.length > 0) {
        container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
        container.addTextDisplayComponents((td) => td.setContent(details.join("\n")));
    }

    container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addActionRowComponents(...buildButtonRows(params));

    return container;
}

const TEST_COLOR = 0x4e5058;

/**
 * The test post `/admin forwarding` sends from "Send a test": the biome's card with a test line on
 * top, so it can't pass as a find. Sent with no mentions allowed - the role shows, nobody is pinged.
 */
export function buildTestForwardPost(biome: string, roleId: string | null, adminId: string): ViewPayload {
    const name = formatBiomeName(biome);
    const ping = roleId ? `Pings <@&${roleId}> on a real find.` : "Pings nobody on a real find.";
    const heading = `## ${name}\nThis is how a ${name} find will look here. ${ping}`;

    const container = new ContainerBuilder().setAccentColor(TEST_COLOR);
    container.addTextDisplayComponents((td) => td.setContent("**🧪 Test - not a real find**"));
    const iconUrl = getBiomeIconUrl(biome);
    if (iconUrl) {
        container.addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(new TextDisplayBuilder().setContent(heading))
                .setThumbnailAccessory(new ThumbnailBuilder({ media: { url: iconUrl } })),
        );
    } else {
        container.addTextDisplayComponents((td) => td.setContent(heading));
    }
    container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents((td) => td.setContent(`-# Sent by <@${adminId}> from /admin forwarding. Nobody was pinged.`));

    return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
