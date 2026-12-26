/** Time zones: IANA names, found by city, or a fixed offset such as `UTC-3`. */

const OFFSET = /^(?:utc|gmt)(?:([+-])(\d{1,2})(?::?([0-5]\d))?)?$/i;
const MAX_OFFSET_MINUTES = 14 * 60;

/** `UTC-3` in minutes. Null for anything else. */
export function offsetMinutes(text: string): number | null {
    const m = OFFSET.exec(text);
    if (!m) return null;
    const minutes = (Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * (m[1] === "-" ? -1 : 1);
    return Math.abs(minutes) <= MAX_OFFSET_MINUTES ? minutes : null;
}

/** São Paulo, sao_paulo and SAO PAULO are the same place. */
const plain = (text: string) =>
    text
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[\s_]+/g, " ")
        .trim();

export const cityOf = (zone: string) => (zone.split("/").at(-1) ?? zone).replaceAll("_", " ");

let byName: Map<string, string> | undefined;
function zonesByName(): Map<string, string> {
    if (!byName) {
        byName = new Map();
        for (const zone of Intl.supportedValuesOf("timeZone")) {
            byName.set(plain(zone), zone);
            const city = plain(cityOf(zone));
            if (!byName.has(city)) byName.set(city, zone);
        }
    }
    return byName;
}

/** Cities that changed their name: the list above can have only the old one. */
const RENAMED = new Map(
    Object.entries({
        kolkata: "Asia/Kolkata",
        kyiv: "Europe/Kyiv",
        "ho chi minh": "Asia/Ho_Chi_Minh",
        "ho chi minh city": "Asia/Ho_Chi_Minh",
        kathmandu: "Asia/Kathmandu",
        yangon: "Asia/Yangon",
        nuuk: "America/Nuuk",
    }),
);

/** A full name such as `Asia/Kolkata`, which works even when the list has only the old one. */
function knownName(name: string): string | null {
    if (!/^[a-z]+(?:\/[a-z_+-]+)+$/i.test(name)) return null;
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: name });
        return name;
    } catch {
        return null;
    }
}

/** What someone typed as their time zone, or null. */
export function readZone(text: string): string | null {
    const typed = text.replace(/\s/g, "");
    // "-3" can only be an offset here.
    const offset = /^[+-]/.test(typed) ? `UTC${typed}` : typed;
    if (offsetMinutes(offset) !== null) return offset.toUpperCase();
    const name = plain(text);
    return zonesByName().get(name) ?? RENAMED.get(name) ?? knownName(text.trim().replace(/\s+/g, "_"));
}

/** How far `zone` is from UTC at that moment, in ms. */
export function offsetAt(zone: string, ms: number): number {
    const fixed = offsetMinutes(zone);
    if (fixed !== null) return fixed * 60_000;
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
    }).formatToParts(ms);
    const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
    return wall - Math.floor(ms / 1000) * 1000;
}

/** The moment a clock in `zone` shows `wall`, a time written as if it were UTC. Twice, for days when the clock changes. */
export function toMoment(wall: number, zone: string): number {
    return wall - offsetAt(zone, wall - offsetAt(zone, wall));
}
