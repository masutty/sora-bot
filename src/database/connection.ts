import { AsyncLocalStorage } from "node:async_hooks";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import { Logger } from "@/utils/logging";
import { config } from "../config";
import { traced, tracedClient } from "./query-error";

const logger = new Logger("core.database");

// ─── Pool singleton ───────────────────────────────────────────────────────────
// Pool is thread-safe and manages connections automatically.
// We use pg directly (no ORM) for full control over queries.

let pool: Pool;
/** For `withoutStatementTimeout`: PostgreSQL sets the limit per connection, so those queries need their own. */
let untimedPool: Pool | undefined;
const untimed = new AsyncLocalStorage<true>();

function createPool(max: number, statementTimeoutMs: number): Pool {
    const created = new Pool({
        host: config.database.host,
        port: config.database.port,
        database: config.database.database,
        user: config.database.user,
        password: config.database.password,
        max,
        // Kept by the server itself, so a slow query stops instead of holding a connection. 0 is no limit.
        statement_timeout: statementTimeoutMs,
        idleTimeoutMillis: config.database.poolIdleTimeout,
        ssl: config.database.ssl ? { rejectUnauthorized: false } : undefined,
    });

    created.on("error", (err) => {
        logger.error(err);
    });
    return created;
}

export function getPool(): Pool {
    pool ??= createPool(config.database.poolMax, config.database.statementTimeoutMs);
    return pool;
}

/**
 * Runs `job` with no time limit on its queries (`config.database.statementTimeoutMs` for all others).
 * Only for a job known to take long: the migrations, a one-time fix over a whole table.
 */
export function withoutStatementTimeout<T>(job: () => Promise<T>): Promise<T> {
    return untimed.run(true, job);
}

function currentPool(): Pool {
    if (!untimed.getStore()) return getPool();
    untimedPool ??= createPool(config.database.untimedPoolMax, 0);
    return untimedPool;
}

// ─── Query abstraction ────────────────────────────────────────────────────────
// Simple interface: query() for common operations, transaction() for atomicity.

/**
 * Runs a parameterized query.
 * Uses $1, $2... for params (native protection against SQL injection).
 */
export async function query<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<QueryResult<T>> {
    return traced(sql, () => currentPool().query<T>(sql, params));
}

/**
 * Runs multiple queries in an atomic transaction.
 * Rolls back automatically on error.
 */
export async function transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await currentPool().connect();

    try {
        await client.query("BEGIN");
        const result = await fn(tracedClient(client));
        await client.query("COMMIT");
        return result;
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Tests the database connection. Called during bootstrap.
 */
export async function testConnection(): Promise<void> {
    const result = await query<{ now: Date }>("SELECT NOW() as now");
    logger.info(`Connected. Server time: ${result.rows[0].now}`);
}

/**
 * Closes the pool gracefully (for tests / shutdown).
 */
export async function closePool(): Promise<void> {
    await Promise.all([pool?.end(), untimedPool?.end()]);
}

export interface PoolStats {
    total: number;
    idle: number;
    waiting: number;
}

/** Snapshot of connection pool saturation - a non-zero `waiting` means queries are queueing for a free connection, a clear scale-up signal. */
export function getPoolStats(): PoolStats {
    const p = getPool();
    return { total: p.totalCount, idle: p.idleCount, waiting: p.waitingCount };
}
