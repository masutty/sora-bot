import { describe, expect, test } from "bun:test";
import { PermissionFlagsBits as P } from "discord.js";
import { createFakeViewTransport, type ViewPayload } from "@/define";
import { defaultGuild } from "../repository/guilds.repository";
import { settings } from "../settings";
import type { GuildRow, PanelRow, TypeRow } from "../types";
import { type SetupDeps, setupFlow } from "./setup.flow";

const OWNER = "owner";
const CONTEXT = { guildId: "g1", channelId: "here" };
const ALL = P.Administrator;

function flatten(payload: ViewPayload): string {
    const out: string[] = [];
    const walk = (node: unknown) => {
        if (node === null || typeof node !== "object") return;
        const json = typeof (node as { toJSON?: unknown }).toJSON === "function" ? (node as { toJSON(): unknown }).toJSON() : node;
        if (Array.isArray(json)) return void json.forEach(walk);
        const obj = json as { content?: string; components?: unknown };
        if (obj.content) out.push(obj.content);
        walk(obj.components);
    };
    walk(payload.components);
    return out.join("\n");
}

function fakeDeps(opts: { types?: TypeRow[]; publishReason?: string; perms?: bigint; unmentionable?: string[] } = {}) {
    let guild: GuildRow = defaultGuild("g1");
    const types = [...(opts.types ?? [])];
    const calls: string[] = [];
    const deps: SetupDeps = {
        getGuild: async () => guild,
        upsertGuild: async (_id, patch) => {
            calls.push(`upsert:${JSON.stringify(patch)}`);
            guild = { ...guild, ...patch } as GuildRow;
            return guild;
        },
        listTypes: async () => types,
        insertType: async (_id, data) => {
            calls.push(`type:${data.name}`);
            const row = { id: types.length + 1, guild_id: "g1", position: 0, enabled: true, ...data } as TypeRow;
            types.push(row);
            return row;
        },
        addEntry: async (panelId, typeId) => void calls.push(`entry:${panelId}:${typeId}`),
        panels: {
            createPanel: async (_g, name, data) => {
                calls.push(`panel:${name}:${data?.layout}`);
                return { ok: true, panel: { id: 7 } as PanelRow };
            },
            publishPanel: async (id, channelId) => {
                calls.push(`publish:${id}:${channelId}`);
                if (opts.publishReason) return { ok: false, reason: opts.publishReason };
                return { ok: true, panel: { id, message_id: "m1" } as PanelRow };
            },
        },
        botId: "bot",
        channelPerms: async (id) => ({ have: opts.perms ?? ALL, name: id }),
        guildPerms: async () => ({ have: opts.perms ?? ALL, name: "Guild" }),
        roles: (ids) => ids.map((id) => ({ id, mentionable: !opts.unmentionable?.includes(id) })),
    };
    return { deps, calls };
}

async function start(deps: SetupDeps) {
    const fake = createFakeViewTransport();
    const result = fake.run(setupFlow(deps, CONTEXT), undefined, OWNER);
    await fake.flush();
    return { fake, result };
}

