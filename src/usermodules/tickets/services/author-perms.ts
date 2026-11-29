import { PermissionFlagsBits } from "discord.js";
import { settings } from "../settings";
import type { AuthorPerms } from "../types";

const FLAG_BITS: Record<keyof AuthorPerms, bigint[]> = {
    attachFiles: [PermissionFlagsBits.AttachFiles],
    embedLinks: [PermissionFlagsBits.EmbedLinks],
    addReactions: [PermissionFlagsBits.AddReactions],
    externalEmojis: [PermissionFlagsBits.UseExternalEmojis, PermissionFlagsBits.UseExternalStickers],
    voiceMessages: [PermissionFlagsBits.SendVoiceMessages],
    appCommands: [PermissionFlagsBits.UseApplicationCommands],
    mentionEveryone: [PermissionFlagsBits.MentionEveryone],
};

/** Bits every ticket member gets regardless of the author flags. */
export const BASE_ALLOW: bigint[] = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,
];

export const AUTHOR_PERM_KEYS = Object.keys(FLAG_BITS) as Array<keyof AuthorPerms>;

/** Layers overrides over the defaults; later layers win, unknown or non-boolean values are ignored. */
export function mergeAuthorPerms(...layers: Array<Partial<AuthorPerms> | null | undefined>): AuthorPerms {
    const merged: AuthorPerms = { ...settings.authorPerms };
    for (const layer of layers) {
        if (!layer) continue;
        for (const key of AUTHOR_PERM_KEYS) {
            const value = layer[key];
            if (typeof value === "boolean") merged[key] = value;
        }
    }
    return merged;
}

/** Overwrite bits for a ticket member: base bits always allowed, each flag allowed when on and explicitly denied when off. */
export function authorOverwriteBits(perms: AuthorPerms): { allow: bigint[]; deny: bigint[] } {
    const allow = [...BASE_ALLOW];
    const deny: bigint[] = [];
    for (const key of AUTHOR_PERM_KEYS) (perms[key] ? allow : deny).push(...FLAG_BITS[key]);
    return { allow, deny };
}
