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
import type { BotClient } from "@/core/bot-client";
import { defineComponent, type RunViewOptions, runView, type ViewDefinition } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import { clickerLevel } from "../services/staff.service";

const logger = new Logger("biomehunt.welcome");

export const WELCOME_PREFIX = "biomehunt:welcome";

/** The message a server gets when the bot joins. Its buttons outlive restarts (`welcomeComponent`). */
export function buildWelcome(botName: string) {
    const container = new ContainerBuilder()
        .setAccentColor(0x5865f2)
        .addTextDisplayComponents((td) => td.setContent(`## Thanks for adding ${botName}\nThree steps and members can start macroing.`));
    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`${WELCOME_PREFIX}:setup`).setLabel("Start setup").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`${WELCOME_PREFIX}:guide`).setLabel("Open the guide").setStyle(ButtonStyle.Secondary),
    );
    return { flags: MessageFlags.IsComponentsV2 as const, components: [container, buttons], allowedMentions: NO_PINGS };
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
}

/** Lazy: the menus and their repositories load on the first click. */
const loadViews = async (): Promise<WelcomeViews> => {
    const { guideFor, setupFor } = await import("../views/onboarding.open");
    return { setup: setupFor, guide: guideFor };
};

/**
 * `biomehunt:welcome:<setup|guide>` - the buttons of the welcome message. Administrators only; opens the
 * menu privately for the clicker. `views` and `viewTransport` are test seams.
 */
export function welcomeComponent(views?: WelcomeViews, viewTransport?: RunViewOptions["transportFactory"]) {
    return defineComponent({
        prefix: WELCOME_PREFIX,
        handle: async (interaction, parts, client) => {
            if (!interaction.isButton() || !interaction.guild) return;
            if (clickerLevel(interaction) !== "admin") {
                await interaction.reply({ content: "Only administrators can use this.", flags: MessageFlags.Ephemeral });
                return;
            }
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const { setup, guide } = views ?? (await loadViews());
            const view = parts[0] === "guide" ? guide : setup;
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
