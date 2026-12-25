import { ChannelType, type Client, ContainerBuilder, MessageFlags, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { config } from "@/config";
import type { BotClient } from "@/core/bot-client";
import { slashSync } from "@/core/command/slash-sync";
import { addDivider, addItems, defineView, type HandlerContext } from "@/define";
import { channelMention, NO_PINGS, userMention } from "@/utils/format";
import { Logger } from "@/utils/logging";
import type { Delivery } from "../repository/delivery.repository";
import { changeDelivery, getDelivery, targetOf } from "../services/delivery";
import { feedbackService } from "../services/feedback.service";
import { settings } from "../settings";
import { addText } from "./thread.view";

const logger = new Logger("feedback");
const P = PermissionFlagsBits;
const NEEDED = {
    "View Channel": P.ViewChannel,
    "Send Messages": P.SendMessages,
    "Attach Files": P.AttachFiles,
    "Read Message History": P.ReadMessageHistory,
};

export interface ChannelCheck {
    /** Permissions the bot doesn't have there. */
    missing: string[];
    isPublic: boolean;
}

export interface DeliveryDeps {
    get(): Delivery;
    change(change: Partial<Delivery>): Promise<void>;
    /** Null when it is not a channel the bot can see. */
    check(channelId: string): Promise<ChannelCheck | null>;
    /** Sends what was waiting. */
    flush(): Promise<void>;
    /** Shows or hides `/feedback` in Discord. */
    syncCommands(): Promise<unknown>;
    ownerId: string | undefined;
}

async function checkChannel(client: Client, channelId: string): Promise<ChannelCheck | null> {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (channel?.type !== ChannelType.GuildText) return null;
    const mine = channel.permissionsFor(await channel.guild.members.fetchMe());
    return {
        missing: Object.entries(NEEDED).flatMap(([name, flag]) => (mine.has(flag) ? [] : [name])),
        isPublic: (channel.permissionsFor(channel.guild.roles.everyone) ?? new PermissionsBitField()).has(P.ViewChannel),
    };
}

/** The settings of `/bot feedback`. */
export function deliveryView(client: Client, overrides: Partial<DeliveryDeps> = {}) {
    const deps: DeliveryDeps = {
        get: getDelivery,
        change: changeDelivery,
        check: (channelId) => checkChannel(client, channelId),
        flush: () => feedbackService(client).retryCards(),
        syncCommands: () => slashSync(client as BotClient).syncAll(),
        ownerId: config.bot.ownerIds[0],
        ...overrides,
    };
    type Ctx = HandlerContext<Delivery, void>;
    /** Both can take a while, and the settings are saved already. */
    const inBackground = (work: Promise<unknown>) =>
        void work.catch((err) => logger.error(err instanceof Error ? err : new Error(String(err))));
    const change = async (next: Partial<Delivery>) => {
        await deps.change(next);
        inBackground(deps.flush());
        return { ...deps.get() };
    };

    return defineView<Delivery, void, void>({
        name: "feedback.settings",
        initial: () => ({ ...deps.get() }),
        render: (s, kit) => {
            const target = targetOf(s, deps.ownerId);
            const place =
                target?.kind === "channel"
                    ? channelMention(target.channelId)
                    : target
                      ? `${userMention(target.userId)}'s DMs`
                      : "nowhere, it stays saved here";
            const container = addText(
                new ContainerBuilder().setAccentColor(settings.colors.waiting),
                `### Feedback settings\n**Goes to:** ${place}`,
            );
            container.addActionRowComponents(
                kit.row(
                    kit.channelSelect("channel", (select) => {
                        select.setPlaceholder("Pick a channel").setChannelTypes(ChannelType.GuildText).setMinValues(0).setMaxValues(1);
                        return s.channel_id ? select.setDefaultChannels(s.channel_id) : select;
                    }),
                ) as never,
            );
            addDivider(container);
            const item = (key: string, label: string, on: boolean) => ({
                text: `**${label}:** ${on ? "on" : "off"}`,
                button: kit.button(key, (b) => b.setLabel(on ? "Turn off" : "Turn on")),
            });
            addItems(container, [item("enabled", "Feedback", s.enabled), item("dm", "DM me when there's no channel", s.dm_owner)], {
                dividers: false,
            });
            return {
                flags: MessageFlags.IsComponentsV2,
                components: [container, kit.row(kit.button("back", (b) => b.setLabel("Back")))],
                allowedMentions: NO_PINGS,
            };
        },
        on: {
            channel: async (c: Ctx) => {
                const id = c.values[0] ?? null;
                if (id) {
                    const check = await deps.check(id);
                    if (!check) return void (await c.notify("I can't see that channel."));
                    if (check.missing.length > 0)
                        return void (await c.notify(`In ${channelMention(id)} I still need: ${check.missing.join(", ")}.`));
                    if (check.isPublic) {
                        await c.notify(
                            `Everyone in the server can see ${channelMention(id)}, including the names and screenshots people send.`,
                        );
                    }
                }
                return change({ channel_id: id });
            },
            enabled: async (c: Ctx) => {
                const next = await change({ enabled: !c.state.enabled });
                inBackground(deps.syncCommands());
                return next;
            },
            dm: (c: Ctx) => change({ dm_owner: !c.state.dm_owner }),
            back: (c: Ctx) => c.done(),
        },
    });
}
