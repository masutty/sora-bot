import dotenv from "dotenv";

dotenv.config({
    path: process.env.NODE_ENV === "production" ? ".env" : ".env.local",
});

import { Events } from "discord.js";
import { config } from "./config";
import { BotClient } from "./core/bot-client";
import { loadCogs } from "./core/cog-loader";
import { registerCommandHandlers } from "./core/command/command-handler";
import { slashSync } from "./core/command/slash-sync";
import { loadBotBans } from "./core/moderation/bot-ban";
import { loadGuildModules } from "./core/modules/module-settings";
import { closePool } from "./database/connection";
import { migrate } from "./database/migrate";
import { Logger } from "./utils/logging";

const logger = new Logger("core.bootstrap");
let stopCogs: () => Promise<void> = async () => {};

async function bootstrap(): Promise<void> {
    logger.info("Starting...");

    await migrate();
    await loadBotBans();
    await loadGuildModules();

    const client = new BotClient();

    const { stop, failures } = await loadCogs(client);
    stopCogs = stop;
    if (failures.length) {
        logger.warn(`${failures.length} cog(s) failed to load: ${failures.map((f) => f.cog).join(", ")}`);
    }

    registerCommandHandlers(client);

    await client.login(config.discord.token);

    client.once(Events.ClientReady, async () => {
        await slashSync(client)
            .syncAll()
            .catch((err) => {
                logger.error(err instanceof Error ? err : new Error(String(err)));
            });

        logger.info(`Bot ready. ${client.commands.size} commands loaded.`);
    });
}

async function shutdown(signal: string): Promise<void> {
    logger.info(`Signal ${signal} received. Stopping...`);
    await stopCogs();
    await closePool();
    process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (err) => {
    logger.error(err instanceof Error ? err : new Error(String(err)));
});

bootstrap().catch((err) => {
    logger.error(err instanceof Error ? err : new Error(String(err)));
    process.exit(1);
});
