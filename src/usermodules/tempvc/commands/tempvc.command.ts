import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { defineCommand, type GuildCommandContext, memberGuard, UserFacingError } from "@/define";
import { CommandCategory } from "@/types";
import { EmbedFormatter, NO_PINGS, unix } from "@/utils/format";
import { blockSeconds } from "../services/block-duration";
import type { RoomService } from "../services/room.service";
import { tempVcRuntime } from "../services/runtime";
import { state } from "../services/state";
import { settings } from "../settings";
import { TempVcError } from "../types";
import { flagsView } from "../views/flags.view";
import { generatorView } from "../views/generator.view";
import { buildSettingsDeps, settingsView } from "../views/settings.view";

/** What the command needs that would otherwise be a Discord or database call, injected so its tests never hit either. */
export interface TempVcCommandDeps {
    openSettings(ctx: GuildCommandContext): Promise<unknown>;
    openFlags(ctx: GuildCommandContext): Promise<unknown>;
    openGenerator(ctx: GuildCommandContext, channelId: string): Promise<unknown>;
    isTempChannel(channelId: string): boolean;
    service: Pick<RoomService, "rename" | "block" | "unblock">;
}

/** The rule of `requireStaff`, asked again on every click. */
const staffOnly = (c: GuildCommandContext) => memberGuard(c.guild, PermissionFlagsBits.ManageChannels);

const defaultDeps = (ctx: GuildCommandContext): TempVcCommandDeps => ({
    openSettings: (c) => c.open({ ...settingsView(buildSettingsDeps(c)), allowed: staffOnly(c) }, undefined, { ephemeral: true }),
    async openFlags(c) {
        const { getConfig, updateConfig, lacks, setterLacks } = buildSettingsDeps(c);
        const view = flagsView({ save: updateConfig, lacks, setterLacks }, { back: false });
        await c.open({ ...view, allowed: staffOnly(c) }, await getConfig(), { ephemeral: true });
    },
    openGenerator: (c, channelId) =>
        c.open({ ...generatorView(buildSettingsDeps(c)), allowed: staffOnly(c) }, channelId, { ephemeral: true }),
    isTempChannel: (channelId) => state.channel(channelId) !== undefined,
    service: tempVcRuntime(ctx.client).service,
});

/** Checked per subcommand: `rename` is for everyone, so the command itself can't require it. */
function requireStaff(ctx: GuildCommandContext, what: string): void {
    if (!ctx.member.permissions.has(PermissionFlagsBits.ManageChannels))
        throw new UserFacingError(`You need **Manage Channels** to ${what}.`);
}

const MENTION_AT_END = /(?:^|\s)<@!?(\d+)>$/;

/** The new name and whose channel. On prefix the name may have spaces, with the member as a mention at the end. */
async function renameTarget(ctx: GuildCommandContext): Promise<{ name: string; targetId: string }> {
    const { args } = ctx;
    if (ctx.raw.kind === "prefix" && !args.isNamed("name") && !args.isNamed("member")) {
        const typed = [args.getString("name"), args.getString("member")].filter(Boolean).join(" ");
        const targetId = MENTION_AT_END.exec(typed)?.[1];
        return { name: typed.replace(MENTION_AT_END, ""), targetId: targetId ?? ctx.user.id };
    }
    const member = await args.getUser("member");
    return { name: args.getString("name", true), targetId: member?.id ?? ctx.user.id };
}

/** On prefix, a first word that is no duration starts the reason; on slash it is a mistake. */
function blockTerms(ctx: GuildCommandContext): { seconds: number | null; reason: string | null } {
    const duration = ctx.args.getString("duration");
    const reason = ctx.args.getString("reason");
    const seconds = duration ? blockSeconds(duration) : null;
    if (duration && seconds === null) {
        if (ctx.raw.kind === "slash" || ctx.args.isNamed("duration"))
            throw new TempVcError("I can't read that duration. Try `2h` or `7d`.");
        return { seconds, reason: [duration, reason].filter(Boolean).join(" ").slice(0, settings.maxReason) };
    }
    return { seconds, reason: reason?.trim().slice(0, settings.maxReason) || null };
}

async function requireUser(ctx: GuildCommandContext) {
    const user = await ctx.args.getUser("member");
    if (!user) throw new TempVcError("Tell me which member.");
    return user;
}

