import { describe, expect, test } from "bun:test";
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import type { GuildCommandContext } from "@/define";
import { fakeClient, fakeGuild, fakeMember, fakeUser } from "../../../core/command/fakes";
import { deriveSchema, deriveSubcommandSchema, PrefixArgs, replyUserArgs, typedUser } from "../../../core/command/prefix-args";
import type { WarnTemplate } from "../types";
import { handlers, type ModCommandDeps, moderationCommands } from "./moderation.commands";

const GUILD = "guild1";
const TARGET = "111111111111111111";
const ROLE = "333333333333333333";

const byName = (name: string) => {
    const command = moderationCommands.find((c) => c.name === name);
    if (!command) throw new Error(`no ${name}`);
    return command;
};

/** A prefix invocation parsed by the real PrefixArgs with the command's own schema. */
function prefix(name: string, tokens: string[], templates: WarnTemplate[] = []) {
    const command = byName(name);
    const schema = deriveSchema(command.options as never, new Set(command.prefixNamedOnly));
    const client = fakeClient({ [TARGET]: fakeUser(TARGET) });
    const guild = fakeGuild({ members: { [TARGET]: fakeMember(TARGET) }, roles: { [ROLE]: { id: ROLE } as never } });
    const subs = deriveSubcommandSchema(command.options as never, new Set(command.prefixNamedOnly));
    const args = new PrefixArgs(tokens, schema, guild, client, subs);
    const replies: unknown[] = [];
    const calls: Record<string, unknown>[] = [];
    const row = { id: "K7XQ2MP", reason: "r", dm_delivered: false };
    const service = new Proxy(
        {},
        {
            get: (_t, method: string) => async (input: Record<string, unknown>) => {
                if (method === "preflight") return { confirm: false, staff: false };
                calls.push({ method, ...input });
                return method === "warn"
                    ? { case: row, auto: null, autoSkipped: null }
                    : method === "unban" || method === "untemprole"
                      ? [row]
                      : row;
            },
        },
    );
    const ctx = {
        mode: "prefix",
        client,
        guild: { id: GUILD },
        user: { id: "mod" },
        args: {
            getUser: (n: string) => args.getUser(n),
            getRole: (n: string) => args.getRole(n),
            getString: (n: string, required?: boolean) => {
                const value = args.getString(n);
                if (value === null && required) throw new Error(`missing ${n}`);
                return value;
            },
            isNamed: (n: string) => args.isNamed(n),
            getInteger: (n: string) => args.getInteger(n),
            getSubcommand: () => args.getSubcommand(),
        },
        raw: { kind: "prefix", args },
        defer: async () => {},
        reply: async (p: unknown) => void replies.push(p),
    } as unknown as GuildCommandContext;
    const deps = { service, repo: { listTemplates: async () => templates } } as unknown as ModCommandDeps;
    return { run: () => handlers[name as "warn"](ctx, deps), calls, replies };
}

describe("definitions", () => {
    test("expose exactly the user-facing names", () => {
        expect(moderationCommands.map((c) => c.name)).toEqual([
            "warn",
            "unwarn",
            "warns",
            "mute",
            "unmute",
            "temprole",
            "kick",
            "ban",
            "softban",
            "unban",
            "cases",
            "modlogs",
            "case",
            "reason",
            "clear",
            "mclear",
            "moderator",
            "bclear",
        ]);
    });

    test("moderator has the settings and stats subcommands, modstats is gone", () => {
        const json = byName("moderator").options?.toJSON() as { options: { name: string }[] };
        expect(json.options.map((o) => o.name)).toEqual(["settings", "stats", "template"]);
        expect(moderationCommands.some((c) => c.name === "modstats")).toBe(false);
    });

    test("no moderation command is hidden by a native default permission, and mclear is prefix-only", () => {
        for (const c of moderationCommands) {
            expect(c.permissions).toBeUndefined();
            expect(c.options?.toJSON().default_member_permissions ?? null).toBeNull();
        }
        expect(byName("mclear").modes).toBe("prefix");
        expect(byName("bclear")).toMatchObject({ modes: "prefix", botOwnerOnly: true, showOnHelp: false });
    });

    test("modlogs is cases with another name: same options and handler", () => {
        expect(byName("modlogs").options?.toJSON().options).toEqual(byName("cases").options?.toJSON().options);
        expect(byName("modlogs").description).toBe(byName("cases").description);
    });
});

