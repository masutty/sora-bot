/** Reads a typed time: `4h 10m`, `+10h`, `-2h`, `tomorrow 11:00`, `11:00 10/10 UTC-3`, `<t:...>`. */
import type { DateOrder } from "../types";
import { offsetAt, offsetMinutes, toMoment } from "./zone";

export interface Clock {
    now: number;
    zone: string | null;
    dateOrder: DateOrder;
}

/** `ms` is the moment. "zone": it only makes sense in a time zone, and there is none. Null: not a time. */
export type ReadTime = { ms: number } | "zone" | null;

const SECOND = 1000;
const DAY = 86_400 * SECOND;
const UNITS: Record<string, number> = { w: 7 * DAY, d: DAY, h: 3600 * SECOND, m: 60 * SECOND, s: SECOND };
const DURATION_PART =
    /\s*(\d{1,7}(?:\.\d{1,4})?)\s*(?:(w)(?:eeks?)?|(d)(?:ays?)?|(h)(?:ours?|rs?)?|(m)(?:in(?:ute)?s?)?|(s)(?:ec(?:ond)?s?)?)(?![a-z])/y;
/** The last moment a Date and a Discord timestamp can hold. */
const MAX_MS = 8_640_000_000_000_000;

const inRange = (ms: number): ReadTime => (Math.abs(ms) <= MAX_MS ? { ms } : null);

function readDuration(text: string): number | null {
    let total = 0;
    DURATION_PART.lastIndex = 0;
    while (DURATION_PART.lastIndex < text.length) {
        const m = DURATION_PART.exec(text);
        if (!m) return null;
        total += Number(m[1]) * (UNITS[m.slice(2).find(Boolean) ?? ""] ?? 0);
    }
    return total;
}

interface Parts {
    day?: number;
    time?: [hour: number, minute: number, second: number];
    /** `year` is missing in 10/10. */
    date?: { year?: number; month: number; day: number };
    zone?: string;
}

function readClock(word: string): Parts["time"] | null {
    const m = /^(\d{1,2})(?::([0-5]\d)(?::([0-5]\d))?)?(am|pm)?$/.exec(word);
    if (!m || (!m[2] && !m[4])) return null;
    let hour = Number(m[1]);
    if (m[4]) {
        if (hour < 1 || hour > 12) return null;
        hour = (hour % 12) + (m[4] === "pm" ? 12 : 0);
    }
    return hour > 23 ? null : [hour, Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

function readDate(word: string, order: DateOrder): Parts["date"] | null {
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(word);
    if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
    const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(word);
    if (!m) return null;
    const [day, month] = order === "dm" ? [m[1], m[2]] : [m[2], m[1]];
    return { year: m[3] ? Number(m[3]) : undefined, month: Number(month), day: Number(day) };
}

/** Each word is one part, and a part comes only once. */
function readParts(text: string, order: DateOrder): Parts | null {
    const parts: Parts = {};
    const words = text.replace(/\b(utc|gmt)\s+(?=[+-]\d)/g, "$1").split(/\s+/);
    if (/^(at|on)$/.test(words.at(-1) ?? "")) return null;
    for (const word of words) {
        if (word === "at" || word === "on") continue;
        const time = readClock(word);
        const date = readDate(word, order);
        if ((word === "today" || word === "tomorrow") && parts.day === undefined) parts.day = word === "tomorrow" ? 1 : 0;
        else if (time && !parts.time) parts.time = time;
        else if (date && !parts.date) parts.date = date;
        else if (offsetMinutes(word) !== null && !parts.zone) parts.zone = word;
        else return null;
    }
    const { day, time, date } = parts;
    if ((day === undefined && !time && !date) || (day !== undefined && date)) return null;
    return parts;
}

/** The whole text as a moment. A clock time or a date without a year that already passed means the next one. */
export function parseTime(input: string, { now, zone: ownZone, dateOrder }: Clock): ReadTime {
    const text = input.trim().toLowerCase();
    if (!text || text === "now") return { ms: now };

    const tag = /^<t:(-?\d{1,13})(?::[tdfr])?>$/.exec(text);
    if (tag) return inRange(Number(tag[1]) * SECOND);

    const amount = /^(?:in\s+|([+-])\s*)?(\d.*)$/s.exec(text);
    const duration = amount ? readDuration(amount[2] ?? "") : null;
    if (duration !== null) return inRange(now + (amount?.[1] === "-" ? -duration : duration));

    const parts = readParts(text, dateOrder);
    if (!parts) return null;
    const { day, time, date } = parts;
    if (!time && !date) return { ms: now + (day ?? 0) * DAY };
    const zone = parts.zone ?? ownZone;
    if (!zone) return "zone";

    const local = new Date(now + offsetAt(zone, now));
    const [h, m, s] = time ?? [local.getUTCHours(), local.getUTCMinutes(), local.getUTCSeconds()];
    const at = (y: number, month: number, d: number) => Date.UTC(y, month, d, h, m, s);

    if (date) {
        // 31/2 would roll over to March.
        const on = (year: number) => {
            const wall = at(year, date.month - 1, date.day);
            const real = new Date(wall);
            return real.getUTCFullYear() === year && real.getUTCMonth() === date.month - 1 && real.getUTCDate() === date.day
                ? toMoment(wall, zone)
                : null;
        };
        const year = date.year ?? local.getUTCFullYear();
        let ms = on(year);
        if (!date.year && (ms === null || ms < now - SECOND)) ms = on(year + 1) ?? ms;
        return ms === null ? null : { ms };
    }

    const on = (plus: number) => toMoment(at(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + plus), zone);
    const ms = on(day ?? 0);
    return { ms: day === undefined && ms <= now ? on(1) : ms };
}

/** Enough for "on 25/12/2026 at 11:00:00 utc -3" and "in 1 week 2 days 3 hours 4 minutes 5 seconds". */
const MAX_TIME_WORDS = 11;

/** The longest start of the text that is a time, and what is left of it. */
export function splitTime(input: string, clock: Clock): { time: { ms: number } | "zone"; rest: string } | null {
    const text = input.trim();
    const ends = [...text.matchAll(/\S+/g)].slice(0, MAX_TIME_WORDS).map((w) => w.index + w[0].length);
    for (const end of ends.reverse()) {
        const head = text.slice(0, end);
        const time = /^now$/i.test(head) ? null : parseTime(head, clock);
        if (time) return { time, rest: text.slice(end).trim() };
    }
    return null;
}
