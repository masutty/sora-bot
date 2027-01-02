import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    type MessageActionRowComponentBuilder,
    type MessageMentionOptions,
    SeparatorSpacingSize,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    TextDisplayBuilder,
} from "discord.js";
import { NO_PINGS } from "@/utils/format";
import { openCustomId, pickCustomId } from "../constants/ids.constants";
import { settings } from "../settings";
import type { ButtonStyleName, Layout, PanelEntryRow, PanelGroup, PanelRow, TypeRow } from "../types";

/** What Discord allows in one Components V2 message. */
export const PANEL_LIMITS = { components: 40, textChars: 4000, buttonsPerRow: 5, selectOptions: 25 } as const;

export const EMPTY_PANEL_TEXT = "No ticket types are open right now.";
const OTHER_GROUP_TITLE = "Other";
const SELECT_PLACEHOLDER = "Open a ticket";
const INLINE_BUTTON_LABEL = "Open";

/** One type as a panel shows it: the type joined with its entry overrides. */
export interface VisibleEntry {
    typeId: number;
    label: string;
    emoji: string | null;
    style: ButtonStyleName;
    description: string | null;
    groupKey: string | null;
}

/** What the caller posts or edits with; it adds `MessageFlags.IsComponentsV2`. */
export interface PanelPayload {
    components: (ContainerBuilder | TextDisplayBuilder)[];
    allowedMentions: MessageMentionOptions;
}

export type CapacityResult = { ok: true } | { ok: false; reason: string; suggest?: Layout | "split" };

/** Entries whose type is enabled, ordered by entry position; the entry's label, emoji and style win over the type's. */
export function visibleEntries(entries: PanelEntryRow[], types: TypeRow[]): VisibleEntry[] {
    const byId = new Map(types.map((t) => [t.id, t]));
    const out: VisibleEntry[] = [];
    for (const entry of [...entries].sort((a, b) => a.position - b.position || a.type_id - b.type_id)) {
        const type = byId.get(entry.type_id);
        if (!type?.enabled) continue;
        out.push({
            typeId: type.id,
            label: entry.label || type.name,
            emoji: entry.emoji || type.emoji || null,
            style: entry.style ?? "primary",
            description: type.description || null,
            groupKey: entry.group_key,
        });
    }
    return out;
}

const STYLES: Record<ButtonStyleName, ButtonStyle> = {
    primary: ButtonStyle.Primary,
    secondary: ButtonStyle.Secondary,
    success: ButtonStyle.Success,
    danger: ButtonStyle.Danger,
};

const CUSTOM_EMOJI = /^<(a?):(\w{2,32}):(\d{17,20})>$/;

/** A stored emoji (unicode, or `<:name:id>` / `<a:name:id>`) as the object Discord components take. */
function resolveEmoji(raw: string): { name: string; id?: string; animated?: boolean } {
    const m = CUSTOM_EMOJI.exec(raw);
    return m ? { name: m[2] as string, id: m[3] as string, animated: m[1] === "a" } : { name: raw };
}

const nameLine = (e: VisibleEntry) => `${e.emoji ? `${e.emoji} ` : ""}**${e.label}**`;
const listLine = (e: VisibleEntry) => `${nameLine(e)}${e.description ? ` - ${e.description}` : ""}`;

function openButton(panelId: number, e: VisibleEntry, label: string, withEmoji: boolean): ButtonBuilder {
    const button = new ButtonBuilder().setCustomId(openCustomId(panelId, e.typeId)).setLabel(label.slice(0, 80)).setStyle(STYLES[e.style]);
    if (withEmoji && e.emoji) button.setEmoji(resolveEmoji(e.emoji));
    return button;
}

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;

function buttonRows(panelId: number, list: VisibleEntry[]): Row[] {
    const rows: Row[] = [];
    for (let i = 0; i < list.length; i += PANEL_LIMITS.buttonsPerRow) {
        const row: Row = new ActionRowBuilder();
        row.addComponents(list.slice(i, i + PANEL_LIMITS.buttonsPerRow).map((e) => openButton(panelId, e, e.label, true)));
        rows.push(row);
    }
    return rows;
}

