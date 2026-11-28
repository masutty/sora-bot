import { expect, test } from "bun:test";
import { PermissionFlagsBits as P } from "discord.js";
import { mergeAuthorPerms } from "./author-perms";
import {
    formatMissing,
    logChannelMissing,
    mentionWarning,
    missingPerms,
    panelChannelMissing,
    permissionName,
    requiredBits,
} from "./bot-perms";
import { ticketOverwrites } from "./overwrites";

const guild = { guild_id: "g", admin_role_ids: ["admin"], staff_role_ids: ["staff"] };
const set = (perms = mergeAuthorPerms()) => ticketOverwrites({ guild, type: null, authorId: "u", botId: "bot", authorPerms: perms });
const ALL = Object.values(P).reduce((a, b) => a | b, 0n) & ~P.Administrator;

test("readable names split camel case", () => {
    expect(permissionName(P.ManageChannels)).toBe("Manage Channels");
    expect(permissionName(P.UseExternalEmojis)).toBe("Use External Emojis");
});

test("required bits come from the overwrites plus ManageChannels and ManageRoles", () => {
    const bits = requiredBits(set());
    expect(bits).toEqual(expect.arrayContaining([P.ManageRoles, P.ManageChannels, P.SendVoiceMessages, P.UseExternalStickers]));
});

test("nothing is missing with full permissions or Administrator", () => {
    expect(missingPerms(ALL, set())).toEqual([]);
    expect(missingPerms(P.Administrator, set())).toEqual([]);
});

test("missing names are derived from the overwrites", () => {
    expect(missingPerms(ALL & ~P.ManageChannels & ~P.AttachFiles, set())).toEqual(["Manage Channels", "Attach Files"]);
    expect(missingPerms(ALL & ~P.SendVoiceMessages, set())).toEqual(["Send Voice Messages"]);
    expect(missingPerms(ALL & ~P.ManageRoles, set())).toEqual(["Manage Roles"]);
});

test("a flag that is turned on adds its bit to the check", () => {
    const withMention = set(mergeAuthorPerms({ mentionEveryone: true }));
    expect(missingPerms(ALL & ~P.MentionEveryone, withMention)).toEqual(["Mention Everyone"]);
});

test("panel and log channel checks", () => {
    expect(panelChannelMissing(P.ViewChannel)).toEqual(["Send Messages", "Embed Links"]);
    expect(logChannelMissing(P.ViewChannel | P.SendMessages | P.EmbedLinks)).toEqual(["Attach Files"]);
    expect(logChannelMissing(P.Administrator)).toEqual([]);
});

test("mention warning only for non-mentionable roles without MentionEveryone", () => {
    const roles = [
        { id: "1", mentionable: false },
        { id: "2", mentionable: true },
    ];
    expect(mentionWarning(roles, 0n)).toBe("I can't ping <@&1> without **Mention Everyone**.");
    expect(mentionWarning(roles, P.MentionEveryone)).toBeNull();
    expect(mentionWarning([roles[1]], 0n)).toBeNull();
});

test("formatter joins names", () => {
    expect(formatMissing([], "Tickets", "open tickets")).toBeNull();
    expect(formatMissing(["Manage Channels"], "Tickets", "open tickets")).toBe(
        "I need **Manage Channels** in **Tickets** to open tickets.",
    );
    expect(formatMissing(["Manage Channels", "Attach Files"], "Tickets", "open tickets")).toBe(
        "I need **Manage Channels** and **Attach Files** in **Tickets** to open tickets.",
    );
    expect(formatMissing(["A", "B", "C"], "X", "y")).toBe("I need **A**, **B**, and **C** in **X** to y.");
});
