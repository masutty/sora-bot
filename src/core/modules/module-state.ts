/**
 * Which modules are on in each server, in memory, so the gates never hit the database on a message
 * or a click. Filled at boot (`loadGuildModules`), kept in sync by `setModuleEnabled`. This file is
 * in the hot-reload keep-alive list (cog-loader.ts), so keep it free of runtime imports.
 */
import type { CogToggle, CommandDefinition } from "../../types";

/** Cog name -> its toggle. A cog without one is always on. */
const toggles = new Map<string, CogToggle>();
/** Server -> the modules it switched, and to what. No entry means the cog's default. */
const choices = new Map<string, Map<string, boolean>>();

/** Cogs the bot owner switches for the whole bot. A cog without that switch has no entry. */
const botWide = new Map<string, boolean>();

/** `undefined` when the cog unloads. Run a slash sync after a change: it decides which commands are listed. */
export function setBotWideSwitch(module: string, on: boolean | undefined): void {
    if (on === undefined) botWide.delete(module);
    else botWide.set(module, on);
}

/** Loaded and on. For a cog without the switch it is always false. */
export const isOnBotWide = (module: string): boolean => botWide.get(module) === true;
export const isOffBotWide = (module: string | undefined): boolean => module !== undefined && botWide.get(module) === false;

export interface GuildModuleRow {
    guild_id: string;
    module: string;
    enabled: boolean;
}

/** Called when a cog loads, so a toggle added, changed or removed in a hot reload takes effect. */
export function registerToggle(module: string, toggle: CogToggle | undefined): void {
    if (toggle) toggles.set(module, toggle);
    else toggles.delete(module);
}

export function setCachedModules(rows: GuildModuleRow[]): void {
    choices.clear();
    for (const row of rows) cacheModule(row.guild_id, row.module, row.enabled);
}

export function cacheModule(guildId: string, module: string, enabled: boolean): void {
    const guild = choices.get(guildId) ?? new Map<string, boolean>();
    guild.set(module, enabled);
    choices.set(guildId, guild);
}

export function isToggleable(module: string): boolean {
    return toggles.has(module);
}

/** Outside a server (`null`) every module is on: a DM has no switch. */
export function isModuleEnabled(guildId: string | null, module: string): boolean {
    const toggle = toggles.get(module);
    if (!toggle || guildId === null) return true;
    return choices.get(guildId)?.get(module) ?? toggle.default;
}

/** Whether the module's events and buttons work here: it is on, or being off only hides its commands. */
export function isModuleRunning(guildId: string | null, module: string): boolean {
    return toggles.get(module)?.keepsRunning === true || isModuleEnabled(guildId, module);
}

/** Bot owners' commands ignore the switch: they manage the bot, not the server. */
export function isCommandEnabled(cmd: Pick<CommandDefinition, "cog" | "botOwnerOnly">, guildId: string | null): boolean {
    if (isOffBotWide(cmd.cog)) return false;
    return !cmd.cog || cmd.botOwnerOnly === true || isModuleEnabled(guildId, cmd.cog);
}
