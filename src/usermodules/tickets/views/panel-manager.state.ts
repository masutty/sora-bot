import { settings } from "../settings";
import type { Layout, PanelEntryRow, PanelGroup, PanelRow, TypeRow } from "../types";
import { TicketsError } from "../types";
import type { Drafts } from "./guard";
import { type CapacityResult, type PanelStatus, panelStatus, type VisibleEntry, visibleEntries } from "./panel.render";

export type ManagerScreen = "list" | "editor" | "more" | "channel" | "preview" | "report" | "entries" | "entry" | "groups" | "group";
export type ChannelAction = "publish" | "move" | "onePerType";

/** What the "One panel per type" shortcut did. */
export interface OnePerTypeReport {
    channelId: string;
    panels: PanelRow[];
    failed: { typeName: string; reason: string }[];
}

export interface ManagerState {
    screen: ManagerScreen;
    /** Page of the list on the current screen (panels, entries or groups). */
    page: number;
    panels: PanelRow[];
    panelId: number | null;
    /** The entries of every panel, for the list. */
    allEntries: PanelEntryRow[];
    /** Those of the open panel. */
    entries: PanelEntryRow[];
    types: TypeRow[];
    fit: CapacityResult;
    /** The posted message was deleted by hand, so the next step is Repost. */
    gone: boolean;
    typeId: number | null;
    groupKey: string | null;
    channelAction: ChannelAction;
    channelId: string | null;
    /** Why the bot can't post in the picked channel. */
    channelProblem: string | null;
    report: OnePerTypeReport | null;
    drafts: Drafts;
}

/** What each layout looks like, for the selects. */
export const LAYOUTS: Record<Layout, string> = {
    classic: "A text list with buttons below",
    inline: "A button beside each type",
    select: "One dropdown menu",
    single: "One type with one button",
    grouped: "Types under group headings",
    compact: "Title and buttons only",
};

export const MAX_GROUPS = 10;
export const MAX_GROUP_TITLE = 80;

export const currentPanel = (s: ManagerState) => s.panels.find((p) => p.id === s.panelId) ?? null;
export const currentEntry = (s: ManagerState) => (s.typeId === null ? null : (s.entries.find((e) => e.type_id === s.typeId) ?? null));
export const currentGroup = (s: ManagerState): PanelGroup | null =>
    s.groupKey === null ? null : (currentPanel(s)?.groups.find((g) => g.key === s.groupKey) ?? null);
export const typeOf = (s: ManagerState, typeId: number) => s.types.find((t) => t.id === typeId) ?? null;
export const visibleOf = (s: ManagerState): VisibleEntry[] => visibleEntries(s.entries, s.types);

const STATUS_TEXT = {
    unposted: "`⚪ Not posted`",
    changed: "`🟡 Changes not posted`",
    posted: "`✅ Posted`",
    gone: "`❌ Message deleted`",
};

/** A panel's status as the screens show it. Only the open panel is known to be `gone`. */
export function statusOf(s: ManagerState, panel: PanelRow): { status: PanelStatus | "gone"; text: string } {
    const entries = s.allEntries.filter((e) => e.panel_id === panel.id);
    const status = s.gone && panel.id === s.panelId ? "gone" : panelStatus(panel, visibleEntries(entries, s.types));
    return { status, text: STATUS_TEXT[status] };
}

export const pageCount = (count: number) => Math.max(1, Math.ceil(count / settings.listPerPage));

/** How many items the list on the current screen holds. */
export function listLength(s: ManagerState): number {
    if (s.screen === "entries") return s.entries.length;
    if (s.screen === "groups") return currentPanel(s)?.groups.length ?? 0;
    return s.panels.length;
}

/** The name shown for an entry: its own label, else the type's name. */
export const entryLabel = (s: ManagerState, entry: PanelEntryRow) => entry.label || typeOf(s, entry.type_id)?.name || "Unknown type";

export const capitalize = (value: string) => `${value[0]?.toUpperCase()}${value.slice(1)}`;

export const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;

/** A refusal from the panel service, with the layout it suggests. The reason is shown as is. */
export function refusalText(r: { reason: string; suggest?: string }): string {
    if (!r.suggest) return r.reason;
    const tip =
        r.suggest === "split"
            ? "Split the types across more panels or use One panel per type."
            : `Try the **${capitalize(r.suggest)}** layout.`;
    return `${r.reason} ${tip}`;
}

const EMOJI_CUSTOM = /^<a?:\w{2,32}:\d{17,20}>$/;
const EMOJI_UNICODE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;

/** Blank clears the field. */
const blank = (raw: string | undefined) => raw?.trim() || null;

export function parseColor(raw: string | undefined): number | null {
    const text = blank(raw);
    if (!text) return null;
    const match = text.match(/^#?([0-9a-f]{6})$/i);
    if (!match) throw new TicketsError("Use a color like #5865F2.");
    return Number.parseInt(match[1] as string, 16);
}

/** Blank clears the field; anything else must be a valid https link. */
export function parseImageUrl(raw: string | undefined, what: string): string | null {
    const text = blank(raw);
    if (!text) return null;
    let url: URL;
    try {
        url = new URL(text);
    } catch {
        throw new TicketsError(`The ${what} link is not a valid link.`);
    }
    if (url.protocol !== "https:") throw new TicketsError(`The ${what} link must start with https://.`);
    if (text.length > 512) throw new TicketsError(`The ${what} link is too long (max 512 characters).`);
    return text;
}

export function parseEmoji(raw: string | undefined): string | null {
    const text = blank(raw);
    if (!text) return null;
    const ok = EMOJI_CUSTOM.test(text) || (EMOJI_UNICODE.test(text) && !/[A-Za-z]/.test(text) && text.length <= 32);
    if (!ok) throw new TicketsError("Use a standard emoji, or paste a custom one like <:name:123456789012345678>.");
    return text;
}

export function parseName(raw: string | undefined, what: string, max: number): string {
    const text = blank(raw);
    if (!text) throw new TicketsError(`Enter a ${what}.`);
    if (text.length > max) throw new TicketsError(`The ${what} can have at most ${max} characters.`);
    return text;
}

/** Empty becomes null; longer text is cut by the modal's maxLength already. */
export const parseOptionalText = blank;

/** Next free group key: `g1`, `g2`, ... never reused while another group holds it. */
export function nextGroupKey(groups: PanelGroup[]): string {
    const used = groups.map((g) => Number(g.key.replace(/^g/, ""))).filter(Number.isInteger);
    return `g${Math.max(0, ...used) + 1}`;
}
