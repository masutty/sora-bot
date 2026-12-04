import { expect, test } from "bun:test";
import { PermissionFlagsBits as P } from "discord.js";
import { INVITE_PERMISSIONS } from "./bot.command";

test("the invite never asks for Administrator or Manage Server", () => {
    expect(INVITE_PERMISSIONS).not.toContain(P.Administrator);
    expect(INVITE_PERMISSIONS).not.toContain(P.ManageGuild);
});
