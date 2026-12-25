/** How one feedback looks: the owner's card, the member's DM and the pages of the whole conversation. */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, TextDisplayBuilder } from "discord.js";
import { addDivider } from "@/define";
import { NO_PINGS, unix, userMention } from "@/utils/format";
import { MEMBER_PREFIX, OWNER_PREFIX } from "../constants";
import { clip, plainName, quote, safe } from "../services/text";
import { settings } from "../settings";
import { FEEDBACK_TYPES, type FeedbackRow, type MessageRow, type Thread } from "../types";

/** Discord counts all the text of a message together, up to 4000. */
const CARD_ORIGINAL = 1300;
const CARD_ENTRY = 400;
const DM_QUOTE = 1200;
const DM_TEXT = 2400;
const PAGE_ENTRY = 2600;
const PAGE_TEXT = 3000;
const PAGE_ENTRIES = 5;

export const feedbackTitle = (f: FeedbackRow) => `${f.status === "done" ? "✅" : FEEDBACK_TYPES[f.type]} ${f.type} #${f.id}`;
export const accentOf = (f: FeedbackRow) =>
    f.status === "done" ? settings.colors.done : f.awaiting === "member" ? settings.colors.answered : settings.colors.waiting;

const eventText = (m: MessageRow) => `${m.kind === "done" ? "✅ Set to done" : "🔓 Set to open"} <t:${unix(m.created_at)}:R>`;
const isEvent = (m: MessageRow) => m.kind === "done" || m.kind === "open";

/** One block per message: what someone leaves open in theirs (a code block, bold) can't change the next one. */
const ownerEntry = (f: FeedbackRow, m: MessageRow, max: number) =>
    isEvent(m)
        ? eventText(m)
        : `**${m.kind === "member" ? plainName(`@${f.username}`) : userMention(m.author_id)}**\n${quote(m.content ?? "", max)}`;

const memberEntry = (m: MessageRow) =>
    isEvent(m) ? eventText(m) : `**${m.kind === "member" ? "You" : "Reply"}**\n${quote(m.content ?? "", PAGE_ENTRY)}`;

const button = (id: string, label: string, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

export function addText(container: ContainerBuilder, ...texts: string[]): ContainerBuilder {
    return container.addTextDisplayComponents(...texts.map((text) => new TextDisplayBuilder().setContent(text)));
}

function addImages(container: ContainerBuilder, urls: string[]): void {
    if (urls.length > 0) container.addMediaGalleryComponents((g) => g.addItems(...urls.map((url) => ({ media: { url } }))));
}

function details(f: FeedbackRow): string {
    return [
        `- **From:** ${userMention(f.user_id)} (${plainName(f.username)}) in ${f.guild_name ? `**${plainName(f.guild_name)}**` : "DMs"}`,
        `- **Version:** ${f.version}`,
        ...(f.error_id ? [`- **Error ID:** \`${f.error_id}\``] : []),
    ].join("\n");
}

/** `images`: urls, or `attachment://` names of files sent along. */
function cardTop(f: FeedbackRow, images: string[], maxText: number): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(accentOf(f));
    addText(container, `### ${feedbackTitle(f)}`, clip(safe(f.content), maxText));
    addImages(container, images);
    return addText(addDivider(container), details(f));
}

