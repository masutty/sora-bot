import "dotenv/config";

function require_env(key: string): string {
    const val = process.env[key];
    if (!val) throw new Error(`Missing required env var: ${key}`);
    return val;
}

export const config = {
    discord: {
        token: require_env("BOT_TOKEN"),
        clientId: require_env("BOT_CLIENT_ID"),
    },
    database: {
        // Discrete fields instead of a hand-built DATABASE_URL - `pg` accepts either, and discrete
        // avoids having to deal with escaping/URL-encoding if the password has a special character.
        host: process.env.POSTGRES_HOST ?? "localhost",
        port: parseInt(process.env.POSTGRES_PORT ?? "5432", 10),
        database: require_env("POSTGRES_DB"),
        user: process.env.POSTGRES_USER ?? "postgres",
        password: require_env("POSTGRES_PASSWORD"),
        // Pool sizing rule of thumb: (cores * 2) + 1
        poolMax: parseInt(process.env.DB_POOL_MAX ?? "10", 10),
        poolIdleTimeout: 30_000,
        /** The server stops a query after this. `withoutStatementTimeout` lifts it for a job known to take longer. */
        statementTimeoutMs: 10_000,
        /** Connections for those jobs, on top of the pool. */
        untimedPoolMax: 2,
        // Independent of NODE_ENV - managed Postgres (Heroku, RDS, Supabase...) usually requires
        // SSL, but a local/self-hosted Postgres (including the bundled docker-compose service)
        // usually doesn't.
        ssl: process.env.DATABASE_SSL === "true",
    },
    bot: {
        defaultPrefix: process.env.DEFAULT_PREFIX ?? "!",
        defaultCommandCategory: "General",

        deferredPrefixCommandMessage: process.env.DEFERRED_PREFIX_COMMAND_MESSAGE ?? "Processing...",

        env: process.env.NODE_ENV ?? "development",

        ownerIds:
            process.env.OWNER_IDS?.split(",")
                .map((id) => id.trim())
                .filter(Boolean) ?? [],

        // FOLDER names (not the cog's `name`) under src/modules or src/usermodules (e.g. "biomehunt") -
        // these cogs are skipped at boot, never even imported. Lets you disable a module without
        // touching its code/config.
        disabledCogDirs:
            process.env.DISABLED_COG_DIRS?.split(",")
                .map((name) => name.trim())
                .filter(Boolean) ?? [],

        // Experimental: lets prefix commands accept an option via `--name`/`--name=value`
        // (CLI-style), in any position, in addition to the normal positional arg (see
        // PrefixArgs). Off by default until validated in real use.
        allowArgsAsFlags: process.env.DEV_ALLOW_ARGS_AS_FLAGS === "true",
    },
    // Framework-wide UI defaults (not env-driven) - one place to tune how every command/view behaves.
    ui: {
        /** Prefix commands can't send true ephemeral messages; a reply marked ephemeral is deleted after this. Must be >= the longest button timeout a command leaves on such a reply. */
        prefixEphemeralTtlMs: 60_000,
        /** Default idle timeout of a View: it expires after this long without an accepted interaction (click, typed reply, modal submit). */
        viewTimeoutMs: 60_000,
        /** Idle timeout of the `confirm` helper - short on purpose, a confirmation is a yes/no. */
        confirmTimeoutMs: 20_000,
        /** How long a form can stay open. Discord doesn't report a dismissed one, so a View with a dismissed form stays open this long too. */
        modalTimeoutMs: 15 * 60_000,
        /** Idle timeout of a menu that sets something up in steps - they may need the user to go look something up. */
        flowStepTimeoutMs: 5 * 60_000,
        /** What a `cooldown` that doesn't say otherwise means: one use per window, for each user. */
        cooldown: { uses: 1, scope: "user" as "user" | "server" },
        /** The most commands one user can run, slash and prefix together. Bot owners are exempt here and below. */
        commandLimits: [
            { uses: 5, windowMs: 10_000 },
            { uses: 30, windowMs: 60_000 },
        ],
        /** The same for clicks on buttons and selects. Form submits never count. */
        clickLimits: [{ uses: 15, windowMs: 10_000 }],
        /** How long the "slow down" reply to a prefix command stays. */
        slowDownNoticeMs: 10_000,
    },
} as const;

export type Config = typeof config;