describe("prefix parsing", () => {
    test("ban with plain words is permanent and keeps the whole reason", async () => {
        const t = prefix("ban", [`<@${TARGET}>`, "stop", "doing", "that"]);
        await t.run();
        expect(t.calls[0]).toMatchObject({ method: "ban", durationS: null, reason: "stop doing that", userId: TARGET });
    });

    test("a bare number after the user is part of the reason, not a duration", async () => {
        const t = prefix("ban", [`<@${TARGET}>`, "5", "spam"]);
        await t.run();
        expect(t.calls[0]).toMatchObject({ durationS: null, reason: "5 spam" });
    });

    test("ban with a duration", async () => {
        const t = prefix("ban", [`<@${TARGET}>`, "7d", "raid"]);
        await t.run();
        expect(t.calls[0]).toMatchObject({ durationS: 604800, reason: "raid" });
    });

    test("warn 2x sets the weight", async () => {
        const t = prefix("warn", [`<@${TARGET}>`, "2x", "spam"]);
        await t.run();
        expect(t.calls[0]).toMatchObject({ method: "warn", weight: 2, reason: "spam" });
    });

    test("warn without a weight is 1", async () => {
        const t = prefix("warn", [`<@${TARGET}>`, "x3", "spam"]);
        await t.run();
        expect(t.calls[0]).toMatchObject({ weight: 1, reason: "x3 spam" });
    });

    test("mute needs a duration with a unit", async () => {
        await expect(prefix("mute", [`<@${TARGET}>`, "30", "x"]).run()).rejects.toThrow(/unit/);
        const t = prefix("mute", [`<@${TARGET}>`, "30m", "calm", "down"]);
        await t.run();
        expect(t.calls[0]).toMatchObject({ method: "mute", durationS: 1800, reason: "calm down" });
    });

    test("a named reason is kept whole: no weight or duration is read from it", async () => {
        const w = prefix("warn", [`<@${TARGET}>`, "reason:2x"]);
        await w.run();
        expect(w.calls[0]).toMatchObject({ weight: 1, reason: "2x" });
        const b = prefix("ban", [`<@${TARGET}>`, "reason:7d"]);
        await b.run();
        expect(b.calls[0]).toMatchObject({ durationS: null, reason: "7d" });
    });

    test("a reason that names a template warns with its text and weight", async () => {
        const templates = [{ number: 3, name: "spam", text: "2x Spamming in chat" }];
        for (const ref of ["spam", "SPAM", "3", "#3"]) {
            const t = prefix("warn", [`<@${TARGET}>`, ref], templates);
            await t.run();
            expect(t.calls[0]).toMatchObject({ weight: 2, reason: "Spamming in chat" });
        }
        const other = prefix("warn", [`<@${TARGET}>`, "spam", "again"], templates);
        await other.run();
        expect(other.calls[0]).toMatchObject({ weight: 1, reason: "spam again" });
    });

    test("a reply fills the member of warn, warns and cases, unless one was typed", async () => {
        for (const name of ["warn", "warns", "cases", "modlogs", "mute", "ban"]) expect(byName(name).prefixReplyUser).toBe("user");
        for (const name of ["unwarn", "unban", "temprole", "clear"]) expect(byName(name).prefixReplyUser).toBeUndefined();
        expect(typedUser(["1x", "spam"], "user")).toBe(false);
        expect(typedUser([`<@${TARGET}>`, "spam"], "user")).toBe(true);
        expect(typedUser([TARGET], "user")).toBe(true);
        expect(typedUser(["spam", `user:${TARGET}`], "user")).toBe(true);
        const t = prefix("warn", replyUserArgs(["1x", "spam"], "user", TARGET));
        await t.run();
        expect(t.calls[0]).toMatchObject({ method: "warn", userId: TARGET, weight: 1, reason: "spam" });
    });

    test("unban takes the ID as text and refuses garbage", async () => {
        const t = prefix("unban", ["222222222222222222"]);
        await t.run();
        expect(t.calls[0]).toMatchObject({ method: "unban", userId: "222222222222222222" });
        await expect(prefix("unban", ["nope"]).run()).rejects.toThrow(/not a Discord id/);
    });

    test("temprole add gives the role for the duration", async () => {
        const t = prefix("temprole", ["add", `<@${TARGET}>`, "1h", `<@&${ROLE}>`]);
        await t.run();
        expect(t.calls[0]).toMatchObject({ method: "temprole", userId: TARGET, roleId: ROLE, durationS: 3600 });
    });

    test("temprole remove revokes early and confirms with the reason", async () => {
        const t = prefix("temprole", ["remove", `<@${TARGET}>`, `<@&${ROLE}>`, "my", "mistake"]);
        await t.run();
        expect(t.calls[0]).toMatchObject({ method: "untemprole", userId: TARGET, roleId: ROLE, by: "mod", reason: "my mistake" });
        const json = JSON.stringify((t.replies[0] as { components: { toJSON(): unknown }[] }).components.map((c) => c.toJSON()));
        expect(json).toContain(`✅ **Removed** <@&${ROLE}> from <@${TARGET}> (\`K7XQ2MP\`)`);
        expect(json).toContain("> **Reason:** my mistake");
    });

    test("the confirmation has the action line, the reason and the DM notice", async () => {
        const t = prefix("kick", [`<@${TARGET}>`, "bye"]);
        await t.run();
        const json = JSON.stringify((t.replies[0] as { components: { toJSON(): unknown }[] }).components.map((c) => c.toJSON()));
        expect(json).toContain(`✅ **Kicked** <@${TARGET}> (\`K7XQ2MP\`)`);
        expect(json).toContain("> **Reason:** r");
        expect(json).toContain("-# I couldn't DM this user, so they weren't told about this case.");
    });
});

