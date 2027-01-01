/** How an unset channel, category or role reads, everywhere. */
export const NOT_SET = "Not set";

/** Room the warnings of one screen may take of the message's 4000 characters. */
const MAX_WARNING_CHARS = 1200;
const MAX_WARNINGS = 5;
/** Roles named on a summary line before "and N more". */
const MAX_NAMED_ROLES = 3;

/** One line per warning, cut so a server with many types still fits in a message. */
export function warningLines(warnings: readonly string[]): string {
    const shown: string[] = [];
    let length = 0;
    for (const warning of warnings.slice(0, MAX_WARNINGS)) {
        const line = warning.length > MAX_WARNING_CHARS ? `${warning.slice(0, MAX_WARNING_CHARS - 1)}…` : warning;
        if (shown.length > 0 && length + line.length > MAX_WARNING_CHARS) break;
        shown.push(`⚠️ ${line}`);
        length += line.length;
    }
    const more = warnings.length - shown.length;
    if (more > 0) shown.push(`And ${more} more.`);
    return shown.join("\n");
}

export function shortRoles(ids: readonly string[]): string {
    if (ids.length === 0) return NOT_SET;
    const more = ids.length - MAX_NAMED_ROLES;
    const named = ids
        .slice(0, MAX_NAMED_ROLES)
        .map((id) => `<@&${id}>`)
        .join(" ");
    return more > 0 ? `${named} and ${more} more` : named;
}
