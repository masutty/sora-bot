import { UserFacingError } from "@/define";

/** Carries a message that is safe to show the user as is. */
export class TicketsError extends UserFacingError {}

export type Layout = "classic" | "inline" | "select" | "single" | "grouped" | "compact";
export type ButtonStyleName = "primary" | "secondary" | "success" | "danger";
export type Priority = "low" | "normal" | "high" | "urgent";
export type LogEvent = "open" | "claim" | "unclaim" | "takeover" | "members" | "transfer" | "close";
export type MentionMode = "staff" | "none" | "roles";
export type TicketStatus = "open" | "closed";
export type TicketEventKind = "open" | "claim" | "unclaim" | "takeover" | "add" | "remove" | "transfer" | "priority" | "close";

export interface Question {
    label: string;
    placeholder?: string;
    required: boolean;
    long: boolean;
}

export interface PanelGroup {
    key: string;
    title: string;
    style: "classic" | "inline";
}

export interface AuthorPerms {
    attachFiles: boolean;
    embedLinks: boolean;
    addReactions: boolean;
    externalEmojis: boolean;
    voiceMessages: boolean;
    appCommands: boolean;
    mentionEveryone: boolean;
}

export interface TicketAnswer {
    label: string;
    value: string;
}

export interface GuildRow {
    guild_id: string;
    default_category_id: string | null;
    log_channel_id: string | null;
    admin_role_ids: string[];
    staff_role_ids: string[];
    max_open_per_user: number;
    author_can_close: boolean;
    author_perms: Partial<AuthorPerms>;
    log_events: LogEvent[];
    dm_transcript: boolean;
    next_number: number;
    created_at: Date;
}

export interface TypeRow {
    id: number;
    guild_id: string;
    position: number;
    name: string;
    emoji: string | null;
    description: string | null;
    color: number | null;
    enabled: boolean;
    staff_role_ids: string[];
    category_id: string | null;
    author_perms: Partial<AuthorPerms> | null;
    questions: Question[];
    /** Members confirm before the ticket opens. */
    confirm_open: boolean;
    welcome_message: string | null;
    mention_mode: MentionMode;
    mention_role_ids: string[];
}

export interface PanelRow {
    id: number;
    guild_id: string;
    name: string;
    layout: Layout;
    title: string | null;
    body: string | null;
    banner_url: string | null;
    thumbnail_url: string | null;
    color: number | null;
    footer: string | null;
    dividers: boolean;
    groups: PanelGroup[];
    channel_id: string | null;
    message_id: string | null;
    /** What the posted message shows, see `panelJson`. Null before the first post, and on panels older than the column. */
    posted_message: string | null;
    created_at: Date;
}

export interface PanelEntryRow {
    panel_id: number;
    type_id: number;
    position: number;
    label: string | null;
    emoji: string | null;
    style: ButtonStyleName | null;
    group_key: string | null;
}

export interface TicketRow {
    id: number;
    guild_id: string;
    number: number;
    channel_id: string | null;
    type_id: number | null;
    type_name: string;
    author_id: string;
    status: TicketStatus;
    claimed_by: string | null;
    priority: Priority;
    answers: TicketAnswer[];
    control_message_id: string | null;
    opened_at: Date;
    closed_at: Date | null;
    closed_by: string | null;
    close_reason: string | null;
}

export interface TicketEventRow {
    id: number;
    ticket_id: number;
    kind: TicketEventKind;
    actor_id: string | null;
    target_id: string | null;
    data: Record<string, unknown> | null;
    at: Date;
}
