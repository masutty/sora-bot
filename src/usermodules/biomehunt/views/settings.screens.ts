import {
    ActionRowBuilder,
    type ButtonBuilder,
    ButtonStyle,
    ChannelType,
    ContainerBuilder,
    MessageFlags,
    SeparatorSpacingSize,
} from "discord.js";
import type { RenderKit, ViewRender } from "@/define";
import { formatTime, NO_PINGS } from "@/utils/format";
import { MENU_FLAGS } from "../constants/flags.constants";
import type { FindGroupKey } from "../services/setup-finds.service";
import { type ActivityStatus, NetworkStatus } from "../types";
import type { Screen, SettingsState } from "./settings.view";

export const STATUSES: Array<{ status: ActivityStatus; emoji: string; label: string }> = [
    { status: "active", emoji: "🟢", label: "Active" },
    { status: "idle", emoji: "🟡", label: "Idle" },
    { status: "inactive", emoji: "🔴", label: "Inactive" },
];

/** The not-ready banner: yellow title, red line, so it can't be missed. */
const NOT_READY_BLOCK =
    "```ansi\n\u001b[1;33m ⚠ NOT READY YET \u001b[0m\n\u001b[31mMembers can't run /bh setup until this is set.\u001b[0m\n```";

type Parts = Array<ContainerBuilder | ActionRowBuilder<ButtonBuilder>>;

const isReady = (s: SettingsState) => s.categoryIds.length > 0;
const UNSET = "Not set";
const roleText = (id: string | null) => (id ? `<@&${id}>` : UNSET);

function newContainer(): { container: ContainerBuilder; divider: () => void } {
    const container = new ContainerBuilder().setAccentColor(0x5865f2);
    return {
        container,
        divider: () => container.addSeparatorComponents((sep) => sep.setDivider(true).setSpacing(SeparatorSpacingSize.Small)),
    };
}

function backRow(kit: RenderKit, key = "back"): ActionRowBuilder<ButtonBuilder> {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(kit.button(key, (b) => b.setLabel("Back")));
}

/** One line: bold title, the value text under it, and an accessory button. */
function addSetting(container: ContainerBuilder, title: string, value: string, button: ButtonBuilder): void {
    container.addSectionComponents((section) =>
        section.addTextDisplayComponents((td) => td.setContent(`**${title}**\n${value}`)).setButtonAccessory(button),
    );
}

function autoDeleteSummary(s: SettingsState): string {
    return s.autoDelete ? `On. Removes a channel \`${formatHours(s.deleteAfterS)}\` after its member goes inactive.` : "Off";
}

function whatItDoes(s: SettingsState): string {
    return s.clearProfileOnAutoDelete
        ? "Deletes everything: removes their whole profile."
        : "Unlinks them: removes the channel, keeps their data, gives the Deleted?! badge.";
}

function notReadyScreen(s: SettingsState, kit: RenderKit): Parts {
    const { container, divider } = newContainer();
    container.addTextDisplayComponents((td) => td.setContent("## Settings"));
    container.addTextDisplayComponents((td) => td.setContent(NOT_READY_BLOCK));
    divider();
    addSetting(
        container,
        "Macro channels",
        UNSET,
        kit.button("edit:channels", (b) => b.setLabel("Set up").setStyle(ButtonStyle.Primary)),
    );
    divider();
    container.addTextDisplayComponents((td) => td.setContent("-# Everything else has a working default."));
    return [
        container,
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            kit.button("showAll", (b) => b.setLabel("Show all settings")),
            ...exitButtons(s, kit),
        ),
    ];
}

/** The staff roles (for who may change them) and the activity roles, or what the screen is for when none is set. */
function rolesSummary(s: SettingsState): string {
    const staff = s.canEditStaff ? [...new Set([...s.staffRoles.admin, ...s.staffRoles.mod])] : [];
    const activity = STATUSES.some((x) => s.roles[x.status]);
    if (staff.length === 0 && !activity) {
        return s.canEditStaff
            ? "Staff, and a role for active, idle and inactive members."
            : "A role for active, idle and inactive members.";
    }
    return [
        staff.length > 0 ? `Staff ${staff.map((id) => `<@&${id}>`).join(" ")}` : null,
        activity ? STATUSES.map((x) => `${x.emoji} ${roleText(s.roles[x.status])}`).join("  ") : null,
    ]
        .filter(Boolean)
        .join("\n");
}

