/**
 * Slash registration. Commands of always-on cogs are global; each server gets the commands of the
 * modules it has on, owner ones included, so a module that is off leaves nothing in its `/` list.
 */
import { createHash } from "node:crypto";
import { ApplicationIntegrationType, InteractionContextType, REST, Routes } from "discord.js";
import { config } from "@/config";
import { getSlashHashes, saveSlashHash } from "@/database/guild-modules.repository";
import type { CommandDefinition } from "@/types";
import { Logger } from "@/utils/logging";
import type { BotClient } from "../bot-client";
import { isModuleEnabled, isOffBotWide, isToggleable } from "../modules/module-state";
import { buildSlashJson } from "./command-dispatch";

const logger = new Logger("core.slashcommands");

export type SlashBody = NonNullable<ReturnType<typeof buildSlashJson>>;

const perServer = (cmd: CommandDefinition) => cmd.cog !== undefined && isToggleable(cmd.cog);
/** Not `isCommandEnabled`: an owner command still runs where its module is off, but isn't listed there. */
const isListed = (cmd: CommandDefinition, guildId: string) => !isOffBotWide(cmd.cog) && (!cmd.cog || isModuleEnabled(guildId, cmd.cog));

/** Server commands don't exist in DMs, so a module command that works there also gets a DM-only global copy. */
export function globalBodies(commands: CommandDefinition[]): SlashBody[] {
    return commands.flatMap((cmd) => {
        if (isOffBotWide(cmd.cog) || (perServer(cmd) && cmd.guildOnly)) return [];
        const json = buildSlashJson(cmd);
        if (!json) return [];
        if (cmd.userInstall && !perServer(cmd)) return [json];
        // Said out loud: without it, an app with "User Install" on offers every command to accounts too.
        const body = { ...json, integration_types: [ApplicationIntegrationType.GuildInstall] };
        return [perServer(cmd) ? { ...body, contexts: [InteractionContextType.BotDM] } : body];
    });
}

function forServer(commands: CommandDefinition[], guildId: string): SlashBody[] {
    return commands.flatMap((cmd) => {
        const json = buildSlashJson(cmd);
        if (!json) return [];
        // Discord accepts these two on global commands only.
        const { contexts: _contexts, integration_types: _installs, ...body } = json;
        // Discord would hide it from the server's staff roles; the guard refuses everyone else.
        if (cmd.staff?.openIn(guildId)) delete body.default_member_permissions;
        return [body as SlashBody];
    });
}

export function guildBodies(commands: CommandDefinition[], guildId: string): SlashBody[] {
    return forServer(
        commands.filter((cmd) => perServer(cmd) && isListed(cmd, guildId)),
        guildId,
    );
}

/** Everything the development server shows, but the commands people add to their account: those only exist globally. */
export function devBodies(commands: CommandDefinition[], guildId: string): SlashBody[] {
    return forServer(
        commands.filter((cmd) => isListed(cmd, guildId) && !cmd.userInstall),
        guildId,
    );
}

export interface SlashSyncDeps {
    commands(): CommandDefinition[];
    guildIds(): string[];
    /** Development: the only server that gets commands. */
    devGuildId: string | undefined;
    putGlobal(body: SlashBody[]): Promise<void>;
    /** Development: adds or updates these, and leaves the other global commands alone. */
    addGlobal(body: SlashBody[]): Promise<void>;
    putGuild(guildId: string, body: SlashBody[]): Promise<void>;
    loadHashes(): Promise<Map<string, string>>;
    saveHash(guildId: string, hash: string): Promise<void>;
    after(ms: number, fn: () => void): void;
}

export interface SlashSync {
    /** Every server, then the global set. Resolves with the servers that failed. */
    syncAll(opts?: { force?: boolean }): Promise<string[]>;
    /** One server, now, even if nothing changed. */
    syncGuild(guildId: string): Promise<void>;
    /** One server, soon: calls close together become one sync. */
    requestSync(guildId: string): void;
}

const MERGE_MS = 1_500;
/** Discord's daily limit on new commands can ask for hours. Waiting that long would hold up every other server. */
const MAX_RATE_LIMIT_WAIT_MS = 60_000;

export const tooLongToWait = (limit: { retryAfter: number }) => limit.retryAfter > MAX_RATE_LIMIT_WAIT_MS;

export function createSlashSync(deps: SlashSyncDeps): SlashSync {
    /** The last sync of each server, so two never overlap and the newest state is sent last. */
    const queues = new Map<string, Promise<void>>();
    const waiting = new Set<string>();

    function push(guildId: string, knownHash?: string): Promise<void> {
        if (deps.devGuildId && guildId !== deps.devGuildId) return Promise.resolve();
        const run = (queues.get(guildId) ?? Promise.resolve()).then(async () => {
            // Built here, not when queued: the switches may have changed while it waited.
            const body = deps.devGuildId ? devBodies(deps.commands(), guildId) : guildBodies(deps.commands(), guildId);
            const hash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
            if (hash === knownHash) return;
            await deps.putGuild(guildId, body);
            await deps.saveHash(guildId, hash);
            logger.info(`${body.length} commands registered in guild ${guildId}.`);
        });
        const settled = run
            .catch(() => {})
            .finally(() => {
                if (queues.get(guildId) === settled) queues.delete(guildId);
            });
        queues.set(guildId, settled);
        return run;
    }

    const logFailure = (guildId: string, err: unknown) =>
        logger.error(err instanceof Error ? err : new Error(String(err)), { guildId, phase: "slash sync" });

    return {
        async syncAll({ force = false } = {}) {
            const hashes = force ? new Map<string, string>() : await deps.loadHashes();
            const failed: string[] = [];
            for (const guildId of deps.devGuildId ? [deps.devGuildId] : deps.guildIds()) {
                try {
                    await push(guildId, hashes.get(guildId));
                } catch (err) {
                    failed.push(guildId);
                    logFailure(guildId, err);
                }
            }
            // Last, so a command that moves from global to per server is never missing in between.
            if (deps.devGuildId) {
                await deps.addGlobal(globalBodies(deps.commands().filter((cmd) => cmd.userInstall)));
            } else {
                const body = globalBodies(deps.commands());
                await deps.putGlobal(body);
                logger.info(`${body.length} commands registered globally.`);
            }
            return failed;
        },

        syncGuild: (guildId) => push(guildId),

        requestSync(guildId) {
            if (waiting.has(guildId)) return;
            waiting.add(guildId);
            deps.after(MERGE_MS, () => {
                waiting.delete(guildId);
                void push(guildId).catch((err) => logFailure(guildId, err));
            });
        },
    };
}

let shared: SlashSync | null = null;

/** The one sync of this process, so every caller shares its per-server queues. */
export function slashSync(client: BotClient): SlashSync {
    if (!shared) {
        const rest = new REST({ rejectOnRateLimit: tooLongToWait }).setToken(config.discord.token);
        const { clientId } = config.discord;
        shared = createSlashSync({
            commands: () => client.commands.getAll(),
            guildIds: () => [...client.guilds.cache.keys()],
            devGuildId: config.bot.env === "development" ? process.env.DEV_GUILD_ID || undefined : undefined,
            putGlobal: async (body) => void (await rest.put(Routes.applicationCommands(clientId), { body })),
            addGlobal: async (body) => {
                for (const one of body) await rest.post(Routes.applicationCommands(clientId), { body: one });
            },
            putGuild: async (guildId, body) => void (await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body })),
            loadHashes: getSlashHashes,
            saveHash: saveSlashHash,
            after: (ms, fn) => void setTimeout(fn, ms),
        });
    }
    return shared;
}