/** The message in the owner's channel. */
export function buildCard({ feedback: f, messages }: Thread, imageNames: string[]) {
    const container = cardTop(
        f,
        imageNames.map((name) => `attachment://${name}`),
        CARD_ORIGINAL,
    );
    const shown = messages.slice(-settings.cardMessages);
    const earlier = messages.length - shown.length;
    const see = button(`${OWNER_PREFIX}:see:${f.id}`, "See all");
    if (shown.length > 0) addDivider(container);
    if (earlier > 0) {
        container.addSectionComponents((section) =>
            section
                .addTextDisplayComponents((td) => td.setContent(`**${earlier} earlier ${earlier === 1 ? "message" : "messages"}**`))
                .setButtonAccessory(see),
        );
    }
    if (shown.length > 0) addText(container, ...shown.map((m) => ownerEntry(f, m, CARD_ENTRY)));

    const wasCut =
        safe(f.content).length > CARD_ORIGINAL || shown.some((m) => quote(m.content ?? "", Number.MAX_SAFE_INTEGER).length > CARD_ENTRY);
    const act = (action: string, label: string, style?: ButtonStyle) => button(`${OWNER_PREFIX}:${action}:${f.id}`, label, style);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        ...(f.status === "done"
            ? [act("open", "Reopen")]
            : [act("reply", "Reply", ButtonStyle.Primary), act("done", "Done", ButtonStyle.Success)]),
        f.blocked ? act("unblock", "Unblock") : act("block", "Block", ButtonStyle.Danger),
        ...(wasCut && earlier === 0 ? [see] : []),
    );
    return { flags: MessageFlags.IsComponentsV2 as const, components: [container, row], allowedMentions: NO_PINGS };
}

/** The member's DM about the last reply. Only the newest one keeps its buttons. */
export function buildDm({ feedback: f, messages }: Thread, isNewest: boolean) {
    const at = messages.map((m) => m.kind).lastIndexOf("owner");
    const theirs =
        messages
            .slice(0, Math.max(at, 0))
            .filter((m) => m.kind === "member")
            .at(-1)?.content ?? f.content;
    const container = addText(
        new ContainerBuilder().setAccentColor(settings.colors.waiting),
        `**You got a reply to your feedback**\n${quote(theirs, DM_QUOTE)}`,
        clip(messages[at]?.content ?? "", DM_TEXT),
    );
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        f.status === "done"
            ? button(`${MEMBER_PREFIX}:answer:${f.id}`, "Closed").setDisabled(true)
            : button(`${MEMBER_PREFIX}:answer:${f.id}`, "Reply", ButtonStyle.Primary),
        button(`${MEMBER_PREFIX}:conv:${f.id}`, "See conversation"),
    );
    return {
        flags: MessageFlags.IsComponentsV2 as const,
        components: isNewest ? [container, row] : [container],
        allowedMentions: NO_PINGS,
    };
}

/** Splits by what Discord counts, so a page of long messages still fits. */
export function pagesOf(entries: string[]): string[][] {
    const pages: string[][] = [[]];
    let size = 0;
    for (const entry of entries) {
        let page = pages[pages.length - 1] as string[];
        if (page.length > 0 && (page.length === PAGE_ENTRIES || size + entry.length > PAGE_TEXT)) {
            page = [];
            pages.push(page);
            size = 0;
        }
        page.push(entry);
        size += entry.length;
    }
    return pages;
}

export const memberPages = ({ feedback: f, messages }: Thread) =>
    pagesOf([`**You**\n${quote(f.content, PAGE_ENTRY)}`, ...messages.map(memberEntry)]);

export function buildMemberPage(pages: string[][], page: number, images: string[]): ContainerBuilder {
    const [first = "", ...rest] = pages[page] ?? [];
    const container = addText(new ContainerBuilder().setAccentColor(settings.colors.waiting), "### Your feedback", first);
    if (page === 0) addImages(container, images);
    return rest.length > 0 ? addText(container, ...rest) : container;
}

/** What an owner page has for the feedback itself, next to its messages. */
const roomBeside = (entries: string[]) => (entries.length > 0 ? 3400 - entries.join("").length : PAGE_ENTRY);

/** Every page starts with the feedback. When it doesn't fit beside the first messages, it also gets a page of its own. */
export function ownerPages({ feedback: f, messages }: Thread): string[][] {
    const pages = pagesOf(messages.map((m) => ownerEntry(f, m, PAGE_ENTRY)));
    return messages.length > 0 && safe(f.content).length > roomBeside(pages[0] ?? []) ? [[], ...pages] : pages;
}

export function buildOwnerPage({ feedback: f }: Thread, entries: string[], images: string[]): ContainerBuilder {
    const container = cardTop(f, images, roomBeside(entries));
    return entries.length > 0 ? addText(addDivider(container), ...entries) : container;
}