const NETWORK_LABELS: Record<NetworkStatus, string> = {
    [NetworkStatus.NONE]: "Not in it",
    [NetworkStatus.PENDING]: "Waiting for approval",
    [NetworkStatus.MEMBER]: "In it",
};

const FIND_LABELS: Record<FindGroupKey, string> = { rare: "Rares", merchant: "Merchants", rest: "Everything else" };
/** Channels named per line; a server can have one per biome. */
const MAX_CHANNELS = 3;

function channelList(ids: string[]): string {
    const more = ids.length - MAX_CHANNELS;
    return `${ids
        .slice(0, MAX_CHANNELS)
        .map((id) => `<#${id}>`)
        .join(" ")}${more > 0 ? ` and ${more} more` : ""}`;
}

function findsSummary({ summary }: SettingsState): string {
    return summary.finds
        .map(({ key, channelIds, blocked }) => {
            if (blocked.length > 0) return `${FIND_LABELS[key]}: ⚠️ I can't post in ${channelList(blocked)}`;
            return `${FIND_LABELS[key]}: ${channelIds.length > 0 ? channelList(channelIds) : UNSET}`;
        })
        .join("\n");
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function quotasSummary({ summary }: SettingsState): string {
    const minimum = summary.weeklyMinimumS === null ? null : `weekly minimum \`${formatHours(summary.weeklyMinimumS)}\``;
    const text = [summary.quotas > 0 ? plural(summary.quotas, "role") : null, minimum].filter(Boolean).join(", ");
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : "None";
}

/** The way out: back to the guide that opened this, or to the guide and closed. */
const exitButtons = (s: SettingsState, kit: RenderKit) =>
    s.fromGuide
        ? [kit.button("close", (b) => b.setLabel("Back to guide"))]
        : [kit.button("guide", (b) => b.setLabel("Guide")), kit.button("close", (b) => b.setLabel("Close"))];

/** Dividers only between the groups: one per setting would pass Discord's 40 components. */
function overviewScreen(s: SettingsState, kit: RenderKit): Parts {
    const { container, divider } = newContainer();
    const add = (title: string, value: string, key: string) =>
        addSetting(
            container,
            title,
            value,
            kit.button(key, (b) => b.setLabel("Edit")),
        );
    const { shop, flagsOn } = s.summary;
    container.addTextDisplayComponents((td) => td.setContent("## Settings"));
    add("Macro channels", s.categoryIds.length > 0 ? channelList(s.categoryIds) : UNSET, "edit:channels");
    add("Forwarding", findsSummary(s), "menu:forwarding");
    add("Roles", rolesSummary(s), "edit:roles");
    add("Log channel", s.logChannelId ? `<#${s.logChannelId}>` : UNSET, "edit:logs");
    divider();
    add("Quotas", quotasSummary(s), "menu:quotas");
    add("Shop", `${shop.open ? "Open" : "Closed"}, ${plural(shop.items, "item")}`, "menu:shop");
    add("Flags", `${flagsOn} of ${MENU_FLAGS.length} on`, "menu:flags");
    add("Auto-delete", autoDeleteSummary(s), "edit:autodelete");
    add("Live counter", s.counterChannelId ? `<#${s.counterChannelId}>` : UNSET, "edit:counter");
    // With this the fullest overview is at Discord's 40 components: the next setting needs another screen.
    add("Network", NETWORK_LABELS[s.summary.network], "menu:network");
    divider();
    addSetting(
        container,
        "Advanced",
        "Activity times, full categories and reset.",
        kit.button("edit:advanced", (b) => b.setLabel("Edit")),
    );
    return [container, new ActionRowBuilder<ButtonBuilder>().addComponents(...exitButtons(s, kit))];
}

function advancedScreen(s: SettingsState, kit: RenderKit): Parts {
    const { container, divider } = newContainer();
    container.addTextDisplayComponents((td) => td.setContent("## Advanced settings"));
    addSetting(
        container,
        "Activity times",
        `A session ends \`${formatTime(s.gapS)}\` after the last macro message. Idle \`${formatTime(s.idleS)}\` after a session ends, inactive after \`${formatHours(s.inactiveS)}\`.`,
        kit.button("edit:activity", (b) => b.setLabel("Edit")),
    );
    divider();
    addSetting(
        container,
        "New category when all are full",
        "A category holds 50 channels. When off, new members can't get a channel until you add a category.",
        kit.button("autocreate", (b) =>
            b
                .setLabel(s.autoCreateCategories ? "Turn off" : "Turn on")
                .setStyle(s.autoCreateCategories ? ButtonStyle.Danger : ButtonStyle.Success),
        ),
    );
    divider();
    addSetting(
        container,
        "Reset all settings",
        "Staff roles, members, channels and forwards stay.",
        kit.button("reset", (b) => b.setLabel("Reset").setStyle(ButtonStyle.Danger)),
    );
    return [container, backRow(kit)];
}

