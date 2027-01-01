import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { registerStaffRoles } from "@/core/roles/staff-roles";
import * as approvals from "../repository/role-approvals.repository";
import * as jobs from "../repository/role-jobs.repository";
import * as log from "../services/guild-log.service";
import { roleWorker } from "./role.worker";

let done: number[];
let retried: number[];
let discord: string[];
let superseded: number[];
let spies: Array<{ mockRestore(): void }>;
let purges = 0;

beforeEach(() => {
    done = [];
    retried = [];
    discord = [];
    superseded = [];
    spies = [
        spyOn(jobs, "markJobProcessed").mockImplementation(async (id) => void done.push(id)),
        spyOn(jobs, "rescheduleJob").mockImplementation(async (id) => void retried.push(id)),
        spyOn(jobs, "isSuperseded").mockImplementation(async (id) => superseded.includes(id)),
        spyOn(jobs, "purgeFinishedJobs").mockImplementation(async () => ++purges),
    ];
});
afterEach(() => {
    registerStaffRoles("test-tickets", undefined);
    for (const spy of spies) spy.mockRestore();
});

const job = (id: number, action: string) =>
    ({ id, guild_id: "g", user_id: null, discord_user_id: "u", role_id: "r", action, retry_count: 0 }) as never;

async function run(pending: never[], fetch?: () => Promise<unknown>) {
    spies.push(spyOn(jobs, "getPendingJobs").mockResolvedValue(pending));
    const member = {
        roles: { add: async () => void discord.push("add"), remove: async () => void discord.push("remove") },
    };
    const guild = { members: { fetch: fetch ?? (async () => member) } };
    await roleWorker.run({ guilds: { cache: new Map([["g", guild]]) } } as never);
}

test("a job for a member who left ends on the first try", async () => {
    await run([job(5, "remove")], async () => {
        throw Object.assign(new Error("Unknown Member"), { code: 10007 });
    });
    expect([done, retried]).toEqual([[5], []]);
});

test("a job runs by Discord id, with the profile already deleted", async () => {
    await run([job(6, "remove")]);
    expect([done, discord]).toEqual([[6], ["remove"]]);
});

test("an older job tried again after a newer one is dropped, not run", async () => {
    superseded = [7];
    await run([job(8, "remove"), job(7, "add")]);
    expect(discord).toEqual(["remove"]);
    expect(done).toEqual([8, 7]);
});

test("finished jobs are purged now and then, not on every tick", async () => {
    await run([]);
    await run([]);
    expect(purges).toBe(1);
});

test("a staff role nobody approved waits, is looked up once per tick, and is still taken away", async () => {
    registerStaffRoles("test-tickets", () => ["r"]);
    const asked = spyOn(approvals, "isRoleApproved").mockResolvedValue(false);
    const logged = spyOn(log, "guildLog").mockResolvedValue(undefined);
    spies.push(asked, logged);
    await run([job(1, "add"), job(2, "add"), job(3, "remove")]);
    expect(discord).toEqual(["remove"]);
    expect([done, retried]).toEqual([[3], [1, 2]]);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0]?.[2]).toMatchObject({ dedupKey: "staff-role:status:r" });
});

test("an approved staff role is given", async () => {
    registerStaffRoles("test-tickets", () => ["r"]);
    spies.push(spyOn(approvals, "isRoleApproved").mockResolvedValue(true));
    await run([job(1, "add")]);
    expect([discord, done]).toEqual([["add"], [1]]);
});
