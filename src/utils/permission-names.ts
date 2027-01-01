import { PermissionFlagsBits } from "discord.js";

/** Where Discord's app names a permission differently from its flag. */
const RENAMED: Record<string, string> = {
    ManageGuild: "Manage Server",
    ModerateMembers: "Timeout Members",
    MentionEveryone: "Mention @everyone",
};

const NAMES = new Map<bigint, string>(
    Object.entries(PermissionFlagsBits).map(([key, bit]) => [bit, RENAMED[key] ?? key.replace(/([a-z0-9])([A-Z])/g, "$1 $2")]),
);

/** A permission bit as Discord's app shows it, e.g. "Manage Channels". */
export function permissionName(bit: bigint): string {
    return NAMES.get(bit) ?? `permission ${bit}`;
}

/** Every bit set in `bits`, by name. */
export function permissionNames(bits: bigint): string[] {
    return [...NAMES].filter(([bit]) => (bits & bit) === bit).map(([, name]) => name);
}

/** "A", "A and B", "A, B and C". */
export function listAnd(items: string[]): string {
    return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The refusal for someone without a permission: "You need **Manage Server** to use this menu." */
export function youNeed(bits: bigint, to: string): string {
    return `You need ${listAnd(permissionNames(bits).map((name) => `**${name}**`))} to ${to}.`;
}
