import { expect, test } from "bun:test";
import { WELCOME_SCHEMA } from "./migrations";

test("the schema creates wg_messages once per server and kind", () => {
    expect(WELCOME_SCHEMA).toMatch(/CREATE TABLE IF NOT EXISTS wg_messages\b/);
    expect(WELCOME_SCHEMA).toContain("PRIMARY KEY (guild_id, kind)");
});

test("every CREATE statement is idempotent", () => {
    const creates = WELCOME_SCHEMA.match(/CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\b[^;]*/gi) ?? [];
    for (const statement of creates) expect(statement).toMatch(/IF NOT EXISTS/i);
});
