import { expect, test } from "bun:test";
import { PANELS_POSTED, TICKETS_CLOSING, TICKETS_SCHEMA, TYPES_CONFIRM } from "./migrations";

test("the schema creates the six tk_ tables", () => {
    for (const table of ["tk_guilds", "tk_types", "tk_panels", "tk_panel_entries", "tk_tickets", "tk_ticket_events"]) {
        expect(TICKETS_SCHEMA).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
    }
});

test("tickets are unique per guild number and channel", () => {
    expect(TICKETS_SCHEMA).toMatch(/UNIQUE \(guild_id, number\)/);
    expect(TICKETS_SCHEMA).toMatch(/channel_id\s+VARCHAR\(20\) UNIQUE/);
});

test("deleting a type keeps its tickets", () => {
    expect(TICKETS_SCHEMA).toMatch(/type_id\s+INT REFERENCES tk_types\(id\) ON DELETE SET NULL/);
});

test("every CREATE statement is idempotent", () => {
    const creates = TICKETS_SCHEMA.match(/CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\b[^;]*/gi) ?? [];
    expect(creates.length).toBe(10);
    for (const stmt of creates) expect(stmt).toMatch(/IF NOT EXISTS/i);
});

test("the later columns can be added again", () => {
    expect(TICKETS_CLOSING).toMatch(/ADD COLUMN IF NOT EXISTS closing_at/);
    expect(PANELS_POSTED).toMatch(/ADD COLUMN IF NOT EXISTS posted_message/);
    expect(TYPES_CONFIRM).toMatch(/ADD COLUMN IF NOT EXISTS confirm_open/);
});