function activityRoles(s: SettingsState, kit: RenderKit): ContainerBuilder {
    const { container, divider } = newContainer();
    container.addTextDisplayComponents((td) => td.setContent("## Roles\nGiven automatically as members macro. All optional."));
    divider();
    for (const { status, emoji, label } of STATUSES) {
        container.addTextDisplayComponents((td) => td.setContent(`**${emoji} Macro ${label.toLowerCase()}**`));
        container.addActionRowComponents(
            kit.row(
                kit.roleSelect(`role:${status}`, (r) => {
                    r.setMinValues(0).setMaxValues(1).setPlaceholder(UNSET);
                    const current = s.roles[status];
                    return current ? r.setDefaultRoles(current) : r;
                }),
            ),
        );
    }
    return container;
}

function staffRoles(s: SettingsState, kit: RenderKit): ContainerBuilder {
    const { container, divider } = newContainer();
    const select = (level: "admin" | "mod", title: string, text: string) => {
        container.addTextDisplayComponents((td) => td.setContent(`**${title}**\n${text}`));
        container.addActionRowComponents(
            kit.row(
                kit.roleSelect(`staff:${level}`, (r) => {
                    r.setMinValues(0).setMaxValues(25).setPlaceholder(UNSET);
                    const current = s.staffRoles[level];
                    return current.length > 0 ? r.setDefaultRoles(...current.slice(0, 25)) : r;
                }),
            ),
        );
        divider();
    };
    container.addTextDisplayComponents((td) => td.setContent("## Roles\nWho can use the bot's staff menus."));
    select("admin", "Administrators", "Every menu.");
    select("mod", "Moderators", "Review finds, check quotas, and see or pause members.");
    container.addTextDisplayComponents((td) => td.setContent("Anyone with the Administrator permission in Discord always has every menu."));
    return container;
}

export const emptyStaffLevels = (s: SettingsState) => (["admin", "mod"] as const).filter((level) => s.staffRoles[level].length === 0);

export const emptyStatuses = (s: SettingsState) => STATUSES.map((x) => x.status).filter((status) => !s.roles[status]);

function rolesScreen(s: SettingsState, kit: RenderKit): Parts {
    const tab = (key: "staff" | "activity", label: string) =>
        kit.button(`roles:${key}`, (b) => b.setLabel(label).setStyle(s.rolesTab === key ? ButtonStyle.Primary : ButtonStyle.Secondary));
    return [
        s.rolesTab === "staff" ? staffRoles(s, kit) : activityRoles(s, kit),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            ...(s.canEditStaff ? [tab("staff", "Staff"), tab("activity", "Activity")] : []),
            kit.button("roles:create", (b) =>
                b
                    .setLabel("Create them for me")
                    .setDisabled((s.rolesTab === "staff" ? emptyStaffLevels(s) : emptyStatuses(s)).length === 0),
            ),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
}

function channelsScreen(s: SettingsState, kit: RenderKit): Parts {
    const { container } = newContainer();
    container.addTextDisplayComponents((td) =>
        td.setContent("## Macro channels\nCategories new macro channels go into. Each one holds 50 channels."),
    );
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("categories", (c) => {
                c.setChannelTypes(ChannelType.GuildCategory).setMinValues(1).setMaxValues(25).setPlaceholder(UNSET);
                return s.categoryIds.length > 0 ? c.setDefaultChannels(...s.categoryIds.slice(0, 25)) : c;
            }),
        ),
    );
    return [
        container,
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            kit.button("menu:linkCategory", (b) => b.setLabel("Link existing channels")),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
}

