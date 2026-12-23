import { expect, test } from "bun:test";
import { type ContainerBuilder, SlashCommandBuilder } from "discord.js";
import type { CommandDefinition } from "../../types";
import { buildHelpContainer, buildUsagePayload } from "./command-usage";

const cmd = {
    name: "bot",
    description: "Bot tools",
    subcommandModes: { db: "slash", run: "prefix" },
    options: new SlashCommandBuilder()
        .setName("bot")
        .setDescription("Bot tools")
        .addSubcommand((s) => s.setName("status").setDescription("Show status"))
        .addSubcommand((s) => s.setName("db").setDescription("DB stats"))
        .addSubcommand((s) => s.setName("run").setDescription("Run code")),
} as CommandDefinition;

const text = (c: ContainerBuilder | null) => JSON.stringify(c?.toJSON());

test("prefix usage lists only subcommands available on prefix", () => {
    const usage = text(buildHelpContainer("!", cmd, [], false, "prefix"));
    expect(usage).toContain("!bot status");
    expect(usage).toContain("!bot run");
    expect(usage).not.toContain("!bot db");
});

test("slash usage lists only subcommands available on slash", () => {
    const usage = text(buildHelpContainer("/", cmd, [], false, "slash"));
    expect(usage).toContain("/bot db");
    expect(usage).not.toContain("/bot run");
});

test("usage for a group with nothing available in the mode falls back to the summary", () => {
    const grouped = {
        name: "g",
        description: "G",
        subcommandModes: { cfg: "slash" },
        options: new SlashCommandBuilder()
            .setName("g")
            .setDescription("G")
            .addSubcommand((s) => s.setName("show").setDescription("Show"))
            .addSubcommandGroup((gr) =>
                gr
                    .setName("cfg")
                    .setDescription("Cfg")
                    .addSubcommand((s) => s.setName("set").setDescription("Set")),
            ),
    } as CommandDefinition;
    const payload = buildUsagePayload(grouped, "!", "cfg", "prefix", false);
    expect(JSON.stringify(payload)).toContain("!g show");
});

test("the detail ends with the other names and who can use it", async () => {
    const { PermissionFlagsBits } = await import("discord.js");
    const def = { name: "cases", description: "List cases.", permissions: [PermissionFlagsBits.ModerateMembers] } as CommandDefinition;
    expect(text(buildHelpContainer("s!", def, [], false, "prefix", ["modlogs"]))).toContain(
        "Also works as `s!modlogs`.\\nNeeds Timeout Members.",
    );
    expect(text(buildHelpContainer("s!", { ...def, access: "Needs a moderator role." }, [], false, "prefix"))).toContain(
        "Needs a moderator role.",
    );
    expect(text(buildHelpContainer("s!", { ...def, botOwnerOnly: true }, [], false, "prefix"))).toContain(
        "Only my developers can use this.",
    );
    expect(text(buildHelpContainer("s!", { name: "ping", description: "Pong." } as CommandDefinition, [], false, "prefix"))).not.toContain(
        "Needs",
    );
});

test("usage shows an attachment option", () => {
    const make = {
        name: "make",
        description: "Make",
        options: new SlashCommandBuilder()
            .setName("make")
            .setDescription("Make")
            .addSubcommand((s) =>
                s
                    .setName("gif")
                    .setDescription("GIF")
                    .addAttachmentOption((o) => o.setName("image").setDescription("The image").setRequired(true)),
            ),
    } as CommandDefinition;
    expect(text(buildHelpContainer("/", make, [], false, "slash"))).toContain("/make gif <image>");
});
