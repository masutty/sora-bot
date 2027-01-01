import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ContainerBuilder, MessageFlags } from "discord.js";
import { addDivider, type RenderKit, type ViewRender } from "@/define";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import type { PostedPanel } from "../services/setup.service";
import { settings } from "../settings";
import { NOT_SET, shortRoles, warningLines } from "./limits";
import type { SetupState } from "./setup.view";

const GREEN = 0x248046;
const TEXT_CHANNELS = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

const newContainer = (color: number = settings.accentColor) => new ContainerBuilder().setAccentColor(color);
const text = (box: ContainerBuilder, content: string) => box.addTextDisplayComponents((td) => td.setContent(content));

function step(n: number, title: string): ContainerBuilder {
    const box = newContainer();
    text(box, `**Setup** ${n} of 3`);
    addDivider(box);
    text(box, title);
    return box;
}

function channelSelect(kit: RenderKit, key: string, types: ChannelType[], placeholder: string, value: string | null) {
    return kit.row(
        kit.channelSelect(key, (c) => {
            c.setChannelTypes(...types)
                .setMinValues(0)
                .setMaxValues(1)
                .setPlaceholder(placeholder);
            return value ? c.setDefaultChannels(value) : c;
        }),
    );
}

const next = (kit: RenderKit, label: string, disabled: boolean) =>
    kit.button("next", (b) => b.setLabel(label).setStyle(ButtonStyle.Primary).setDisabled(disabled));
/** Makes one thing, and only while it is empty. */
const create = (kit: RenderKit, what: string, label: string, disabled: boolean) =>
    kit.button(`create-${what}`, (b) => b.setLabel(label).setDisabled(disabled));
const plain = (kit: RenderKit, key: string, label: string) => kit.button(key, (b) => b.setLabel(label));

function placeScreen(s: SetupState, kit: RenderKit): ViewRender["components"] {
    const box = step(1, "## Where tickets go");
    const place = (title: string, what: string, label: string, set: boolean) =>
        box.addSectionComponents((section) =>
            section.addTextDisplayComponents((td) => td.setContent(title)).setButtonAccessory(create(kit, what, label, set)),
        );
    place("**Category**\nNew tickets are created in this category.", "category", "Create category", Boolean(s.categoryId));
    box.addActionRowComponents(channelSelect(kit, "category", [ChannelType.GuildCategory], NOT_SET, s.categoryId));
    place("**Panel channel**\nMembers open tickets from a panel posted here.", "panelChannel", "Create channel", Boolean(s.panelChannelId));
    box.addActionRowComponents(channelSelect(kit, "panelChannel", TEXT_CHANNELS, NOT_SET, s.panelChannelId));
    return [
        box,
        kit.row(next(kit, "Next", !s.categoryId && !s.panelChannelId), plain(kit, "skip", "Skip"), plain(kit, "cancel", "Cancel")),
    ];
}

function staffScreen(s: SetupState, kit: RenderKit): ViewRender["components"] {
    const box = step(2, "## Who answers\nThese roles see and answer tickets. You can add Ticket Admin roles in settings.");
    box.addActionRowComponents(
        kit.row(
            kit.roleSelect("staff", (r) => {
                r.setMinValues(0).setMaxValues(25).setPlaceholder(NOT_SET);
                return s.staffRoleIds.length > 0 ? r.setDefaultRoles(...s.staffRoleIds.slice(0, 25)) : r;
            }),
        ),
    );
    return [
        box,
        kit.row(
            next(kit, "Next", s.staffRoleIds.length === 0),
            create(kit, "staff", "Create role", s.staffRoleIds.length > 0),
            plain(kit, "skip", "Skip"),
            plain(kit, "back", "Back"),
        ),
    ];
}

function logScreen(s: SetupState, kit: RenderKit): ViewRender["components"] {
    const box = step(3, "## Log channel\nTicket events and transcripts are posted here. Pick one only staff can see.");
    box.addActionRowComponents(channelSelect(kit, "log", TEXT_CHANNELS, NOT_SET, s.logChannelId));
    return [
        box,
        kit.row(
            next(kit, "Finish", !s.logChannelId),
            create(kit, "log", "Create channel", Boolean(s.logChannelId)),
            plain(kit, "skip", "Skip"),
            plain(kit, "back", "Back"),
        ),
    ];
}

function panelLine(panel: PostedPanel): string {
    if (panel.ok) return `✅ **Panel** posted in <#${panel.channelId}>`;
    if (!panel.postedIn) return `⚠️ **Panel** not posted. ${panel.reason}`;
    const what = panel.postedIn === panel.channelId ? "update the one in" : "move it from";
    return `⚠️ **Panel** I couldn't ${what} <#${panel.postedIn}>. ${panel.reason}`;
}

function doneScreen(s: SetupState, kit: RenderKit): ViewRender["components"] {
    const done = s.done;
    if (!done) return [];
    const { panel, guild, warnings } = done;
    const box = newContainer(GREEN);
    text(box, panel.ok && warnings.length === 0 ? "## Setup is done\nMembers can open tickets now." : "## Setup is done");
    addDivider(box);
    text(
        box,
        [
            guild.default_category_id
                ? `✅ **Category** <#${guild.default_category_id}>`
                : "⚠️ **Category** not set, tickets are created outside any category",
            panelLine(panel),
            guild.staff_role_ids.length > 0
                ? `✅ **Staff roles** ${shortRoles(guild.staff_role_ids)}`
                : "⚠️ **Staff roles** not set, only Ticket Admins can answer",
            guild.log_channel_id ? `✅ **Log channel** <#${guild.log_channel_id}>` : "⚠️ **Log channel** not set",
        ].join("\n"),
    );
    if (warnings.length > 0) {
        addDivider(box);
        text(box, warningLines(warnings));
    }

    const buttons: ButtonBuilder[] = [];
    if (panel.ok && panel.messageId) {
        const url = `https://discord.com/channels/${guild.guild_id}/${panel.channelId}/${panel.messageId}`;
        buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("View panel").setURL(url));
    }
    buttons.push(
        kit.button("settings", (b) => b.setLabel(s.fromSettings ? "Back to settings" : "Open settings").setStyle(ButtonStyle.Primary)),
    );
    if (!s.fromSettings) buttons.push(plain(kit, "close", "Close"));
    return [box, new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)];
}

const SCREENS = { place: placeScreen, staff: staffScreen, log: logScreen, done: doneScreen } as const;

export function renderSetup(s: SetupState, kit: RenderKit): ViewRender {
    if (s.screen === "cancelled") return EmbedFormatter.info("Setup cancelled.");
    return { flags: MessageFlags.IsComponentsV2, components: SCREENS[s.screen](s, kit), allowedMentions: NO_PINGS };
}