describe("menus ask for the command's permission again", () => {
    type Opened = { allowed?: (userId: string) => Promise<unknown> };
    /** What `name` opened, with a service that always asks first. */
    async function opened(name: string, args: Record<string, unknown>, moderatorRoles: string[] = []) {
        const views: Opened[] = [];
        const member = (permission: bigint, roles: string[] = []) => ({
            permissions: new PermissionsBitField(permission),
            roles: { cache: new Map(roles.map((r) => [r, {}])) },
        });
        const people: Record<string, unknown> = {
            manager: member(PermissionFlagsBits.ManageGuild),
            moderates: member(PermissionFlagsBits.ModerateMembers),
            bans: member(PermissionFlagsBits.BanMembers),
            roles: member(PermissionFlagsBits.ManageRoles),
            holder: member(0n, ["mod-role"]),
        };
        const ctx = {
            mode: "slash",
            client: fakeClient({}),
            guild: { id: GUILD, members: { fetch: async (id: string) => people[id] ?? Promise.reject(new Error("Unknown Member")) } },
            user: { id: "mod" },
            args: {
                getUser: async () => ({ id: TARGET }),
                getRole: async () => ({ id: ROLE }),
                getString: (n: string) => args[n] ?? null,
                isNamed: () => true,
                getInteger: () => null,
                getSubcommand: () => args.sub ?? null,
            },
            raw: { kind: "slash" },
            defer: async () => {},
            reply: async () => {},
            open: async (view: Opened) => void views.push(view),
        } as unknown as GuildCommandContext;
        const repo = {
            listTemplates: async () => [],
            getSettings: async () => ({ moderator_role_ids: moderatorRoles }),
            getCase: async () => ({ id: "K7XQ2MP", triggered_by: null }),
            listEvents: async () => [],
        };
        const service = { preflight: async () => ({ confirm: true, staff: false }) };
        await handlers[name as "warn"](ctx, { repo, service } as unknown as ModCommandDeps);
        const passed: string[] = [];
        for (const id of [...Object.keys(people), "gone"]) if ((await views[0]?.allowed?.(id)) === true) passed.push(id);
        return passed;
    }

    test("a confirm needs the permission of its own command", async () => {
        expect(await opened("ban", {})).toEqual(["bans"]);
        expect(await opened("softban", {})).toEqual(["bans"]);
        expect(await opened("warn", {})).toEqual(["moderates"]);
        expect(await opened("temprole", { sub: "add", duration: "1h" })).toEqual(["roles"]);
    });

    test("with moderator roles set, only their holders pass", async () => {
        expect(await opened("ban", {}, ["mod-role"])).toEqual(["holder"]);
    });

    test("the lists and the Case menu need the moderation permission, the settings Manage Server", async () => {
        expect(await opened("cases", {})).toEqual(["moderates"]);
        expect(await opened("case", { id: "K7XQ2MP" })).toEqual(["moderates"]);
        expect(await opened("settings", {})).toEqual(["manager"]);
    });
});