describe("tickets setup flow", () => {
    test("happy path saves settings, seeds General Support and posts a classic panel", async () => {
        const { deps, calls } = fakeDeps();
        const { fake, result } = await start(deps);

        await fake.emit(fake.click("pick", OWNER, ["panelch"]));
        await fake.emit(fake.click("pick", OWNER, ["cat"]));
        await fake.emit(fake.click("pick", OWNER, ["staff1", "staff2"]));
        await fake.emit(fake.click("pick", OWNER, ["admin1"]));
        await fake.emit(fake.click("pick", OWNER, ["log"]));
        const preview = flatten(fake.lastPayload());
        expect(preview).toContain("<#panelch>");
        expect(preview).toContain("<@&staff1>, <@&staff2>");
        expect(preview).not.toContain("⚠️");

        await fake.emit(fake.click("confirm", OWNER));
        expect(await result).toBe("finished");
        expect(calls).toEqual([
            expect.stringContaining('"default_category_id":"cat"'),
            `type:${settings.defaultTypeName}`,
            "panel:Support:classic",
            "entry:7:1",
            "publish:7:panelch",
        ]);
        expect(flatten(fake.lastPayload())).toContain("https://discord.com/channels/g1/panelch/m1");
    });

    test("skipping every step uses the defaults and keeps existing types", async () => {
        const existing = {
            id: 5,
            enabled: true,
            name: "Billing",
            staff_role_ids: [],
            category_id: null,
            author_perms: null,
            mention_mode: "staff",
            mention_role_ids: [],
        } as unknown as TypeRow;
        const { deps, calls } = fakeDeps({ types: [existing] });
        const { fake, result } = await start(deps);

        for (let i = 0; i < 5; i++) await fake.emit(fake.click("skip", OWNER));
        expect(flatten(fake.lastPayload())).toContain("<#here>");
        await fake.emit(fake.click("confirm", OWNER));
        expect(await result).toBe("finished");
        expect(calls.some((c) => c.startsWith("type:"))).toBe(false);
        expect(calls).toContain("entry:7:5");
        expect(calls).toContain("publish:7:here");
        expect(calls[0]).toContain('"default_category_id":null');
    });

    test("Back returns to the previous step and is disabled on the first", async () => {
        const { deps } = fakeDeps();
        const { fake } = await start(deps);
        expect(flatten(fake.lastPayload())).toContain("Setup 1/6");
        await fake.emit(fake.click("pick", OWNER, ["a"]));
        expect(flatten(fake.lastPayload())).toContain("Setup 2/6");
        await fake.emit(fake.click("back", OWNER));
        expect(flatten(fake.lastPayload())).toContain("Setup 1/6");
    });

    test("Cancel ends the flow without saving", async () => {
        const { deps, calls } = fakeDeps();
        const { fake, result } = await start(deps);
        await fake.emit(fake.click("cancel", OWNER));
        expect(await result).toBe("cancelled");
        expect(calls).toEqual([]);
        expect(flatten(fake.lastPayload())).toContain("Setup cancelled.");
    });

    test("preview warns when the bot lacks permissions", async () => {
        const { deps } = fakeDeps({ perms: P.ViewChannel });
        const { fake } = await start(deps);
        for (let i = 0; i < 5; i++) await fake.emit(fake.click("skip", OWNER));
        const preview = flatten(fake.lastPayload());
        expect(preview).toContain("to post panels");
        expect(preview).toContain("to open tickets");
    });

    test("preview names the bits the bot cannot set and the roles it cannot ping", async () => {
        const have = (1n << 50n) - 1n - P.Administrator - P.AttachFiles - P.MentionEveryone;
        const { deps } = fakeDeps({ perms: have, unmentionable: ["staff1"] });
        const { fake } = await start(deps);
        await fake.emit(fake.click("skip", OWNER));
        await fake.emit(fake.click("skip", OWNER));
        await fake.emit(fake.click("pick", OWNER, ["staff1"]));
        await fake.emit(fake.click("skip", OWNER));
        await fake.emit(fake.click("skip", OWNER));
        const preview = flatten(fake.lastPayload());
        expect(preview).toContain("I can't set **Attach Files**");
        expect(preview).toContain("I can't ping <@&staff1> without **Mention @everyone**.");
        expect(preview).not.toContain("to open tickets");
    });

    test("a publish refusal shows its reason after saving", async () => {
        const { deps, calls } = fakeDeps({ publishReason: "I can't post in that channel." });
        const { fake, result } = await start(deps);
        for (let i = 0; i < 5; i++) await fake.emit(fake.click("skip", OWNER));
        await fake.emit(fake.click("confirm", OWNER));
        expect(await result).toBe("finished");
        expect(calls[0]).toStartWith("upsert:");
        const final = flatten(fake.lastPayload());
        expect(final).toContain("Settings saved.");
        expect(final).toContain("I can't post in that channel.");
    });
});
