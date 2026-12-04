import { expect, test } from "bun:test";
import { PermissionFlagsBits as P } from "discord.js";
import { mergeAuthorPerms } from "./author-perms";
import { formatMissing, logChannelMissing, mentionWarning, panelChannelMissing, permissionName, ticketProblems } from "./bot-perms";
import { ticketOverwrites } from "./overwrites";

const guild = { guild_id: "g", admin_role_ids: ["admin"], staff_role_ids: ["staff"] };
const set = (perms = mergeAuthorPerms()) => ticketOverwrites({ guild, type: null, authorId: "u", botId: "bot", authorPerms: perms });
const ALL = Object.values(P).reduce((a, b) => a | b, 0n) & ~P.Administrator;

test("readable names split camel case", () => {
    expect(permissionName(P.ManageChannels)).toBe("Manage Channels");
    expect(permissionName(P.UseExternalEmojis)).toBe("Use External Emojis");
});

test("nothing is predicted with full permissions or Administrator", () => {
    expect(ticketProblems(ALL, set(), "Tickets")).toEqual([]);
    expect(ticketProblems(P.Administrator, set(), "Tickets")).toEqual([]);
});

test("Manage Channels and Manage Roles are the permissions a ticket cannot open without", () => {
    expect(ticketProblems(ALL & ~P.ManageChannels, set(), "Tickets")).toEqual([
        "I need **Manage Channels** in **Tickets** to open tickets.",
    ]);
    expect(ticketProblems(ALL & ~P.ManageChannels & ~P.ManageRoles, set(), "Tickets")).toEqual([
        "I need **Manage Channels** and **Manage Roles** in **Tickets** to open tickets.",
    ]);
});

test("overwrite bits the bot cannot set are listed as skipped", () => {
    expect(ticketProblems(ALL & ~P.AttachFiles & ~P.SendVoiceMessages, set(), "Tickets")).toEqual([
        "I can't set **Attach Files** and **Send Voice Messages** in **Tickets**, so tickets skip them.",
    ]);
    expect(ticketProblems(ALL & ~P.SendVoiceMessages, set(), "Tickets")).toEqual([
        "I can't set **Send Voice Messages** in **Tickets**, so tickets skip it.",
    ]);
});

test("a flag that is turned on adds its bit to the prediction", () => {
    const withMention = set(mergeAuthorPerms({ mentionEveryone: true }));
    expect(ticketProblems(ALL & ~P.MentionEveryone, withMention, "Tickets")).toEqual([
        "I can't set **Mention @everyone** in **Tickets**, so tickets skip it.",
    ]);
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
    expect(mentionWarning(roles, 0n)).toBe("I can't ping <@&1> without **Mention @everyone**.");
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
