import { expect, spyOn, test } from "bun:test";
import { prefixArgs, slashArgs } from "@/core/command/command-args";
import { fakeClient, fakeInteraction, fakeMember } from "@/core/command/fakes";
import { PrefixArgs } from "@/core/command/prefix-args";
import type { CommandArgs, CommandContext } from "@/define";
import bhAdmin from "../commands/admin.command";
import manageMember from "../commands/manage-member.command";
import * as users from "../repository/users.repository";
import { openMemberAdmin, resolveTarget } from "./member-admin.open";

const ID = "188851299255713792";

const typed = (value: string | null) => ({ getString: () => value }) as unknown as CommandArgs;

const guildFetching = (fetch: () => Promise<unknown>) => ({ id: "g1", members: { fetch } }) as never;
const fails = (code: number) =>
    guildFetching(async () => {
        throw Object.assign(new Error("failed"), { code });
    });

function fakeCtx() {
    const calls: Array<[string, unknown]> = [];
    const ctx = {
        defer: async (opts: unknown) => void calls.push(["defer", opts]),
        reply: async (payload: unknown) => void calls.push(["reply", payload]),
        open: async () => void calls.push(["open", undefined]),
    } as unknown as CommandContext;
    return { ctx, calls };
}

test("resolveTarget takes a mention or a raw id, and says when they are not a member", async () => {
    const member = fakeMember(ID);
    const guild = guildFetching(async () => member);
    expect(await resolveTarget(typed(ID), guild)).toEqual({ id: ID, member });
    expect(await resolveTarget(typed(`<@!${ID}>`), guild)).toEqual({ id: ID, member });
    expect(await resolveTarget(typed(ID), fails(10007))).toEqual({ id: ID, member: null });
    expect(await resolveTarget(typed("someone"), guild)).toBeNull();
    expect(await resolveTarget(typed(null), guild)).toBeNull();
});

test("an outage is not mistaken for someone who left", async () => {
    await expect(resolveTarget(typed(ID), fails(500))).rejects.toThrow("failed");
});

test("openMemberAdmin tells the admin when the user is not in this server and opens nothing", async () => {
    const { ctx, calls } = fakeCtx();
    await openMemberAdmin(ctx, {} as never, null);
    expect(calls.map(([k]) => k)).toEqual(["defer", "reply"]);
    expect(calls[0]?.[1]).toEqual({ ephemeral: true });
    expect(JSON.stringify(calls[1]?.[1])).toContain("That user isn't in this server.");
});

test("openMemberAdmin defers publicly and opens the panel when the member is present", async () => {
    const { ctx, calls } = fakeCtx();
    await openMemberAdmin({ ...ctx, client: {} as never, user: { id: "admin" } } as unknown as CommandContext, { id: "g1" } as never, {
        id: "1",
        member: fakeMember("1"),
    });
    expect(calls.map(([k]) => k)).toEqual(["defer", "open"]);
    expect(calls[0]?.[1]).toBeUndefined();
});

test("the raw id of someone who left resolves by prefix and by slash, with the real argument readers", async () => {
    const gone = fails(10007);
    const schema = [{ name: "user", type: "user" as const, required: true }];
    const prefix = prefixArgs(new PrefixArgs([ID], schema, gone, fakeClient()));
    const slash = slashArgs(fakeInteraction({ values: { user: ID }, guild: gone }));
    for (const args of [prefix, slash]) expect(await resolveTarget(args, gone)).toEqual({ id: ID, member: null });
});

async function openForLeft(profile: object | null) {
    const { ctx, calls } = fakeCtx();
    const spies = [
        spyOn(users, "getUserByDiscordId").mockResolvedValue(profile as never),
        spyOn(users, "markMembersLeft").mockResolvedValue(undefined),
    ];
    const client = { users: { fetch: async () => ({ username: "gone_user" }) } };
    try {
        await openMemberAdmin({ ...ctx, client, user: { id: "admin" } } as unknown as CommandContext, { id: "g1" } as never, {
            id: ID,
            member: null,
        });
    } finally {
        for (const spy of spies) spy.mockRestore();
    }
    return calls;
}

test("someone who left gets a panel only when they have a profile", async () => {
    expect((await openForLeft({ id: 1 })).map(([k]) => k)).toEqual(["defer", "open"]);
    const calls = await openForLeft(null);
    expect(calls.map(([k]) => k)).toEqual(["defer", "reply"]);
    expect(calls[0]?.[1]).toEqual({ ephemeral: true });
});

test("Manage member is a guild-only, admin-only user context menu", () => {
    expect(manageMember.name).toBe("Manage member");
    expect(manageMember.contextMenu).toBe("user");
    expect(manageMember.guildOnly).toBe(true);
    expect(manageMember.adminOnly).toBe(bhAdmin.adminOnly);
    expect(manageMember.showOnHelp).toBe(false);
});
