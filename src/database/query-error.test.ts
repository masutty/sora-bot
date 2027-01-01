import { expect, test } from "bun:test";
import type { PoolClient } from "pg";
import { traced, tracedClient } from "./query-error";

const failure = () => Object.assign(new Error("inconsistent types deduced for parameter $1"), { code: "42P08" });

async function insertThing(run: () => Promise<unknown>) {
    return traced("INSERT INTO things\n             (id) VALUES ($1)", run);
}

test("a failed query names its SQL and the code that ran it", async () => {
    const original = failure();
    const err = (await insertThing(() => Promise.reject(original)).catch((e) => e)) as typeof original;
    expect(err).toBe(original);
    expect(err.message).toBe("inconsistent types deduced for parameter $1");
    expect(err.code).toBe("42P08");
    expect(err.stack).toContain("parameter $1 (42P08)");
    expect(err.stack).toContain("SQL: INSERT INTO things (id) VALUES ($1)");
    expect(err.stack).toContain("insertThing");
});

test("a long query is cut", async () => {
    const err = await traced(`SELECT ${"x".repeat(5_000)}`, () => Promise.reject(failure())).catch((e) => e);
    expect(err.stack.split("\n")[1].length).toBeLessThan(700);
});

test("a transaction's queries run on the real client, and their values stay out of the error", async () => {
    const client = {
        ran: [] as unknown[],
        async query(sql: string, params?: unknown[]) {
            this.ran.push(params);
            if (sql.includes("bad")) throw failure();
            return { rows: [1] };
        },
    };
    const db = tracedClient(client as unknown as PoolClient);
    expect((await db.query("SELECT good", ["a"])).rows as unknown[]).toEqual([1]);
    const err = await db.query("SELECT bad", ["typed by a member"]).catch((e) => e);
    expect(err.stack).toContain("SQL: SELECT bad");
    expect(err.stack).not.toContain("typed by a member");
    expect(client.ran).toEqual([["a"], ["typed by a member"]]);
});
