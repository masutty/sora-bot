import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    ContainerBuilder,
    type Guild,
    MessageFlags,
    PermissionFlagsBits,
    type TextChannel,
} from "discord.js";
import { config } from "@/config";
import type { BotClient } from "@/core/bot-client";
import { isOnBotWide } from "@/core/modules/module-state";
import { getGuildPrefix } from "@/database/guild.repository";
import { addDivider, defineComponent, type RunViewOptions, runView, type ViewDefinition } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import { clickerLevel } from "../services/staff.service";

const logger = new Logger("biomehunt.welcome");

export const WELCOME_PREFIX = "biomehunt:welcome";

const ACCENT = 0x5865f2;

/**
 * The message a server gets when the bot joins. Its buttons outlive restarts (`welcomeComponent`).
 * Without `/feedback`, `ownerId` gets it by message: the first of `OWNER_IDS`, so a self-hosted bot names its own owner.
 */
export function buildWelcome(botName: string, ownerId: string | undefined = config.bot.ownerIds[0], hasFeedback = isOnBotWide("feedback")) {
    const contact = ownerId ? `\nFeedback, bugs or ideas? Send a message to <@${ownerId}>.` : "";
    const feedback = hasFeedback ? "\nFound a bug or have an idea? Use `/feedback`." : contact;
    const button = (action: string, label: string, style: ButtonStyle) =>
        new ButtonBuilder().setCustomId(`${WELCOME_PREFIX}:${action}`).setLabel(label).setStyle(style);
    const container = new ContainerBuilder()
        .setAccentColor(ACCENT)
        .addSectionComponents((section) =>
            section
                .addTextDisplayComponents((td) => td.setContent(`## Hi, I'm ${botName}\nI'm a bot for biome hunting *(bh)* servers.`))
                .setButtonAccessory(button("about", `What can ${botName} do?`, ButtonStyle.Primary)),
        )
        .addTextDisplayComponents((td) =>
            td.setContent(`Run the setup to get started.${feedback}\n-# You can also turn on other modules, like moderation and tickets.`),
        );
    addDivider(container).addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            button("setup", "Setup", ButtonStyle.Success),
            button("guide", "Hunt Guide", ButtonStyle.Secondary),
            button("modules", "Modules", ButtonStyle.Secondary),
            button("delete", "Delete this message", ButtonStyle.Danger),
        ),
    );
    return {
        flags: MessageFlags.IsComponentsV2 as const,
        components: [container],
        // Allowed so Discord sends the owner's name along: without it, a server they aren't in shows an unknown user.
        allowedMentions: ownerId ? { ...NO_PINGS, users: [ownerId] } : NO_PINGS,
    };
}

/** The private answer to "What can <bot> do?". `prefix` is the server's own. */
export function buildAbout(prefix: string) {
    const container = new ContainerBuilder()
        .setAccentColor(ACCENT)
        .addTextDisplayComponents((td) =>
            td.setContent(
                [
                    "**For members**",
                    "- **Their own channel:** they create their macro channel and get its webhook without asking staff.",
                    "- **Profile:** macro time, biomes found, badges, quotas and sessions in one place.",
                    "- **Leaderboard:** who leads the server in rare finds and macro hours.",
                    "",
                    "**For staff**",
                    "- **Forwarding:** send finds to the channels you pick, with a voting system for rare ones.",
                    "- **Delayed forwarding:** post rare biomes and merchants again some seconds later, in another channel and with another ping.",
                    "- **Quotas:** set how much members should macro and see who is keeping up.",
                    "- **Automatic channel cleanup:** remove the macro channels of inactive members, if you turn it on.",
                    "",
                    `There's more to explore. Run \`${prefix}help\` to see all the commands.`,
                ].join("\n"),
            ),
        );
    return { flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, components: [container] } as const;
}

/** The system channel, else the first text channel the bot can post in, else `null`. */
export function welcomeChannel(guild: Guild, me: NonNullable<Guild["members"]["me"]>): TextChannel | null {
    const canPost = (channel: TextChannel) =>
        channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]) ?? false;
    if (guild.systemChannel && canPost(guild.systemChannel)) return guild.systemChannel;
    const open = [...guild.channels.cache.values()]
        .filter((c): c is TextChannel => c.type === ChannelType.GuildText && canPost(c))
        .sort((a, b) => a.rawPosition - b.rawPosition);
    return open[0] ?? null;
}

/** Posts the welcome when the bot joins a server. Never throws: a server without a usable channel just gets none. */
export async function sendWelcome(client: BotClient, guild: Guild): Promise<void> {
    try {
        const me = guild.members.me ?? (await guild.members.fetchMe());
        await welcomeChannel(guild, me)?.send(buildWelcome(client.user?.displayName ?? "the bot"));
    } catch (err) {
        logger.error(err instanceof Error ? err : new Error(String(err)), { guildId: guild.id });
    }
}

export interface WelcomeViews {
    // biome-ignore lint/suspicious/noExplicitAny: only run, never read - each View keeps its own state type.
    setup(client: BotClient, guild: Guild): ViewDefinition<any, void, any>;
    // biome-ignore lint/suspicious/noExplicitAny: same as above.
    guide(client: BotClient, guild: Guild): ViewDefinition<any, void, any>;
    // biome-ignore lint/suspicious/noExplicitAny: same as above.
    modules(client: BotClient, guild: Guild): ViewDefinition<any, void, any>;
}

/** Lazy: the menus and their repositories load on the first click. */
const loadViews = async (): Promise<WelcomeViews> => {
    const { guideFor, setupFor } = await import("../views/onboarding.open");
    const { modulesFor } = await import("@/modules/core/views/modules.open");
    return { setup: setupFor, guide: guideFor, modules: (client, guild) => modulesFor(client, guild.id) };
};

/**
 * `biomehunt:welcome:<setup|about|guide|modules|delete>` - the buttons of the welcome message. Administrators and
 * the bot's administrator roles only, except `modules`: like `/modules`, it needs Discord's Administrator.
 * Menus open privately for the clicker. `views`, `viewTransport` and `prefixOf` are test seams.
 */
export function welcomeComponent(views?: WelcomeViews, viewTransport?: RunViewOptions["transportFactory"], prefixOf = getGuildPrefix) {
    return defineComponent({
        prefix: WELCOME_PREFIX,
        handle: async (interaction, parts, client) => {
            if (!interaction.isButton() || !interaction.guild) return;
            const action = parts[0] ?? "";
            const allowed =
                action === "modules"
                    ? interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
                    : clickerLevel(interaction) === "admin";
            if (!allowed) {
                await interaction.reply({ content: "Only administrators can use this.", flags: MessageFlags.Ephemeral });
                return;
            }
            if (action === "about") {
                await interaction.reply(buildAbout(await prefixOf(interaction.guild.id)));
                return;
            }
            if (action === "delete") {
                await interaction.deferUpdate();
                await interaction.message.delete();
                return;
            }
            if (action !== "setup" && action !== "guide" && action !== "modules") return;
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const view = (views ?? (await loadViews()))[action];
            await runView(
                view(client, interaction.guild),
                { level: "admin" },
                {
                    respond: (payload) => interaction.editReply(payload as never),
                    invoker: interaction.user,
                    editMessage: (message, payload) => interaction.webhook.editMessage(message, payload as never),
                    transportFactory: viewTransport,
                },
            );
        },
    });
}
