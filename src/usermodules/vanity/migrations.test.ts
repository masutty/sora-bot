import { expect, test } from "bun:test";
import { VANITY_SCHEMA } from "./migrations";

test("the schema creates the vanity tables", () => {
    for (const table of ["vanity_grants", "vanity_roles", "vanity_posts"]) {
        expect(VANITY_SCHEMA).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
    }
    expect(VANITY_SCHEMA).toMatch(/PRIMARY KEY \(guild_id, user_id, role_id\)/);
    expect(VANITY_SCHEMA).toMatch(/PRIMARY KEY \(guild_id, role_id\)/);
});

test("every CREATE statement is idempotent", () => {
    const creates = VANITY_SCHEMA.match(/CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\b[^;]*/gi) ?? [];
    expect(creates.length).toBe(4);
    for (const stmt of creates) expect(stmt).toMatch(/IF NOT EXISTS/i);
});

test("roles granted before vanity_roles existed become vanity roles, and re-running adds nothing", () => {
    expect(VANITY_SCHEMA).toMatch(/INSERT INTO vanity_roles[\s\S]*FROM vanity_grants[\s\S]*ON CONFLICT DO NOTHING/);
});
