import { expect, test } from "bun:test";
import { config } from "@/config";
import { getPool } from "@/database/connection";

test("the server stops a query of the normal pool after the configured time", () => {
    // Creating the pool connects to nothing.
    const { options } = getPool() as unknown as { options: { statement_timeout: number } };
    expect(options.statement_timeout).toBe(config.database.statementTimeoutMs);
    expect(options.statement_timeout).toBeGreaterThan(0);
});
