import { expect, test } from "bun:test";
import { type GuildMember, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { memberGuard, ownerGuard } from "./member-guard";

test("the member is read again on every click, so a lost permission closes the menu", async () => {
    let bits = PermissionFlagsBits.ManageChannels as bigint;
    const guild = { members: { fetch: async () => ({ permissions: new PermissionsBitField(bits) }) as unknown as GuildMember } };
    const allowed = memberGuard(guild, PermissionFlagsBits.ManageChannels);
    expect(await allowed("u")).toBe(true);
    bits = 0n;
    expect(await allowed("u")).toBe("You need **Manage Channels** to use this menu.");
    bits = PermissionFlagsBits.Administrator;
    expect(await allowed("u")).toBe(true);
    expect(await memberGuard(guild, () => false, "No.")("u")).toBe("No.");
});

test("someone who left the server is refused", async () => {
    const guild = { members: { fetch: async () => Promise.reject(new Error("Unknown Member")) } };
    expect(await memberGuard(guild, PermissionFlagsBits.ManageChannels)("u")).toContain("Manage Channels");
});

test("only bot owners pass ownerGuard", () => {
    expect(ownerGuard("nobody")).toBe("Only a bot owner can use this menu.");
});
