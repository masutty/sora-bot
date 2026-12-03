import { settings } from "../settings";
import { ModerationError, type WarnTemplate } from "../types";

/** The template a warn reason names: its number (`2` or `#2`) or its name, case ignored. */
export function findTemplate(templates: WarnTemplate[], ref: string): WarnTemplate | null {
    const text = ref.trim().toLowerCase();
    const number = /^#?(\d+)$/.exec(text)?.[1];
    if (number) return templates.find((t) => t.number === Number(number)) ?? null;
    return templates.find((t) => t.name.toLowerCase() === text) ?? null;
}

/** A template ready to save; refuses a bad name or text with the reason. `number` is the one being edited, if any. */
export function checkTemplate(
    templates: WarnTemplate[],
    input: { number: number | null; name: string; text: string },
): { number: number | null; name: string; text: string } {
    const name = input.name.trim();
    const text = input.text.trim();
    if (!name || name.length > settings.maxTemplateName || /\s/.test(name)) {
        throw new ModerationError(`A template name is one word of ${settings.maxTemplateName} characters at most.`);
    }
    if (/^#?\d+$/.test(name)) throw new ModerationError("A template name can't be a number: numbers pick templates by number.");
    if (!text) throw new ModerationError("A template needs a text.");
    if (text.length > settings.maxReason) throw new ModerationError(`A template text is ${settings.maxReason} characters at most.`);
    const clash = templates.find((t) => t.name.toLowerCase() === name.toLowerCase() && t.number !== input.number);
    if (clash) throw new ModerationError(`There is already a template named \`${clash.name}\`.`);
    if (input.number === null && templates.length >= settings.maxTemplates) {
        throw new ModerationError(`A server has ${settings.maxTemplates} templates at most.`);
    }
    return { number: input.number, name, text };
}

/** `` `1` spam: 1x Spamming `` - one template in a list. */
export const templateLine = (t: WarnTemplate): string => `\`${t.number}\` **${t.name}:** ${t.text}`;
