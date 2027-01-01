import type { PoolClient } from "pg";

const MAX_SQL = 600;

/** The driver's stack only shows the driver. This one says which query failed and who ran it. */
function describe(err: unknown, sql: unknown, caller: Error): unknown {
    if (!(err instanceof Error)) return err;
    const code = (err as { code?: unknown }).code;
    const lines = [`${err.name}: ${err.message}${code ? ` (${code})` : ""}`];
    if (typeof sql === "string") {
        // The text only. The values may be what a member typed, so they stay out of the logs.
        const text = sql.replace(/\s+/g, " ").trim();
        lines.push(`    SQL: ${text.length > MAX_SQL ? `${text.slice(0, MAX_SQL)}…` : text}`);
    }
    const frames = (caller.stack ?? "")
        .split("\n")
        .filter((line) => /^\s+at /.test(line) && !/node_modules|\(native|src[\\/]database[\\/](connection|query-error)\.ts/.test(line));
    err.stack = [...lines, ...frames].join("\n");
    return err;
}

/** Runs a query. When it fails, the error's stack names the SQL and the code that ran it; message and code stay as they were. */
export async function traced<T>(sql: unknown, run: () => Promise<T>): Promise<T> {
    // Made before the query: once it fails, the caller is no longer on the stack.
    const caller = new Error();
    try {
        return await run();
    } catch (err) {
        throw describe(err, sql, caller);
    }
}

/** The same client, with `traced` queries. The methods still run on the real client, which keeps its own state. */
export function tracedClient(client: PoolClient): PoolClient {
    return new Proxy(client, {
        get(target, key) {
            const value = Reflect.get(target, key, target);
            if (typeof value !== "function") return value;
            if (key === "query") return (sql: unknown, params?: unknown[]) => traced(sql, () => value.call(target, sql, params));
            return value.bind(target);
        },
    });
}
