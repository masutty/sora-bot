import { ActionRowBuilder, type ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, SeparatorSpacingSize } from "discord.js";
import { confirm, defineView, paginationHandlers, paginationRow, type ViewDefinition, type ViewPayload } from "@/define";
import { EmbedFormatter, NO_PINGS, unix } from "@/utils/format";
import { getOrCreateGuildConfig } from "../repository/guilds.repository";
import { deleteHeldLogs, getHeldLogs } from "../repository/held-logs.repository";
import { settings } from "../settings";
import type { HeldLogRow } from "../types";

/** With `settings.heldLogs.bodyChars`, a full page stays under Discord's 4000 characters. */
export const HELD_LOGS_PER_PAGE = 5;

const ACCENT = 0xf0b232;
const RED = 0xda373c;

export interface HeldLogsDeps {
    load(guildId: string): Promise<HeldLogRow[]>;
    logChannelId(guildId: string): Promise<string | null>;
    clear(guildId: string, ids: number[]): Promise<void>;
}

export const defaultHeldLogsDeps: HeldLogsDeps = {
    load: getHeldLogs,
    logChannelId: async (guildId) => (await getOrCreateGuildConfig(guildId)).log_channel_id,
    clear: deleteHeldLogs,
};

interface HeldLogsState {
    guildId: string;
    items: HeldLogRow[];
    channelId: string | null;
    page: number;
}

const pageCount = (items: HeldLogRow[]) => Math.max(1, Math.ceil(items.length / HELD_LOGS_PER_PAGE));

function listContainer({ items, channelId, page }: HeldLogsState): ContainerBuilder {
    const container = new ContainerBuilder().setAccentColor(ACCENT);
    const channel = channelId ? `<#${channelId}>` : "Not set";
    container.addTextDisplayComponents((td) =>
        td.setContent(
            `## Logs\nProblems I couldn't post in the log channel. I keep the last ${settings.heldLogs.perGuild}.\n**Log channel:** ${channel}`,
        ),
    );
    if (items.length === 0) container.addTextDisplayComponents((td) => td.setContent("There are no logs."));
    const from = page * HELD_LOGS_PER_PAGE;
    for (const item of items.slice(from, from + HELD_LOGS_PER_PAGE)) {
        container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
        const footer = item.footer ? `\n-# ${item.footer}` : "";
        container.addTextDisplayComponents((td) =>
            td.setContent(`**${item.title}** <t:${unix(item.created_at)}:R>\n${item.body}${footer}`),
        );
    }
    return container;
}

/** `/admin logs`: what `guildLog` kept because the server has no log channel, or the bot can't post there. */
export function heldLogsView(deps: HeldLogsDeps = defaultHeldLogsDeps): ViewDefinition<HeldLogsState, void, { guildId: string }> {
    return defineView<HeldLogsState, void, { guildId: string }>({
        name: "biomehunt.held-logs",
        initial: async ({ guildId }) => {
            const [items, channelId] = await Promise.all([deps.load(guildId), deps.logChannelId(guildId)]);
            return { guildId, items, channelId, page: 0 };
        },
        render: (state, kit): ViewPayload => {
            const pages = pageCount(state.items);
            const rows: ActionRowBuilder<ButtonBuilder>[] = pages > 1 ? [paginationRow(kit, state.page, pages)] : [];
            const buttons = new ActionRowBuilder<ButtonBuilder>();
            if (state.items.length > 0)
                buttons.addComponents(kit.button("clear", (b) => b.setLabel("Delete all").setStyle(ButtonStyle.Danger)));
            buttons.addComponents(kit.button("close", (b) => b.setLabel("Close")));
            rows.push(buttons);
            return { flags: MessageFlags.IsComponentsV2, components: [listContainer(state), ...rows], allowedMentions: NO_PINGS };
        },
        on: {
            close: (c) => c.done(),
            ...paginationHandlers<HeldLogsState>({ pages: (s) => pageCount(s.items) }),
            clear: async (c) => {
                const { guildId, items } = c.state;
                await c.open(
                    confirm({
                        name: "biomehunt.held-logs-delete",
                        title: "Delete all logs?",
                        body: "-# This can't be undone.",
                        color: RED,
                        confirmLabel: "Delete",
                        confirmStyle: ButtonStyle.Danger,
                        onConfirm: async () => {
                            await deps.clear(
                                guildId,
                                items.map((i) => i.id),
                            );
                            return EmbedFormatter.success("Deleted.");
                        },
                    }),
                    undefined,
                );
                c.state.items = await deps.load(guildId);
                c.state.page = Math.min(c.state.page, pageCount(c.state.items) - 1);
            },
        },
    });
}
