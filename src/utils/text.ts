/** Text a member typed, made safe to show: it can't look like the bot's own text or pass Discord's size limit. */

/** Trims it and keeps at most one empty line in a row, so a text of line breaks stays short. Invisible characters alone are empty. */
export const tidy = (text: string) =>
    (/[^\s\p{C}]/u.test(text) ? text : "")
        .replaceAll("\0", "")
        .replace(/\r\n?/g, "\n")
        .replace(/[^\S\n]+$/gm, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

export const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** Links show where they go, and a line can't become a heading, subtext or a quote. */
export const safe = (text: string) => text.replace(/\]\(/g, "]\\(").replace(/^(\s*)(#{1,3}\s|-#\s|>)/gm, "$1\\$2");

/** `max` is what Discord counts: the text with its escapes and quote marks. */
export const quote = (text: string, max: number) => clip(safe(text).replace(/^/gm, "> "), max);

/** A name that can't change the text around it. */
export const plainName = (name: string) => name.replace(/[\\*_~|`<>[\]()#]/g, "\\$&");

/** The id in a customId. Anything a database id can't be is null. */
export const parseId = (value: string | undefined) => (/^[1-9]\d{0,8}$/.test(value ?? "") ? Number(value) : null);
