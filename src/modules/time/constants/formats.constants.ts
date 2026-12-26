import type { Format } from "../types";

/** Discord's timestamp formats. */
export const FORMATS: Record<Format, string> = {
    R: "Relative",
    t: "Short time",
    T: "Long time",
    d: "Short date",
    D: "Long date",
    f: "Date and time",
    F: "Full, with weekday",
};

export const ALL_FORMATS = Object.keys(FORMATS) as Format[];

/** The buttons under a reminder that arrived. */
export const SNOOZES = { "10m": ["In 10 minutes", 600], "1h": ["In 1 hour", 3600], "1d": ["Tomorrow", 86_400] } as const;

export const isSnooze = (key: string | undefined): key is keyof typeof SNOOZES => key !== undefined && Object.hasOwn(SNOOZES, key);
