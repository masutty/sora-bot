import { type ActionRowBuilder, type ButtonBuilder, ButtonStyle, ChannelType, ContainerBuilder, MessageFlags } from "discord.js";
import { addDivider, addItems, type Item, paginationRow, type RenderKit, type ViewRender } from "@/define";
import { cut, formatTime, NO_PINGS, unix } from "@/utils/format";
import { fillTemplate } from "../services/naming";
import { flagOn, settings } from "../settings";
import type { BlockRow } from "../types";
import type { SettingsState } from "./settings.view";

/** Rows per page on the Generators, Channel names and Blocked members screens. */
export const PER_PAGE = 5;

/** What the list on the screen being shown holds; empty on screens without one. */
function listed(s: SettingsState): readonly unknown[] {
    if (s.screen === "generators") return s.generators;
    if (s.screen === "names") return s.config.name_mode === "members" ? s.names : [];
    return s.screen === "blocks" ? s.blocks : [];
}

export const pageCount = (s: SettingsState): number => Math.max(1, Math.ceil(listed(s).length / PER_PAGE));

const onPage = <T>(rows: readonly T[], page: number): T[] => rows.slice(page * PER_PAGE, (page + 1) * PER_PAGE);
const heading = (text: string) =>
    new ContainerBuilder().setAccentColor(settings.accentColor).addTextDisplayComponents((td) => td.setContent(text));
const compact = { dividers: false, notesBeside: true };

function screen(container: ContainerBuilder, s: SettingsState, kit: RenderKit): ViewRender {
    const pages = pageCount(s);
    const pager: ActionRowBuilder<ButtonBuilder>[] = pages > 1 ? [paginationRow(kit, s.page, pages)] : [];
    return { flags: MessageFlags.IsComponentsV2, components: [container, ...pager], allowedMentions: NO_PINGS };
}

const labeled = (kit: RenderKit, key: string, label: string, style = ButtonStyle.Secondary) =>
    kit.button(key, (b) => b.setLabel(label).setStyle(style));
const backRow = (kit: RenderKit) => kit.row(labeled(kit, "back", "Back"));
const limit = (value: number | null) => (value === null ? "no limit" : String(value));

function main(s: SettingsState, kit: RenderKit): ViewRender {
    const { config } = s;
    const edit = (target: string) => labeled(kit, `open:${target}`, "Edit");
    const groups: Item[][] = [
        [
            {
                text: `**Generators:** ${s.generators.length || "none"}`,
                button: edit("generators"),
                note: "-# Voice channels that create a new channel when someone joins.",
            },
            {
                text: `**Channel names:** ${config.name_mode === "server" ? "set by the server" : "members choose"}`,
                button: edit("names"),
                note: "-# Who decides what each new channel is called.",
            },
        ],
        [
            {
                text: `**Channels per member:** ${limit(config.member_limit)}`,
                button: labeled(kit, "memberLimit", "Edit"),
                note: "-# How many channels one member can own at the same time.",
            },
            {
                text: `**Channels in the server:** ${limit(config.server_limit)}`,
                button: labeled(kit, "serverLimit", "Edit"),
                note: "-# How many temporary channels can be open at the same time.",
            },
            {
                text: `**Delete when empty:** ${config.empty_delay_s === 0 ? "right away" : `after ${formatTime(config.empty_delay_s)}`}`,
                button: labeled(kit, "emptyDelay", "Edit"),
                note: "-# A short wait keeps the channel when someone's connection drops.",
            },
        ],
        [
            {
                text: `**Blocked members:** ${s.blocks.length || "none"}`,
                button: edit("blocks"),
                note: "-# Members who can't create channels.",
            },
            {
                text: `**Alert channel:** ${config.alert_channel_id ? `<#${config.alert_channel_id}>` : "Not set"}`,
                button: edit("alert"),
                note: "-# Where staff see blocks and channels I couldn't create.",
            },
        ],
        [{ text: "**Flags**", button: edit("flags"), note: "-# Optional features you can turn on or off." }],
    ];
    const container = heading("## Temp voice settings");
    for (const group of groups) addItems(addDivider(container), group, compact);
    addDivider(container).addActionRowComponents(kit.row(labeled(kit, "close", "Close")));
    return screen(container, s, kit);
}

