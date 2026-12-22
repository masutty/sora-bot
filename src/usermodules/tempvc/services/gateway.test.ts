import { expect, test } from "bun:test";
import { ChannelType, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import { defaultConfig } from "../settings";
import { createGateway } from "./gateway";

const copying = defaultConfig("g");
const plain = { ...copying, flags: { COPY_GENERATOR: false, OWNER_PERMS: false } };

const codeError = (code: number) => Object.assign(new Error(`code ${code}`), { code });

function setup(opts: { createErrors?: Error[]; deleteError?: Error; perms?: bigint; guildPerms?: bigint; at?: string } = {}) {
    const created: Record<string, unknown>[] = [];
    const voice: unknown[] = [];
    const errors = [...(opts.createErrors ?? [])];
    const generator = {
        id: "gen",
        type: ChannelType.GuildVoice,
        parentId: "cat",
        bitrate: 64_000,
        userLimit: 2,
        permissionOverwrites: { cache: { map: (fn: (o: unknown) => unknown) => [fn({ id: "r", type: 0, allow: 1n, deny: 2n })] } },
        isVoiceBased: () => true,
        isDMBased: () => false,
        members: new Map(),
        delete: async () => {
            if (opts.deleteError) throw opts.deleteError;
        },
    };
    const guild = {
        id: "g",
        available: true,
        channels: {
            cache: new Map([["gen", generator]]),
            create: async (o: Record<string, unknown>) => {
                created.push(o);
                const err = errors.shift();
                if (err) throw err;
                return { id: "new" };
            },
        },
        voiceStates: {
            cache: new Map([
                [
                    "u",
                    {
                        channelId: opts.at ?? null,
                        setChannel: async (id: string) => voice.push(id),
                        disconnect: async () => voice.push("out"),
                    },
                ],
            ]),
        },
        members: {
            me: {
                id: "me",
                permissions: new PermissionsBitField(opts.guildPerms ?? PermissionFlagsBits.Administrator),
                permissionsIn: () => new PermissionsBitField(opts.perms ?? 0n),
            },
        },
    };
    const client = {
        guilds: { cache: new Map([["g", guild]]) },
        channels: { cache: new Map([["gen", generator]]) },
    } as unknown as BotClient;
    return { gateway: createGateway(client), created, voice };
}

const input = { guildId: "g", generatorId: "gen", name: "Ana", copyGenerator: true };

test("copying passes the generator's category, bitrate, limit and overwrites", async () => {
    const { gateway, created } = setup();
    expect(await gateway.createChannel(input)).toBe("new");
    expect(created[0]).toMatchObject({ name: "Ana", type: ChannelType.GuildVoice, parent: "cat", bitrate: 64_000, userLimit: 2 });
    const overwrites = created[0]?.permissionOverwrites as { id: string; type: number; allow: bigint; deny: bigint }[];
    expect(overwrites[0]).toEqual({ id: "r", type: 0, allow: 1n, deny: 2n });
    // The bot keeps its own access, or it could not move anyone in or delete the channel later.
    expect(overwrites[1]).toMatchObject({ id: "me", type: 1, deny: 0n });
    expect((overwrites[1]?.allow ?? 0n) & PermissionFlagsBits.Connect).toBe(PermissionFlagsBits.Connect);
});

test("without copying only the category is kept", async () => {
    const { gateway, created } = setup();
    await gateway.createChannel({ ...input, copyGenerator: false });
    expect(created[0]).toEqual({ name: "Ana", type: ChannelType.GuildVoice, parent: "cat" });
});

test("refused overwrites are dropped once; any other error is thrown", async () => {
    const denied = setup({ createErrors: [codeError(50013)] });
    expect(await denied.gateway.createChannel(input)).toBe("new");
    expect(denied.created[1]).not.toHaveProperty("permissionOverwrites");
    const full = setup({ createErrors: [codeError(30013)] });
    await expect(full.gateway.createChannel(input)).rejects.toThrow("30013");
    expect(full.created).toHaveLength(1);
});

test("deleting a channel that is already gone is fine", async () => {
    await setup({ deleteError: codeError(10003) }).gateway.deleteChannel("g", "gen");
    await setup().gateway.deleteChannel("g", "unknown");
    await expect(setup({ deleteError: codeError(50013) }).gateway.deleteChannel("g", "gen")).rejects.toThrow("50013");
});

test("missingPerms names what is missing", () => {
    expect(setup().gateway.missingPerms("g", "gen", copying)).toHaveLength(5);
    expect(setup({ perms: PermissionFlagsBits.Administrator }).gateway.missingPerms("g", "gen", copying)).toEqual([]);
    const some = setup({ perms: PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers | PermissionFlagsBits.ViewChannel });
    expect(some.gateway.missingPerms("g", "gen", plain)).toEqual(["Connect"]);
});

test("an unknown or unavailable server is not ready, and a gone channel has no members", () => {
    const { gateway } = setup();
    expect(gateway.guildReady("g")).toBe(true);
    expect(gateway.guildReady("other")).toBe(false);
    expect(gateway.members("g", "gen")).toEqual([]);
    expect(gateway.members("g", "gone")).toBeNull();
});

test("move and disconnect only touch a member who is still where they were", async () => {
    const ana = { id: "u", guildId: "g", userName: "ana", displayName: "Ana", isStaff: false, isBot: false };
    const here = setup({ at: "gen" });
    expect(await here.gateway.move(ana, "gen", "new")).toBe(true);
    await here.gateway.disconnect(ana, "gen");
    expect(here.voice).toEqual(["new", "out"]);
    const elsewhere = setup({ at: "general" });
    expect(await elsewhere.gateway.move(ana, "gen", "new")).toBe(false);
    await elsewhere.gateway.disconnect(ana, "gen");
    expect(elsewhere.voice).toEqual([]);
});

test("the bot only gives itself permissions it has, or Discord would refuse the whole copy", async () => {
    const { gateway, created } = setup({ guildPerms: PermissionFlagsBits.Connect | PermissionFlagsBits.ManageChannels });
    await gateway.createChannel(input);
    const own = (created[0]?.permissionOverwrites as { allow: bigint }[])[1];
    expect(own?.allow).toBe(PermissionFlagsBits.Connect | PermissionFlagsBits.ManageChannels);
});

test("a permission the bot has only in the generator is missing when channels are copied from it", () => {
    const { gateway } = setup({ perms: PermissionFlagsBits.Administrator, guildPerms: PermissionFlagsBits.Connect });
    expect(gateway.missingPerms("g", "gen", copying)).toContain("Move Members");
    expect(gateway.missingPerms("g", "gen", plain)).toEqual([]);
});

function ownerSetup(old?: { allow: bigint; deny: bigint }) {
    const calls: unknown[] = [];
    const overwrite = old && {
        allow: new PermissionsBitField(old.allow),
        deny: new PermissionsBitField(old.deny),
        delete: async () => void calls.push("delete"),
    };
    const channel = {
        isVoiceBased: () => true,
        permissionOverwrites: {
            cache: new Map(overwrite ? [["ana", overwrite]] : []),
            edit: async (id: string, perms: unknown) => void calls.push([id, perms]),
        },
    };
    const guild = {
        channels: { cache: new Map([["vc", channel]]) },
        members: { me: { permissions: new PermissionsBitField(PermissionFlagsBits.MoveMembers) } },
    };
    const gateway = createGateway({ guilds: { cache: new Map([["g", guild]]) } } as unknown as BotClient);
    return { gateway, calls };
}

test("the new owner gets only what the bot has, and the old one loses theirs", async () => {
    const t = ownerSetup({ allow: PermissionFlagsBits.MoveMembers, deny: 0n });
    await t.gateway.setOwnerPerms("g", "vc", { from: "ana", to: "kiko", perms: ["MoveMembers", "ManageMessages"] });
    expect(t.calls).toEqual(["delete", ["kiko", { MoveMembers: true }]]);
    expect(t.gateway.lacks("g", ["MoveMembers", "ManageMessages"])).toEqual(["Manage Messages"]);
});

test("an old owner's other permissions in the channel are kept", async () => {
    const t = ownerSetup({ allow: PermissionFlagsBits.MoveMembers | PermissionFlagsBits.Connect, deny: 0n });
    await t.gateway.setOwnerPerms("g", "vc", { from: "ana", to: "kiko", perms: [] });
    expect(t.calls).toEqual([["ana", { MoveMembers: null }]]);
});

test("owner permissions need Manage Permissions even when nothing is copied", () => {
    const perms =
        PermissionFlagsBits.ManageChannels |
        PermissionFlagsBits.MoveMembers |
        PermissionFlagsBits.ViewChannel |
        PermissionFlagsBits.Connect;
    const { gateway } = setup({ perms });
    expect(gateway.missingPerms("g", "gen", plain)).toEqual([]);
    expect(gateway.missingPerms("g", "gen", { ...plain, flags: { COPY_GENERATOR: false } })).toHaveLength(1);
});
