import { escapeMarkdown } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { isModuleEnabled, requireSnowflake, UserFacingError } from "@/define";
import { DEFAULT_BADGES } from "@/usermodules/badgetracker/constants/default-badges";
import { restoreDefaultBadges } from "@/usermodules/badgetracker/repository/subscriptions.repository";
import { settings as badgeSettings } from "@/usermodules/badgetracker/settings";

export interface PatchDeps {
    guildName(guildId: string): string | null;
    addBadges(guildId: string): Promise<string[]>;
    isModuleEnabled(guildId: string, module: string): boolean;
}

export const defaultPatchDeps = (client: BotClient): PatchDeps => ({
    guildName: (guildId) => client.guilds.cache.get(guildId)?.name ?? null,
    addBadges: (guildId) => restoreDefaultBadges(guildId, DEFAULT_BADGES, badgeSettings.limits.perGuild),
    isModuleEnabled,
});

export interface Patch {
    name: string;
    title: string;
    description: string;
    /** What `data` is, as the label of its field in the menu. */
    dataLabel: string;
    /** Returns what to answer. */
    apply(data: string, deps: PatchDeps): Promise<string>;
}

export const PATCHES: readonly Patch[] = [
    {
        name: "apply_default_badgetracker_badges",
        title: "Default badges",
        description: "Adds the default badges a server is missing in its badge tracker.",
        dataLabel: "Server ID",
        async apply(data, deps) {
            const guildId = requireSnowflake(data);
            const guildName = deps.guildName(guildId);
            if (guildName === null) throw new UserFacingError("I'm not in a server with that ID.");

            const name = escapeMarkdown(guildName);
            const added = await deps.addBadges(guildId);
            const lines =
                added.length > 0
                    ? [`Added to **${name}**:`, ...added.map((badge) => `- ${badge}`)]
                    : [`Nothing to add: **${name}** already tracks the default badges, or its list is full.`];
            if (!deps.isModuleEnabled(guildId, "badge-tracker")) {
                lines.push("The Badge tracker is off there. An administrator can turn it on in `/modules`.");
            }
            return lines.join("\n");
        },
    },
];

/** A prefix command doesn't check the choices or the required options, so both are checked here. */
export async function applyPatch(name: string, data: string | null, deps: PatchDeps): Promise<string> {
    const patch = PATCHES.find((p) => p.name === name);
    if (!patch) throw new UserFacingError("There's no patch with that name. Use `/patch` without options to see them all.");
    if (!data?.trim()) throw new UserFacingError(`This patch also needs: ${patch.dataLabel}.`);
    return patch.apply(data, deps);
}
