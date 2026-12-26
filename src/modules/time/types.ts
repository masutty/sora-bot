/** The letter in `<t:...:R>`. */
export type Format = "R" | "t" | "T" | "d" | "D" | "f" | "F";

/** Which number comes first in 10/11. */
export type DateOrder = "dm" | "md";

export interface Preferences {
    /** An IANA name or a fixed offset, like `UTC-3`. */
    zone: string | null;
    dateOrder: DateOrder;
    /** What `/time` shows, in this order. Never empty. */
    formats: Format[];
}

export interface ReminderRow {
    id: number;
    user_id: string;
    content: string;
    /** Where it was asked. */
    link: string | null;
    remind_at: Date;
    created_at: Date;
    attempts: number;
}
