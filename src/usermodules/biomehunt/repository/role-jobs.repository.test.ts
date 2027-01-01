import { expect, test } from "bun:test";
import { holdFixedQuotaRole } from "./role-jobs.repository";

/** Runs the renewal with the member's hold and its waiting removal as given; resolves with the jobs it queued. */
async function renew(held: boolean, waiting: boolean) {
    const queued: unknown[] = [];
    const run = (async (fn: (db: unknown) => Promise<unknown>) =>
        fn({
            query: async (sql: string, params: unknown[]) => {
                if (sql.includes("INSERT INTO bh_role_jobs")) queued.push(params[3]);
                if (sql.includes("SELECT 1 FROM bh_user_quota_roles")) return { rowCount: held ? 1 : 0, rows: [] };
                if (sql.includes("DELETE FROM bh_role_jobs")) return { rowCount: waiting ? 1 : 0, rows: [] };
                return { rowCount: 1, rows: [] };
            },
        })) as never;
    const isNew = await holdFixedQuotaRole({ guildId: "g", userId: 1 }, { id: 2, roleId: "r" }, new Date(), run);
    return { isNew, queued };
}

test("a fixed quota role that ran out is given again; a running one is only renewed", async () => {
    expect(await renew(false, false)).toEqual({ isNew: true, queued: ["add", "remove"] });
    expect(await renew(true, true)).toEqual({ isNew: false, queued: ["remove"] });
    // The removal already ran or is running: the role may be gone.
    expect(await renew(true, false)).toEqual({ isNew: false, queued: ["add", "remove"] });
});