function generators(s: SettingsState, kit: RenderKit): ViewRender {
    const container = heading(s.generators.length ? "## Generators" : "## Generators\nNo generators.");
    if (s.generators.length) addDivider(container);
    addItems(
        container,
        onPage(s.generators, s.page).map(({ id, missing }, i) => ({
            text: `<#${id}>`,
            button: labeled(kit, `removeGenerator:${i}`, "Remove", ButtonStyle.Danger),
            note: missing.length ? `-# ⚠️ I need ${missing.map((name) => `**${name}**`).join(", ")} there.` : undefined,
        })),
        compact,
    );
    addDivider(container).addActionRowComponents(
        kit.row(kit.channelSelect("addGenerator", (c) => c.setChannelTypes(ChannelType.GuildVoice).setPlaceholder("Add a generator"))),
        backRow(kit),
    );
    return screen(container, s, kit);
}

function names(s: SettingsState, kit: RenderKit): ViewRender {
    const { config } = s;
    const byServer = config.name_mode === "server";
    const example = fillTemplate(config.name_template, { ...s.viewer, number: 1 }, flagOn(config, "BLOCK_LINKS_IN_NAMES"));
    const container = addDivider(heading("## Channel names"));
    addItems(
        container,
        [
            {
                text: `**Mode:** ${byServer ? "set by the server" : "members choose"}`,
                button: labeled(kit, "mode", byServer ? "Let members choose" : "Set by the server"),
                note: byServer ? "-# Every channel uses the name below." : "-# Members pick the name of their next channels.",
            },
            {
                text: `**${byServer ? "Name" : "Default name"}:** \`${config.name_template}\``,
                button: labeled(kit, "template", "Edit"),
                note: `-# For you this makes "${example}".`,
            },
        ],
        compact,
    );
    container.addTextDisplayComponents((td) =>
        td.setContent(
            "`{user_name}` username\n`{user_display}` name shown in this server\n`{user_id}` user ID\n`{number}` lowest number not in use\n`{number+2}` the same, starting at 3",
        ),
    );
    if (!byServer) {
        addDivider(container).addTextDisplayComponents((td) =>
            td.setContent(s.names.length ? "**Saved names**" : "**Saved names**\nNo saved names."),
        );
        addItems(
            container,
            onPage(s.names, s.page).map((row, i) => ({
                text: `<@${row.user_id}>\n${row.name}`,
                button: labeled(kit, `clearName:${i}`, "Clear"),
            })),
            compact,
        );
    }
    addDivider(container).addActionRowComponents(backRow(kit));
    return screen(container, s, kit);
}

function alertChannel(s: SettingsState, kit: RenderKit): ViewRender {
    const current = s.config.alert_channel_id;
    const select = kit.channelSelect("alert", (c) => {
        c.setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(0).setMaxValues(1).setPlaceholder("Not set");
        return current ? c.setDefaultChannels(current) : c;
    });
    return screen(heading("## Alert channel").addActionRowComponents(kit.row(select), backRow(kit)), s, kit);
}

function blockItem(block: BlockRow, button: ButtonBuilder): Item {
    const until = block.expires_at ? `Until <t:${unix(block.expires_at)}:f>` : "Permanent";
    const reason = block.reason ? `\n${cut(block.reason, settings.maxReason)}` : "";
    return {
        text: `<@${block.user_id}>${reason}`,
        button,
        note: `-# ${until}, by ${block.blocked_by ? `<@${block.blocked_by}>` : "Antispam"}`,
    };
}

function blocks(s: SettingsState, kit: RenderKit): ViewRender {
    const container = heading(s.blocks.length ? "## Blocked members" : "## Blocked members\nNobody is blocked.");
    if (s.blocks.length) addDivider(container);
    addItems(
        container,
        onPage(s.blocks, s.page).map((block, i) => blockItem(block, labeled(kit, `unblock:${i}`, "Unblock"))),
        compact,
    );
    addDivider(container).addActionRowComponents(
        kit.row(kit.userSelect("addBlock", (u) => u.setPlaceholder("Block a member"))),
        backRow(kit),
    );
    return screen(container, s, kit);
}

const SCREENS = { main, generators, names, alert: alertChannel, blocks };

export type ScreenName = keyof typeof SCREENS;

export function renderSettings(s: SettingsState, kit: RenderKit): ViewRender {
    return SCREENS[s.screen](s, kit);
}
