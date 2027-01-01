import { expect, test } from "bun:test";
import { PermissionFlagsBits as P } from "discord.js";
import { mergeAuthorPerms } from "./author-perms";
import {
    limitToBot,
    memberOverwrite,
    settableBits,
    staffOverwrites,
    ticketOverwrites,
    toDiscordOverwrites,
    toEditOptions,
} from "./overwrites";

const guild = { guild_id: "g", admin_role_ids: ["admin", "both"], staff_role_ids: ["staff", "both"] };

test("ticket overwrite set covers everyone, author, staff, admins and the bot", () => {
    const set = ticketOverwrites({ guild, type: null, authorId: "u", botId: "bot", authorPerms: mergeAuthorPerms() });
    expect(set.map((o) => o.id)).toEqual(["g", "u", "staff", "both", "admin", "bot"]);
    expect(set[0]).toEqual({ id: "g", type: "role", allow: [], deny: [P.ViewChannel] });
    expect(set[1].type).toBe("member");
    expect(set[1].deny).toContain(P.SendVoiceMessages);
    expect(set[4].allow).toContain(P.AddReactions);
    expect(set[5].allow).toEqual(expect.arrayContaining([P.ManageChannels, P.ManageMessages]));
});

test("type staff roles replace the general ones, admins stay, everyone is skipped", () => {
    const ids = staffOverwrites({ ...guild, admin_role_ids: ["admin", "g"] }, { staff_role_ids: ["billing"] }).map((o) => o.id);
    expect(ids).toEqual(["billing", "admin"]);
});

test("added members get the author allow bits and never a deny", () => {
    const o = memberOverwrite("m", mergeAuthorPerms({ attachFiles: false }));
    expect(o.deny).toEqual([]);
    expect(o.allow).toContain(P.ViewChannel);
    expect(o.allow).not.toContain(P.AttachFiles);
});

test("the bot's own overwrite never has Manage Roles: Discord refuses it to a bot that is no administrator", () => {
    const set = ticketOverwrites({ guild, type: null, authorId: "u", botId: "bot", authorPerms: mergeAuthorPerms() });
    expect(set.flatMap((o) => [...o.allow, ...o.deny])).not.toContain(P.ManageRoles);
});

test("roles missing from the guild are dropped", () => {
    const known = new Set(["staff", "admin"]);
    expect(staffOverwrites(guild, null, known).map((o) => o.id)).toEqual(["staff", "admin"]);
    const set = ticketOverwrites({ guild, type: null, authorId: "u", botId: "bot", authorPerms: mergeAuthorPerms(), knownRoleIds: known });
    expect(set.map((o) => o.id)).toEqual(["g", "u", "staff", "admin", "bot"]);
});

test("limitToBot drops the bits the bot lacks, allow and deny alike", () => {
    const set = ticketOverwrites({ guild, type: null, authorId: "u", botId: "bot", authorPerms: mergeAuthorPerms() });
    const have = ~(P.AttachFiles | P.SendVoiceMessages) & ((1n << 50n) - 1n) & ~P.Administrator;
    const { specs, dropped } = limitToBot(set, have);
    expect(dropped).toEqual(expect.arrayContaining([P.AttachFiles, P.SendVoiceMessages]));
    const bits = specs.flatMap((o) => [...o.allow, ...o.deny]);
    expect(bits).not.toContain(P.AttachFiles);
    expect(bits).not.toContain(P.SendVoiceMessages);
    expect(bits).toContain(P.ViewChannel);
    expect(limitToBot(set, P.Administrator).dropped).toEqual([]);
});

test("edit options map allowed bits to true and denied bits to false", () => {
    expect(toEditOptions({ allow: [P.ViewChannel], deny: [P.SendVoiceMessages] })).toEqual({ ViewChannel: true, SendVoiceMessages: false });
});

test("discord payload maps role and member types", () => {
    const payload = toDiscordOverwrites(
        ticketOverwrites({ guild, type: null, authorId: "u", botId: "bot", authorPerms: mergeAuthorPerms() }),
    );
    expect(payload[0].type).toBe(0);
    expect(payload[1].type).toBe(1);
});

test("a permission only the category gives the bot can't be set on a new channel", () => {
    expect(settableBits(P.ViewChannel, P.ViewChannel | P.AttachFiles)).toBe(P.ViewChannel);
    expect(settableBits(P.ViewChannel | P.AttachFiles, P.ViewChannel)).toBe(P.ViewChannel);
    expect(limitToBot([{ id: "u", type: "member", allow: [P.AttachFiles], deny: [] }], settableBits(P.Administrator, 0n)).dropped).toEqual(
        [],
    );
});
