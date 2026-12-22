import { settings } from "../settings";
import { TempVcError } from "../types";

export interface NameVars {
    userName: string;
    userDisplay: string;
    userId: string;
    number: number;
}

const LINK = /https?:\/\/|www\.|discord(?:app)?\.(?:gg|com\/invite)/i;

export function hasLink(text: string): boolean {
    return LINK.test(text);
}

/** Cuts to Discord's channel name length without leaving half an emoji at the end. */
function cutName(text: string): string {
    return text.slice(0, settings.maxName).replace(/[\uD800-\uDBFF]$/, "");
}

/** `{variable}`, or `{number+N}` for servers whose first rooms are permanent channels. */
const VARIABLE = /\{\s*(?:(\w+)|number\s*\+\s*(\d{1,4}))\s*\}/g;

/** The channel name a template makes. Unknown variables stay as typed; the result is never blank. */
export function fillTemplate(template: string, vars: NameVars, blockLinks: boolean): string {
    const display = blockLinks && hasLink(vars.userDisplay) ? vars.userName : vars.userDisplay;
    const values: Record<string, string> = {
        user_name: vars.userName,
        user_display: display,
        user_id: vars.userId,
        number: String(vars.number),
    };
    // One pass, so a variable typed inside a display name is never filled.
    const filled = template.replace(VARIABLE, (typed, key: string | undefined, add: string | undefined) => {
        if (key === undefined) return String(vars.number + Number(add));
        return Object.hasOwn(values, key) ? (values[key] as string) : typed;
    });
    return cutName(filled.trim()) || vars.userName;
}

/** A name typed by someone, trimmed, or a TempVcError saying what is wrong with it. */
export function checkName(raw: string, blockLinks: boolean): string {
    const name = raw.trim();
    if (!name) throw new TempVcError("Enter a name.");
    if (name.length > settings.maxName)
        throw new TempVcError(`A name can have at most ${settings.maxName} characters, and this one has ${name.length}.`);
    if (blockLinks && hasLink(name)) throw new TempVcError("Names can't have links or server invites.");
    return name;
}

/** The lowest number from 1 that is not in `used`. */
export function lowestFree(used: readonly number[]): number {
    const taken = new Set(used);
    let n = 1;
    while (taken.has(n)) n++;
    return n;
}
