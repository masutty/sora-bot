import { expect, test } from "bun:test";
import { PermissionFlagsBits as P } from "discord.js";
import { mergeAuthorPerms } from "./author-perms";
import { memberOverwrite, staffOverwrites, ticketOverwrites, toDiscordOverwrites } from "./overwrites";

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

test("added members get the author bits", () => {
    const o = memberOverwrite("m", mergeAuthorPerms({ attachFiles: false }));
    expect(o.deny).toContain(P.AttachFiles);
    expect(o.allow).toContain(P.ViewChannel);
});

test("discord payload maps role and member types", () => {
    const payload = toDiscordOverwrites(
        ticketOverwrites({ guild, type: null, authorId: "u", botId: "bot", authorPerms: mergeAuthorPerms() }),
    );
    expect(payload[0].type).toBe(0);
    expect(payload[1].type).toBe(1);
});
