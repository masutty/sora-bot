import { PermissionFlagsBits } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { slashSync } from "@/core/command/slash-sync";
import { setModuleEnabled } from "@/core/modules/module-settings";
import { isModuleEnabled, memberGuard } from "@/define";
import { moduleRows, modulesView } from "./modules.view";

/** The `/modules` menu of one server, for its administrators. */
export function modulesFor(client: BotClient, guildId: string) {
    const guild = client.guilds.cache.get(guildId);
    const view = modulesView(moduleRows(client.cogs.values()), {
        isEnabled: (module) => isModuleEnabled(guildId, module),
        async setEnabled(module, enabled) {
            await setModuleEnabled(guildId, module, enabled);
            slashSync(client).requestSync(guildId);
        },
    });
    return {
        ...view,
        allowed: guild ? memberGuard(guild, PermissionFlagsBits.Administrator) : () => "I can't see this server right now.",
    };
}