function autoDeleteScreen(s: SettingsState, kit: RenderKit): Parts {
    const { container, divider } = newContainer();
    container.addTextDisplayComponents((td) => td.setContent("## Auto-delete"));
    container.addSectionComponents((section) =>
        section
            .addTextDisplayComponents((td) => td.setContent(`**Auto-delete inactive members**\n${s.autoDelete ? "On" : "Off"}`))
            .setButtonAccessory(
                kit.button("ad:toggle", (b) =>
                    b.setLabel(s.autoDelete ? "Turn off" : "Turn on").setStyle(s.autoDelete ? ButtonStyle.Danger : ButtonStyle.Success),
                ),
            ),
    );
    container.addTextDisplayComponents((td) => td.setContent("-# Paused members are never auto-deleted."));
    divider();
    addSetting(
        container,
        "After",
        `\`${formatHours(s.deleteAfterS)}\` inactive`,
        kit.button("ad:after", (b) => b.setLabel("Edit")),
    );
    divider();
    addSetting(
        container,
        "What it does",
        whatItDoes(s),
        kit.button("ad:what", (b) => b.setLabel("Edit")),
    );
    return [container, backRow(kit)];
}

function autoDeleteWhatScreen(s: SettingsState, kit: RenderKit): Parts {
    const { container, divider } = newContainer();
    const choice = (key: string, title: string, text: string, chosen: boolean) =>
        addSetting(
            container,
            title,
            text,
            kit.button(key, (b) =>
                b
                    .setLabel(chosen ? "Chosen" : "Choose")
                    .setStyle(chosen ? ButtonStyle.Secondary : ButtonStyle.Primary)
                    .setDisabled(chosen),
            ),
        );
    container.addTextDisplayComponents((td) => td.setContent("## What should auto-delete do?"));
    divider();
    choice("what:unlink", "Unlink", "Removes the channel. Keeps their data. Gives the Deleted?! badge.", !s.clearProfileOnAutoDelete);
    divider();
    choice("what:wipe", "Delete everything", "Removes their whole profile.", s.clearProfileOnAutoDelete);
    return [container, backRow(kit, "back:autodelete")];
}

function counterScreen(s: SettingsState, kit: RenderKit): Parts {
    const { container, divider } = newContainer();
    container.addTextDisplayComponents((td) =>
        td.setContent(
            "## Live counter\nA message that shows how many members are active, idle and inactive, kept up to date. Clear the select to turn it off.",
        ),
    );
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("counter", (c) => {
                c.setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setPlaceholder(UNSET);
                return s.counterChannelId ? c.setDefaultChannels(s.counterChannelId) : c;
            }),
        ),
    );
    divider();
    container.addTextDisplayComponents((td) => td.setContent("-# Preview"));
    const n = s.counts ?? { active: 0, idle: 0, inactive: 0 };
    container.addTextDisplayComponents((td) =>
        td.setContent(
            [
                "**Macro Activity Counter**",
                `- 🟢 Active: \`${n.active}\``,
                `- 🟡 Idle: \`${n.idle}\``,
                `- 🔴 Inactive: \`${n.inactive}\``,
            ].join("\n"),
        ),
    );
    return [
        container,
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            kit.button("refresh", (b) => b.setLabel("Refresh now")),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
}

function logsScreen(s: SettingsState, kit: RenderKit): Parts {
    const { container } = newContainer();
    container.addTextDisplayComponents((td) =>
        td.setContent(
            "## Log channel\nWhere the bot posts what went wrong on this server, and every fake find. Clear the select to turn it off: `/admin logs` then keeps the last 50 problems.",
        ),
    );
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("logs", (c) => {
                c.setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setPlaceholder(UNSET);
                return s.logChannelId ? c.setDefaultChannels(s.logChannelId) : c;
            }),
        ),
    );
    return [
        container,
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            kit.button("logs:test", (b) => b.setLabel("Send a test")),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
}

function homeScreen(s: SettingsState, kit: RenderKit): Parts {
    return isReady(s) || s.showAll ? overviewScreen(s, kit) : notReadyScreen(s, kit);
}

const SCREENS: Record<Screen, (s: SettingsState, kit: RenderKit) => Parts> = {
    home: homeScreen,
    roles: rolesScreen,
    advanced: advancedScreen,
    channels: channelsScreen,
    autodelete: autoDeleteScreen,
    autodeleteWhat: autoDeleteWhatScreen,
    counter: counterScreen,
    logs: logsScreen,
};

/** The whole message for the screen the state is on. */
export function renderSettings(s: SettingsState, kit: RenderKit): ViewRender {
    return { flags: MessageFlags.IsComponentsV2, components: SCREENS[s.screen](s, kit), allowedMentions: NO_PINGS };
}

/** Whole hours (`72h`) when the seconds are a round number of hours, else the usual `1h 30m`. */
export function formatHours(seconds: number): string {
    return seconds % 3600 === 0 ? `${seconds / 3600}h` : formatTime(seconds);
}
