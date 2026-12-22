import { expect, test } from "bun:test";
import { TEMPVC_SCHEMA } from "./migrations";

test("the schema creates the five tc_ tables", () => {
    for (const table of ["tc_guilds", "tc_generators", "tc_channels", "tc_names", "tc_blocks"]) {
        expect(TEMPVC_SCHEMA).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
    }
});

test("every CREATE statement is idempotent", () => {
    const creates = TEMPVC_SCHEMA.match(/CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\b[^;]*/gi) ?? [];
    expect(creates.length).toBeGreaterThanOrEqual(5);
    for (const stmt of creates) expect(stmt).toMatch(/IF NOT EXISTS/i);
});

test("the name mode is restricted to members and server", () => {
    expect(TEMPVC_SCHEMA).toMatch(/CHECK \(name_mode IN \('members', 'server'\)\)/);
});
