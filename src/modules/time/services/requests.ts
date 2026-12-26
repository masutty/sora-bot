/** What `/time` and `/remindme` do, for the commands and for the time zone form that can come in between. */
import type { Client } from "discord.js";
import { UserFacingError } from "@/define";
import { tidy } from "@/utils/text";
import { getPreferences } from "../repository/preferences.repository";
import { addReminder } from "../repository/reminders.repository";
import { settings } from "../settings";
import type { DateOrder, Preferences } from "../types";
import { checkDm, type DmAccess } from "./dm-check";
import { type Clock, parseTime, splitTime } from "./parse-time";

export type Request = { kind: "time"; text: string } | { kind: "remind"; when: string; what: string; link: string | null };

export type Answer = { kind: "time"; ms: number; prefs: Preferences } | { kind: "remind"; id: number; at: Date };

export interface RequestDeps {
    now(): number;
    getPreferences: typeof getPreferences;
    addReminder: typeof addReminder;
    checkDm: typeof checkDm;
}

const realDeps: RequestDeps = { now: Date.now, getPreferences, addReminder, checkDm };

const examples = (order: DateOrder) => `Try \`4h 10m\`, \`tomorrow 11:00\` or \`${order === "dm" ? "25/12" : "12/25"} 18:00\`.`;

const NO_DM: Record<Exclude<DmAccess, "open">, string> = {
    closed: "I can't DM you, so I didn't set the reminder.\nAllow direct messages in the privacy settings of a server we share, and try again.",
    "no-server": "I can't DM you because we share no server, so I didn't set the reminder.\nJoin a server I'm in, and try again.",
};

/** Reads the request. Quick: a form or a defer still has to follow. "zone" when the person's time zone is needed first. */
export async function readRequest(
    request: Request,
    userId: string,
    deps = realDeps,
): Promise<"zone" | ((client: Client) => Promise<Answer>)> {
    const prefs = await deps.getPreferences(userId);
    const clock: Clock = { now: deps.now(), zone: prefs.zone, dateOrder: prefs.dateOrder };

    if (request.kind === "time") {
        const time = parseTime(request.text, clock);
        if (!time) throw new UserFacingError(`I couldn't read that time. ${examples(prefs.dateOrder)}`);
        return time === "zone" ? time : async () => ({ kind: "time", ms: time.ms, prefs });
    }

    const found = splitTime(request.when, clock);
    if (!found) throw new UserFacingError(`I couldn't find a time in that. ${examples(prefs.dateOrder)}`);
    if (found.time === "zone") return "zone";
    const { ms } = found.time;
    const content = tidy([found.rest, request.what].filter(Boolean).join(" "));
    if (ms <= clock.now) throw new UserFacingError("That time has already passed.");
    if (ms > clock.now + settings.maxDaysAhead * 86_400_000) throw new UserFacingError("Reminders can be up to 1 year away.");
    if (content.length > settings.maxText)
        throw new UserFacingError(`That text is too long. Keep it under ${settings.maxText} characters.`);

    return async (client) => {
        const access = await deps.checkDm(client, userId);
        if (access !== "open") throw new UserFacingError(NO_DM[access]);
        const at = new Date(ms);
        const id = await deps.addReminder({ userId, content, link: request.link, at });
        if (id === null) throw new UserFacingError(`You already have ${settings.maxReminders} reminders. Cancel one first.`);
        return { kind: "remind", id, at };
    };
}

/** Requests that wait for the time zone form, one per person. After a restart the person sends the command again. */
const waiting = new Map<string, { request: Request; until: number }>();

export function holdRequest(userId: string, request: Request): void {
    const now = Date.now();
    for (const [id, held] of waiting) if (held.until <= now) waiting.delete(id);
    waiting.set(userId, { request, until: now + settings.zoneWaitMs });
}

export function takeRequest(userId: string): Request | null {
    const held = waiting.get(userId);
    waiting.delete(userId);
    return held && held.until > Date.now() ? held.request : null;
}