export async function runTempVc(ctx: GuildCommandContext, deps: TempVcCommandDeps): Promise<void> {
    const guildId = ctx.guild.id;
    const say = (payload: ReturnType<typeof EmbedFormatter.success>) =>
        ctx.reply({ ...payload, allowedMentions: NO_PINGS }, { ephemeral: true });

    switch (ctx.args.getSubcommand()) {
        case "rename": {
            const { name: typed, targetId } = await renameTarget(ctx);
            const own = targetId === ctx.user.id;
            if (!own) requireStaff(ctx, "name someone else's channel");
            await ctx.defer({ ephemeral: true });
            const name = await deps.service.rename({ guildId, targetId, name: typed });
            const whose = own ? "Your" : `<@${targetId}>'s`;
            await say(EmbedFormatter.success(`${whose} next channel will be called **${name}**.`));
            return;
        }
        case "block": {
            requireStaff(ctx, "block members");
            const user = await requireUser(ctx);
            if (user.bot) throw new TempVcError("A bot never creates channels, so there is nothing to block.");
            const { seconds, reason } = blockTerms(ctx);
            await ctx.defer({ ephemeral: true });
            await deps.service.block({ guildId, userId: user.id, by: ctx.user.id, seconds, reason });
            const until = seconds === null ? "" : ` until <t:${unix(new Date(Date.now() + seconds * 1000))}:f>`;
            await say(EmbedFormatter.success(`<@${user.id}> can't create voice channels${until}.`));
            return;
        }
        case "unblock": {
            requireStaff(ctx, "unblock members");
            const user = await requireUser(ctx);
            if (!(await deps.service.unblock({ guildId, userId: user.id, by: ctx.user.id })))
                throw new TempVcError(`<@${user.id}> isn't blocked.`);
            await say(EmbedFormatter.success(`<@${user.id}> can create voice channels again.`));
            return;
        }
        case "flags":
            requireStaff(ctx, "open the flags");
            await deps.openFlags(ctx);
            return;
        case "generator": {
            requireStaff(ctx, "change the generators");
            const channel = await ctx.args.getChannel("channel");
            if (channel?.type !== ChannelType.GuildVoice) throw new TempVcError("Pick a voice channel.");
            if (deps.isTempChannel(channel.id)) throw new TempVcError("That is a temporary channel, so it can't be a generator.");
            await deps.openGenerator(ctx, channel.id);
            return;
        }
        default:
            requireStaff(ctx, "open the settings");
            await deps.openSettings(ctx);
    }
}

export default defineCommand({
    name: "tempvc",
    description: "Voice channels created when someone joins.",
    category: CommandCategory.UTILITY,
    showOnHelp: true,
    guildOnly: true,
    onMissingSubcommand: "run",
    options: new SlashCommandBuilder()
        .addSubcommand((s) =>
            s
                .setName("rename")
                .setDescription("Set the name of your next channels.")
                .addStringOption((o) => o.setName("name").setDescription("Name").setMaxLength(settings.maxName).setRequired(true))
                .addUserOption((o) => o.setName("member").setDescription("Whose channels (needs Manage Channels)")),
        )
        .addSubcommand((s) => s.setName("settings").setDescription("Open the temp voice settings."))
        .addSubcommand((s) =>
            s
                .setName("generator")
                .setDescription("Choose whether a voice channel creates new channels.")
                .addChannelOption((o) =>
                    o.setName("channel").setDescription("Voice channel").addChannelTypes(ChannelType.GuildVoice).setRequired(true),
                ),
        )
        .addSubcommand((s) => s.setName("flags").setDescription("Turn optional features on or off."))
        .addSubcommand((s) =>
            s
                .setName("block")
                .setDescription("Stop a member from creating channels.")
                .addUserOption((o) => o.setName("member").setDescription("Member").setRequired(true))
                .addStringOption((o) => o.setName("duration").setDescription("2h, 7d (empty = permanent)").setMaxLength(20))
                .addStringOption((o) => o.setName("reason").setDescription("Shown to the member").setMaxLength(settings.maxReason)),
        )
        .addSubcommand((s) =>
            s
                .setName("unblock")
                .setDescription("Let a member create channels again.")
                .addUserOption((o) => o.setName("member").setDescription("Member").setRequired(true)),
        ),

    async run(ctx) {
        await runTempVc(ctx, defaultDeps(ctx));
    },
});
