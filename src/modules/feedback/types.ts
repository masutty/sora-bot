export const FEEDBACK_TYPES = { Bug: "🐛", Idea: "💡", Other: "💬" } as const;
export type FeedbackType = keyof typeof FEEDBACK_TYPES;
export const isFeedbackType = (value: unknown): value is FeedbackType => typeof value === "string" && Object.hasOwn(FEEDBACK_TYPES, value);

export type Status = "open" | "done";
/** What the card in the channel still needs: a new message, or an edit of the current one. */
export type CardPending = "post" | "edit";

export interface FeedbackRow {
    id: number;
    user_id: string;
    username: string;
    guild_name: string | null;
    type: FeedbackType;
    content: string;
    error_id: string | null;
    version: string;
    status: Status;
    /** Whose turn it is while the feedback is open. */
    awaiting: "owner" | "member";
    /** The newest DM, the only one with buttons. */
    dm_message_id: string | null;
    card_channel_id: string | null;
    card_message_id: string | null;
    card_pending: CardPending | null;
    /** Grows with every change, so a change made while the card is being sent is not lost. */
    card_revision: number;
    created_at: Date;
    /** The member can't send feedback. */
    blocked: boolean;
}

export interface MessageRow {
    id: number;
    /** `done` and `open` are status changes, without text. */
    kind: "owner" | "member" | "done" | "open";
    author_id: string;
    content: string | null;
    created_at: Date;
}

export interface FeedbackImage {
    name: string;
    data: Buffer;
}

export interface Thread {
    feedback: FeedbackRow;
    messages: MessageRow[];
    /** Not on a card yet. */
    images: FeedbackImage[];
}

export interface NewFeedback {
    userId: string;
    username: string;
    guildId: string | null;
    guildName: string | null;
    type: FeedbackType;
    content: string;
    errorId: string | null;
    version: string;
}

export type ListFilter = "you" | "them" | "done" | "all";
