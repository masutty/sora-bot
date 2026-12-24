import { slashSync } from "@/core/command/slash-sync";
import { defineCog } from "@/define";
import { Logger } from "@/utils/logging";
import _echo from "./commands/echo.command";
import _help from "./commands/help.command";
// import echoCommand from "./commands/echo.command";
import _modules from "./commands/modules.command";
import _ping from "./commands/ping.command";
import _search from "./commands/search.command";
import _setprefix from "./commands/setprefix.command";

const logger = new Logger("core");

export default defineCog({
    name: "core",
    title: "General",
    description: "Built-in bot commands",
    authors: [{ name: "masutty", id: 188851299255713792n }],
    // commands: [pingCommand, helpCommand, echoCommand, setprefixCommand],
    commands: [_help, _search, _setprefix, _modules, _ping, _echo],

    events: {
        async guildCreate(client, guild) {
            await slashSync(client)
                .syncGuild(guild.id)
                .catch((err) => logger.error(err instanceof Error ? err : new Error(String(err)), { guildId: guild.id }));
        },
    },
});
