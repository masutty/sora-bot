import { expect, test } from "bun:test";
import { PermissionFlagsBits } from "discord.js";
import { authorOverwriteBits, mergeAuthorPerms } from "./author-perms";

test("no layers gives the defaults", () => {
    expect(mergeAuthorPerms()).toEqual({
        attachFiles: true,
        embedLinks: true,
        addReactions: true,
        externalEmojis: true,
        voiceMessages: false,
        appCommands: false,
        mentionEveryone: false,
    });
});

test("later layers win and null or invalid values are skipped", () => {
    const merged = mergeAuthorPerms({ attachFiles: false }, null, { voiceMessages: true, embedLinks: "x" as unknown as boolean });
    expect(merged.attachFiles).toBe(false);
    expect(merged.voiceMessages).toBe(true);
    expect(merged.embedLinks).toBe(true);
});

test("default bits allow the base set and deny the off flags", () => {
    const { allow, deny } = authorOverwriteBits(mergeAuthorPerms());
    expect(allow).toContain(PermissionFlagsBits.ViewChannel);
    expect(allow).toContain(PermissionFlagsBits.SendMessages);
    expect(allow).toContain(PermissionFlagsBits.ReadMessageHistory);
    expect(allow).toContain(PermissionFlagsBits.UseExternalStickers);
    expect(deny).toEqual([
        PermissionFlagsBits.SendVoiceMessages,
        PermissionFlagsBits.UseApplicationCommands,
        PermissionFlagsBits.MentionEveryone,
    ]);
});

test("an off flag never also appears in allow", () => {
    const { allow, deny } = authorOverwriteBits(mergeAuthorPerms({ externalEmojis: false }));
    expect(deny).toContain(PermissionFlagsBits.UseExternalEmojis);
    expect(allow).not.toContain(PermissionFlagsBits.UseExternalEmojis);
});
