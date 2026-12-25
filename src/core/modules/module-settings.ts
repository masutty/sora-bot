import { getAllGuildModules, saveGuildModule } from "@/database/guild-modules.repository";
import { Logger } from "@/utils/logging";
import { cacheModule, setCachedModules } from "./module-state";

const logger = new Logger("core.modules");

/** Fills the module state from the database - at boot, before any command can run. */
export async function loadGuildModules(): Promise<void> {
    const rows = await getAllGuildModules();
    setCachedModules(rows);
    logger.info(`Loaded ${rows.length} module choice(s).`);
}

/** Saves the choice first: a failed write must not leave the bot acting on it. */
export async function setModuleEnabled(guildId: string, module: string, enabled: boolean): Promise<void> {
    await saveGuildModule(guildId, module, enabled);
    cacheModule(guildId, module, enabled);
}
