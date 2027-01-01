import { createHash } from "node:crypto";
import { Logger } from "@/utils/logging";
import { closePool, query, testConnection } from "./connection";

const logger = new Logger("core.database");

// ─── Schema Base ──────────────────────────────────────────────────────────────

const BASE_SCHEMA = `
-- Tabela de configuração por guild
CREATE TABLE IF NOT EXISTS guilds (
  id          VARCHAR(20)  PRIMARY KEY,           -- Discord snowflake ID
  prefix      VARCHAR(10)  NOT NULL DEFAULT '!',  -- Prefix customizável
  settings    JSONB        NOT NULL DEFAULT '{}', -- Dados livres por módulo
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Índice no JSONB para queries em settings específicas
CREATE INDEX IF NOT EXISTS idx_guilds_settings ON guilds USING gin(settings);

-- Which modules each server switched on or off. No row = the cog's default.
CREATE TABLE IF NOT EXISTS guild_modules (
  guild_id    VARCHAR(20)  NOT NULL,
  module      VARCHAR(64)  NOT NULL,          -- the cog's name
  enabled     BOOLEAN      NOT NULL,
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  PRIMARY KEY (guild_id, module)
);

ALTER TABLE guilds ADD COLUMN IF NOT EXISTS prefix_notice_at TIMESTAMPTZ; -- when the prefix notice was sent
ALTER TABLE guilds ADD COLUMN IF NOT EXISTS slash_hash VARCHAR(64);       -- the slash commands last sent there

-- Tabela de tracking de migrações (evita re-executar)
CREATE TABLE IF NOT EXISTS _migrations (
  name       VARCHAR(255) PRIMARY KEY,
  hash       VARCHAR(64),
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Garante a coluna hash em bancos migrados antes dela existir
ALTER TABLE _migrations ADD COLUMN IF NOT EXISTS hash VARCHAR(64);

-- Bot-wide ban (/bot ban): the user can't use any command or component of the bot.
CREATE TABLE IF NOT EXISTS bot_bans (
  discord_user_id VARCHAR(20)  PRIMARY KEY,
  reason          TEXT,
  banned_by       VARCHAR(20)  NOT NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Every bot ban/unban, kept after an unban - the "Punishments" tab of /bot info.
CREATE TABLE IF NOT EXISTS bot_punishments (
  id              BIGSERIAL    PRIMARY KEY,
  discord_user_id VARCHAR(20)  NOT NULL,
  action          VARCHAR(10)  NOT NULL,   -- ban | unban
  reason          TEXT,
  by_user_id      VARCHAR(20)  NOT NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bot_punishments_user ON bot_punishments(discord_user_id, created_at DESC);

-- Private notes about a user (/bot note, /bot notes) - bot owners only.
CREATE TABLE IF NOT EXISTS bot_user_notes (
  id              BIGSERIAL    PRIMARY KEY,
  discord_user_id VARCHAR(20)  NOT NULL,
  note            TEXT         NOT NULL,
  author_id       VARCHAR(20)  NOT NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bot_user_notes_user ON bot_user_notes(discord_user_id, created_at DESC);
`;

/**
 * Servers from before `/modules` keep every module they had, and don't get the prefix notice.
 * Never edit this: a changed migration runs again, and would switch modules on in newer servers.
 */
export const MODULES_BACKFILL = `
INSERT INTO guild_modules (guild_id, module, enabled)
SELECT g.id, m.name, TRUE
FROM guilds g
CROSS JOIN (VALUES ('infopanel'), ('make'), ('moderation'), ('sticky'), ('tempvc'), ('tickets'), ('vanity')) AS m(name)
ON CONFLICT (guild_id, module) DO NOTHING;

UPDATE guilds SET prefix_notice_at = NOW() WHERE prefix_notice_at IS NULL;
`;

/**
 * The badge tracker had no switch before, so servers that use it keep it on. It lives here and not in
 * the cog because the switches are read before the cogs run their migrations. Never edit this either.
 */
export const BADGE_TRACKER_MODULE_BACKFILL = `
DO $$
BEGIN
  IF to_regclass('bt_guilds') IS NOT NULL AND to_regclass('bt_subscriptions') IS NOT NULL THEN
    INSERT INTO guild_modules (guild_id, module, enabled)
    SELECT guild_id, 'badge-tracker', TRUE FROM bt_guilds
    UNION
    SELECT guild_id, 'badge-tracker', TRUE FROM bt_subscriptions
    ON CONFLICT (guild_id, module) DO NOTHING;
  END IF;
END $$;
`;

function hashOf(sql: string): string {
    return createHash("sha256").update(sql).digest("hex");
}

/**
 * Registra e executa uma migração de forma idempotente.
 * Migrações são reaplicadas automaticamente quando o SQL muda (por hash),
 * então cada bloco de migração deve ser escrito de forma idempotente
 * (CREATE TABLE/INDEX IF NOT EXISTS, etc).
 */
async function runMigration(name: string, sql: string): Promise<void> {
    const hash = hashOf(sql);
    const check = await query<{ hash: string | null }>(`SELECT hash FROM _migrations WHERE name = $1`, [name]);

    if (check.rowCount && check.rowCount > 0) {
        if (check.rows[0].hash === hash) {
            logger.debug(`Migration already applied: ${name}`);
            return;
        }

        await query(sql);
        await query(`UPDATE _migrations SET hash = $2, applied_at = NOW() WHERE name = $1`, [name, hash]);
        logger.info(`Migration content changed, re-applied: ${name}`);
        return;
    }

    await query(sql);
    await query(`INSERT INTO _migrations (name, hash) VALUES ($1, $2)`, [name, hash]);
    logger.info(`Migration applied: ${name}`);
}

/**
 * Ponto de entrada para migrações adicionais (módulos podem chamar isso).
 */
export async function runModuleMigrations(moduleName: string, migrations: string[]): Promise<void> {
    for (let i = 0; i < migrations.length; i++) {
        await runMigration(`${moduleName}_${i + 1}`, migrations[i]);
    }
}

/**
 * Bootstrap completo do banco.
 */
export async function migrate(): Promise<void> {
    await testConnection();

    // Schema base sempre primeiro (inclui bootstrap de _migrations)
    await query(BASE_SCHEMA);
    await runMigration("core_modules_backfill", MODULES_BACKFILL);
    await runMigration("core_badge_tracker_backfill", BADGE_TRACKER_MODULE_BACKFILL);

    logger.info("Base schema ready.");
}

// ─── CLI runner ───────────────────────────────────────────────────────────────
// Permite rodar: ts-node src/database/migrate.ts

if (require.main === module) {
    migrate()
        .then(() => {
            logger.info("Migrations complete.");
            process.exit(0);
        })
        .catch((err) => {
            logger.error(err instanceof Error ? err : new Error(String(err)));
            process.exit(1);
        })
        .finally(closePool);
}
