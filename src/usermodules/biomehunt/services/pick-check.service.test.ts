import { expect, test } from "bun:test";
import { type Guild, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { pingProblem, postProblem } from "./pick-check.service";

const { MentionEveryone, Administrator, ViewChannel, SendMessages } = PermissionFlagsBits;

function guild(opts: { mentionable?: boolean; perms?: bigint; inChannel?: bigint[] } = {}) {
    const fetched: unknown[] = [];
    const fake = {
        roles: { cache: new Map([["r1", { mentionable: opts.mentionable ?? false }]]) },
        members: {
            fetch: async (options: unknown) => {
                fetched.push(options);
                return { permissions: new PermissionsBitField(opts.perms ?? 0n) };
            },
        },
        channels: {
            fetch: async (id: string) => (id === "c1" ? { permissionsFor: () => new PermissionsBitField(opts.inChannel ?? []) } : null),
        },
    };
    return { guild: fake as unknown as Guild, fetched };
}

test("a role is fine when mentionable, or with Mention Everyone or Administrator, read fresh", async () => {
    expect(await pingProblem(guild({ mentionable: true }).guild, "u1", "r1")).toBeNull();
    expect(await pingProblem(guild({ perms: MentionEveryone }).guild, "u1", "r1")).toBeNull();
    expect(await pingProblem(guild({ perms: Administrator }).guild, "u1", "r1")).toBeNull();
    const plain = guild();
    expect(await pingProblem(plain.guild, "u1", "r1")).toContain("You can't pick <@&r1>.");
    expect(plain.fetched).toEqual([{ user: "u1", force: true }]);
    expect(await pingProblem(plain.guild, "u1", "gone")).toBe("That role no longer exists.");
});

test("a channel needs both seeing it and sending there", async () => {
    expect(await postProblem(guild({ inChannel: [ViewChannel, SendMessages] }).guild, "u1", "c1")).toBeNull();
    for (const inChannel of [[ViewChannel], [SendMessages], []])
        expect(await postProblem(guild({ inChannel }).guild, "u1", "c1")).toContain("You can't pick <#c1>.");
    expect(await postProblem(guild().guild, "u1", "gone")).toBe("That channel no longer exists.");
});
