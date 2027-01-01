import { expect, test } from "bun:test";
import { type Guild, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import type { GuildRow } from "../types";
import { actorOf } from "./guard";

const member = { roles: [] as string[], permissions: 0n, missing: false };
const guild = {
    id: "g1",
    channels: { cache: new Map([["c1", { permissionsFor: () => new PermissionsBitField(PermissionFlagsBits.ViewChannel) }]]) },
    members: {
        fetch: async () => {
            if (member.missing) throw new Error("Unknown Member");
            return {
                roles: { cache: new Map(member.roles.map((r) => [r, true])) },
                permissions: new PermissionsBitField(member.permissions),
            };
        },
    },
} as unknown as Guild;
const who = actorOf(guild, "u1", async () => ({ admin_role_ids: ["admin"] }) as unknown as GuildRow);

test("Ticket Admin is read fresh from the member's roles and permissions", async () => {
    member.roles = ["admin"];
    expect(await who()).toMatchObject({ ticketAdmin: true, administrator: false });
    member.roles = [];
    expect(await who()).toMatchObject({ ticketAdmin: false, administrator: false });
    member.permissions = PermissionFlagsBits.Administrator;
    expect(await who()).toMatchObject({ ticketAdmin: true, administrator: true, mentionEveryone: true });
    expect((await who()).canSee("c1")).toBe(true);
    expect((await who()).canSee("unknown")).toBe(false);
    member.missing = true;
    expect(await who()).toMatchObject({ ticketAdmin: false, administrator: false });
});