function selectRow(panelId: number, list: VisibleEntry[]): Row {
    const select = new StringSelectMenuBuilder()
        .setCustomId(pickCustomId(panelId))
        .setPlaceholder(SELECT_PLACEHOLDER)
        .addOptions(
            list.slice(0, PANEL_LIMITS.selectOptions).map((e) => {
                const option = new StringSelectMenuOptionBuilder().setLabel(e.label.slice(0, 100)).setValue(String(e.typeId));
                if (e.description) option.setDescription(e.description.slice(0, 100));
                if (e.emoji) option.setEmoji(resolveEmoji(e.emoji));
                return option;
            }),
        );
    const row: Row = new ActionRowBuilder();
    row.addComponents(select);
    return row;
}

const small = (c: ContainerBuilder) => c.addSeparatorComponents((s) => s.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
const large = (c: ContainerBuilder) => c.addSeparatorComponents((s) => s.setDivider(true).setSpacing(SeparatorSpacingSize.Large));

function addHeader(c: ContainerBuilder, panel: PanelRow): void {
    if (panel.banner_url) c.addMediaGalleryComponents((g) => g.addItems((i) => i.setURL(panel.banner_url as string)));
    const text = [`## ${panel.title || panel.name}`, panel.body].filter(Boolean).join("\n");
    if (panel.thumbnail_url) {
        c.addSectionComponents((s) =>
            s.addTextDisplayComponents((td) => td.setContent(text)).setThumbnailAccessory((t) => t.setURL(panel.thumbnail_url as string)),
        );
    } else {
        c.addTextDisplayComponents((td) => td.setContent(text));
    }
}

/** Classic style: one list text, then the buttons in rows of 5. */
function addClassic(c: ContainerBuilder, panelId: number, list: VisibleEntry[]): void {
    c.addTextDisplayComponents((td) => td.setContent(list.map(listLine).join("\n")));
    for (const row of buttonRows(panelId, list)) c.addActionRowComponents(row);
}

/** Inline style: one section per type, text left and an `Open` button right. */
function addInline(c: ContainerBuilder, panelId: number, list: VisibleEntry[], dividers: boolean): void {
    list.forEach((e, i) => {
        if (dividers && i > 0) small(c);
        const text = e.description ? `${nameLine(e)}\n${e.description}` : nameLine(e);
        c.addSectionComponents((s) =>
            s.addTextDisplayComponents((td) => td.setContent(text)).setButtonAccessory(openButton(panelId, e, INLINE_BUTTON_LABEL, false)),
        );
    });
}

/** The panel's groups with their entries, in group order; entries without a known group go last. */
function groupSections(
    panel: PanelRow,
    list: VisibleEntry[],
): { title: string | null; style: PanelGroup["style"]; entries: VisibleEntry[] }[] {
    const known = new Set(panel.groups.map((g) => g.key));
    const sections = panel.groups.map((g) => ({
        title: g.title as string | null,
        style: g.style,
        entries: list.filter((e) => e.groupKey === g.key),
    }));
    const rest = list.filter((e) => !e.groupKey || !known.has(e.groupKey));
    const shown = sections.filter((s) => s.entries.length > 0);
    if (rest.length > 0) shown.push({ title: shown.length > 0 ? OTHER_GROUP_TITLE : null, style: "classic", entries: rest });
    return shown;
}

function addGrouped(c: ContainerBuilder, panel: PanelRow, list: VisibleEntry[]): void {
    groupSections(panel, list).forEach((section, i) => {
        if (i > 0) large(c);
        if (section.title) c.addTextDisplayComponents((td) => td.setContent(`### ${section.title}`));
        if (section.style === "inline") addInline(c, panel.id, section.entries, panel.dividers);
        else addClassic(c, panel.id, section.entries);
    });
}

/** The message of a panel for the types it shows. With no visible type it is one short line and no components to click. */
export function buildPanelPayload(panel: PanelRow, visible: VisibleEntry[]): PanelPayload {
    if (visible.length === 0) {
        return { components: [new TextDisplayBuilder().setContent(EMPTY_PANEL_TEXT)], allowedMentions: NO_PINGS };
    }
    const container = new ContainerBuilder().setAccentColor(panel.color ?? settings.accentColor);
    addHeader(container, panel);
    if (panel.dividers && panel.layout !== "inline") small(container);
    switch (panel.layout) {
        case "classic":
            addClassic(container, panel.id, visible);
            break;
        case "inline":
            if (panel.dividers) small(container);
            addInline(container, panel.id, visible, panel.dividers);
            break;
        case "select":
            container.addActionRowComponents(selectRow(panel.id, visible));
            break;
        case "single":
            for (const row of buttonRows(panel.id, visible.slice(0, 1))) container.addActionRowComponents(row);
            break;
        case "grouped":
            addGrouped(container, panel, visible);
            break;
        case "compact":
            for (const row of buttonRows(panel.id, visible)) container.addActionRowComponents(row);
            break;
    }
    if (panel.footer) container.addTextDisplayComponents((td) => td.setContent(`-# ${panel.footer}`));
    return { components: [container], allowedMentions: NO_PINGS };
}

/** Components (nested included) and text characters of a built JSON tree. */
export function measure(json: unknown): { components: number; textChars: number } {
    let components = 0;
    let textChars = 0;
    const walk = (node: unknown): void => {
        if (Array.isArray(node)) {
            for (const item of node) walk(item);
            return;
        }
        if (!node || typeof node !== "object") return;
        const obj = node as Record<string, unknown>;
        if (typeof obj.type === "number") components++;
        if (obj.type === 10 && typeof obj.content === "string") textChars += obj.content.length;
        for (const value of Object.values(obj)) walk(value);
    };
    walk(json);
    return { components, textChars };
}

/** Whether the panel fits one message in its layout, and which layout to try when it does not. */
export function capacity(panel: PanelRow, visible: VisibleEntry[]): CapacityResult {
    const n = visible.length;
    const fallback: Layout | "split" = n > settings.maxTypes ? "split" : "select";

    if (n > settings.maxTypes && panel.layout !== "single") {
        return { ok: false, reason: `A panel shows at most ${settings.maxTypes} ticket types; this one has ${n}.`, suggest: "split" };
    }

    if (panel.layout === "single") {
        if (n === 1) return fits(panel, visible, fallback);
        return {
            ok: false,
            reason:
                n === 0
                    ? "A single-button panel needs exactly 1 ticket type; this one has none."
                    : `A single-button panel needs exactly 1 ticket type; this one has ${n}.`,
            suggest: n > settings.maxTypes ? "split" : "classic",
        };
    }
    if (panel.layout === "select" && n > PANEL_LIMITS.selectOptions) {
        return {
            ok: false,
            reason: `A select menu holds ${PANEL_LIMITS.selectOptions} options; this panel has ${n} ticket types.`,
            suggest: "split",
        };
    }
    if (n === 0) return { ok: true };
    return fits(panel, visible, fallback);
}

function fits(panel: PanelRow, visible: VisibleEntry[], fallback: Layout | "split"): CapacityResult {
    const suggest = panel.layout === "select" ? undefined : fallback;
    const header = [panel.title || panel.name, panel.body].join("\n").length;
    if (header > PANEL_LIMITS.textChars) {
        return { ok: false, reason: `The title and body have ${header} characters; a message holds ${PANEL_LIMITS.textChars}.` };
    }
    const used = measure(buildPanelPayload(panel, visible).components.map((c) => c.toJSON()));
    if (used.components > PANEL_LIMITS.components) {
        return {
            ok: false,
            reason: "This panel is too big for one message.",
            ...(suggest && { suggest }),
        };
    }
    if (used.textChars > PANEL_LIMITS.textChars) {
        return {
            ok: false,
            reason: `This panel has ${used.textChars} characters of text; a message holds ${PANEL_LIMITS.textChars}.`,
            ...(suggest && { suggest }),
        };
    }
    return { ok: true };
}

/** The panel's message as text, to keep and compare with what is posted. Null when it can't be posted as it is. */
export function panelJson(panel: PanelRow, visible: VisibleEntry[]): string | null {
    // With nothing to show the panel is one short line, whatever its layout needs.
    if (visible.length > 0 && !capacity(panel, visible).ok) return null;
    return JSON.stringify(buildPanelPayload(panel, visible).components.map((c) => c.toJSON()));
}

export type PanelStatus = "unposted" | "changed" | "posted";

/** Whether members see the panel as it is saved now. */
export function panelStatus(panel: PanelRow, visible: VisibleEntry[]): PanelStatus {
    if (!panel.channel_id || !panel.message_id) return "unposted";
    return panel.posted_message !== null && panel.posted_message === panelJson(panel, visible) ? "posted" : "changed";
}