describe("moderator stats", () => {
    const ctx = (sub: string | null, user: unknown) =>
        ({
            mode: "prefix",
            guild: { id: GUILD },
            user: { id: "mod" },
            member: { permissions: { has: () => true } },
            args: { getUser: async () => user, getSubcommand: () => sub },
            raw: { kind: "prefix" },
            defer: async () => {},
            reply: async (p: unknown) => void replies.push(p),
        }) as unknown as GuildCommandContext;
    const replies: unknown[] = [];
    const repo = { staffStats: async () => [] };
    const deps = { repo, service: {} } as unknown as ModCommandDeps;

    test("moderator stats replies with the stats text", async () => {
        replies.length = 0;
        await handlers.stats(ctx("stats", null), deps);
        expect(JSON.stringify(replies[0])).toContain("7 days");
    });
});

describe("mclear", () => {
    const ctx = (has: boolean) => {
        const sent: string[] = [];
        const channel = {
            bulkDelete: async () => ({ size: 0 }),
            permissionsFor: () => ({ has: () => has }),
            send: async (t: string) => {
                sent.push(t);
                return { delete: async () => {} };
            },
        };
        return {
            sent,
            ctx: {
                invokePrefix: "!",
                client: { user: { id: "bot" } },
                guild: { id: GUILD, members: { me: { id: "bot" } } },
                raw: { kind: "prefix", message: { channel } },
            } as unknown as GuildCommandContext,
        };
    };

    test("without Manage Messages it answers with a clear error", async () => {
        const t = ctx(false);
        await expect(handlers.mclear(t.ctx)).rejects.toThrow("I need Manage Messages here.");
        expect(t.sent).toEqual([]);
    });
});

describe("clear", () => {
    test("on prefix it deletes the amount before the invocation, then the invocation, and posts a note", async () => {
        const fetches: { limit: number; before?: string }[] = [];
        const sent: string[] = [];
        let invocationDeleted = false;
        const old = Array.from({ length: 3 }, (_, i) => ({ id: `m${i}`, createdTimestamp: Date.now() - (i + 1) * 1000, pinned: false }));
        const channel = {
            messages: {
                fetch: async (o: { limit: number; before?: string }) => {
                    fetches.push(o);
                    return new Map(old.slice(0, o.limit).map((m) => [m.id, m]));
                },
            },
            bulkDelete: async (ids: string[]) => ({ size: ids.length }),
            permissionsFor: () => ({ has: () => true }),
            send: async (t: string) => {
                sent.push(t);
                return { delete: async () => {} };
            },
        };
        const message = {
            id: "inv",
            channel,
            delete: async () => {
                invocationDeleted = true;
            },
        };
        const ctx = {
            mode: "prefix",
            args: { getInteger: () => 3 },
            client: { user: { id: "bot" } },
            guild: { id: GUILD, members: { me: { id: "bot" } } },
            raw: { kind: "prefix", message },
        } as unknown as GuildCommandContext;
        await handlers.clear(ctx);
        expect(fetches[0]).toEqual({ limit: 3, before: "inv" });
        expect(invocationDeleted).toBe(true);
        expect(sent).toEqual(["Cleared 3 messages."]);
    });
});
