import { plainName } from "@/utils/text";
import type { Person, ServerInfo } from "../types";

export const VARIABLES = ["{user}", "{username}", "{userid}", "{userdisplay}", "{server}", "{membercount}"] as const;

// An explicit list: a generic `\{(\w+)\}` with an object lookup would answer `{constructor}`.
const PATTERN = /\{(user|username|userid|userdisplay|server|membercount)\}/g;

/** One pass with a function, so a name holding "{server}" or "$&" stays as it is. */
export function expand(template: string, person: Person, server: ServerInfo): string {
    return template.replace(PATTERN, (_, variable: string) => {
        switch (variable) {
            case "user":
                return `<@${person.id}>`;
            case "username":
                return plainName(person.username);
            case "userid":
                return person.id;
            case "userdisplay":
                return plainName(person.displayName);
            case "server":
                return plainName(server.name);
            default:
                return String(server.memberCount);
        }
    });
}

/** Cuts at `max` with "…", keeping line breaks and never half an emoji. */
export function truncate(text: string, max: number): string {
    if (text.length <= max) return text;
    return `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}
