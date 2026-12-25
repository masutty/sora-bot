import type { BotClient } from "@/core/bot-client";
import { slashSync } from "@/core/command/slash-sync";
import { setModuleEnabled } from "@/core/modules/module-settings";
import { isModuleEnabled } from "@/define";
import { moduleRows, modulesView } from "./modules.view";

/** The `/modules` menu of one server. Who may open it is up to the caller. */
export function modulesFor(client: BotClient, guildId: string) {
    return modulesView(moduleRows(client.cogs.values()), {
        isEnabled: (module) => isModuleEnabled(guildId, module),
        async setEnabled(module, enabled) {
            await setModuleEnabled(guildId, module, enabled);
            slashSync(client).requestSync(guildId);
        },
    });
}
