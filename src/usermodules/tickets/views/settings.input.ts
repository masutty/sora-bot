import { settings } from "../settings";
import type { Question } from "../types";

export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

const CUSTOM_EMOJI = /^<a?:\w{2,32}:\d{17,20}>$/;
const PICTO = String.raw`\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?`;
const UNICODE_EMOJI = new RegExp(String.raw`^(?:${PICTO}(?:\u200D${PICTO})*|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3)$`, "u");

export const NAME_MAX = 80;
export const DESCRIPTION_MAX = 100;
export const WELCOME_MAX = 1000;

/** A single emoji (unicode or custom); empty clears it. */
export function parseEmoji(raw: string): Parsed<string | null> {
    const value = raw.trim();
    if (value === "") return { ok: true, value: null };
    if (CUSTOM_EMOJI.test(value) || UNICODE_EMOJI.test(value)) return { ok: true, value };
    return { ok: false, reason: "Enter one emoji, like 🛠️ or a server emoji." };
}

/** `#5865f2`, `5865f2` or `#58f`; empty clears it. Returns the color as a number. */
export function parseColor(raw: string): Parsed<number | null> {
    const value = raw.trim().replace(/^#/, "");
    if (value === "") return { ok: true, value: null };
    const full = /^[0-9a-f]{3}$/i.test(value) ? [...value].map((ch) => ch + ch).join("") : value;
    if (!/^[0-9a-f]{6}$/i.test(full)) return { ok: false, reason: "Enter a color like #5865F2." };
    return { ok: true, value: Number.parseInt(full, 16) };
}

export const colorLabel = (color: number | null): string =>
    color === null ? "Default" : `#${color.toString(16).padStart(6, "0").toUpperCase()}`;

export interface TypeDetails {
    name: string;
    emoji: string | null;
    description: string | null;
    color: number | null;
}

/** Validates the type details modal. */
export function parseTypeDetails(values: Record<string, string>): Parsed<TypeDetails> {
    const name = (values.name ?? "").trim();
    if (name === "") return { ok: false, reason: "Enter a name for the type." };
    if (name.length > NAME_MAX) return { ok: false, reason: `The name can have up to ${NAME_MAX} characters.` };
    const description = (values.description ?? "").trim();
    if (description.length > DESCRIPTION_MAX) return { ok: false, reason: `The description can have up to ${DESCRIPTION_MAX} characters.` };
    const emoji = parseEmoji(values.emoji ?? "");
    if (!emoji.ok) return emoji;
    const color = parseColor(values.color ?? "");
    if (!color.ok) return color;
    return { ok: true, value: { name, emoji: emoji.value, description: description || null, color: color.value } };
}

/** Validates the question text modal; the answer style and Required flag stay as they are. */
export function parseQuestionText(values: Record<string, string>): Parsed<Pick<Question, "label" | "placeholder">> {
    const label = (values.label ?? "").trim();
    if (label === "") return { ok: false, reason: "Enter the question." };
    if (label.length > settings.limits.inputLabel) {
        return { ok: false, reason: `A question can have up to ${settings.limits.inputLabel} characters.` };
    }
    const placeholder = (values.placeholder ?? "").trim();
    if (placeholder.length > settings.limits.placeholder) {
        return { ok: false, reason: `A placeholder can have up to ${settings.limits.placeholder} characters.` };
    }
    return { ok: true, value: placeholder ? { label, placeholder } : { label } };
}

/** Whole number from 1 to the cap. */
export function parseMaxOpen(raw: string): Parsed<number> {
    const n = Number(raw.trim());
    if (!Number.isInteger(n) || n < 1 || n > settings.maxOpenPerUserCap) {
        return { ok: false, reason: `Enter a whole number from 1 to ${settings.maxOpenPerUserCap}.` };
    }
    return { ok: true, value: n };
}

export function parseWelcome(raw: string): Parsed<string | null> {
    const value = raw.trim();
    if (value.length > WELCOME_MAX) return { ok: false, reason: `The message can have up to ${WELCOME_MAX} characters.` };
    return { ok: true, value: value || null };
}

/** `name` with " copy" added, cut to fit the name limit. */
export const copyName = (name: string): string => `${name.slice(0, NAME_MAX - 5)} copy`;
