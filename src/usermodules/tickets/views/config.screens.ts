import { type ActionRowBuilder, ButtonStyle, ChannelType, ContainerBuilder, MessageFlags } from "discord.js";
import { addDivider, addItems, type Item, type RenderKit, type ViewRender } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { AUTHOR_PERM_KEYS, mergeAuthorPerms } from "../services/author-perms";
import { settings } from "../settings";
import type { AuthorPerms, LogEvent } from "../types";
import type { ConfigState } from "./config.view";

export const PERM_INFO: Record<keyof AuthorPerms, { label: string; note: string }> = {
    attachFiles: { label: "Attach files", note: "Authors can upload files in their ticket." },
    embedLinks: { label: "Embed links", note: "Links the author posts show a preview." },
    addReactions: { label: "Add reactions", note: "Authors can react to messages." },
    externalEmojis: { label: "External emojis", note: "Authors can use emojis and stickers from other servers." },
    voiceMessages: { label: "Voice messages", note: "Authors can send voice messages." },
    appCommands: { label: "App commands", note: "Authors can use slash commands in their ticket." },
    mentionEveryone: { label: "Mention everyone", note: "Authors can ping everyone and any role." },
};

export const LOG_EVENTS: Array<{ value: LogEvent; label: string }> = [
    { value: "open", label: "Opened" },
    { value: "claim", label: "Claimed" },
    { value: "unclaim", label: "Unclaimed" },
    { value: "takeover", label: "Taken over" },
    { value: "members", label: "Members added or removed" },
    { value: "transfer", label: "Transferred" },
    { value: "close", label: "Closed" },
];

export const COMPACT = { dividers: false, notesBeside: true } as const;

type Row = ActionRowBuilder<never>;

export const box = (color: number | null = null) => new ContainerBuilder().setAccentColor(color ?? settings.accentColor);

export const wrap = (container: ContainerBuilder, ...rest: Row[]): ViewRender => ({
    flags: MessageFlags.IsComponentsV2,
    components: [container, ...rest],
    allowedMentions: NO_PINGS,
});

export const note = (text: string) => `-# ${text}`;

/** The bot-permission warnings of a screen, as one text; nothing when there are none. */
export function addWarnings(container: ContainerBuilder, warnings: readonly string[]): void {
    if (warnings.length === 0) return;
    container.addTextDisplayComponents((td) => td.setContent(warnings.map((w) => `⚠️ ${w}`).join("\n")));
    addDivider(container);
}
export const roles = (ids: readonly string[], empty = "None") => (ids.length > 0 ? ids.map((id) => `<@&${id}>`).join(", ") : empty);
export const typeTitle = (t: { emoji: string | null; name: string }) => (t.emoji ? `${t.emoji} ${t.name}` : t.name);
export const status = (enabled: boolean) => (enabled ? "✅ Enabled" : "❌ Disabled");
export const onOff = (value: boolean) => (value ? "On" : "Off");

export const headline = (container: ContainerBuilder, content: string) => {
    container.addTextDisplayComponents((td) => td.setContent(content));
    return addDivider(container);
};

export const button = (kit: RenderKit, key: string, label: string) => kit.button(key, (b) => b.setLabel(label));

export const backRow = (kit: RenderKit, key = "back", ...extra: ReturnType<RenderKit["button"]>[]) =>
    kit.row(...extra, button(kit, key, "Back"));

/** A switch is a button that names the action it will do. */
export const toggle = (kit: RenderKit, key: string, on: boolean) =>
    kit.button(key, (b) => b.setLabel(on ? "Turn off" : "Turn on").setStyle(on ? ButtonStyle.Danger : ButtonStyle.Success));

export const permItems = (kit: RenderKit, perms: AuthorPerms, prefix: string): Item[] =>
    AUTHOR_PERM_KEYS.map((key) => ({
        text: `**${PERM_INFO[key].label}:** ${onOff(perms[key])}`,
        button: toggle(kit, `${prefix}:${key}`, perms[key]),
        note: note(PERM_INFO[key].note),
    }));

function overview(s: ConfigState, kit: RenderKit, canOpenPanels: boolean): ViewRender {
    const { guild, types } = s;
    const effective = mergeAuthorPerms(guild.author_perms);
    const allowed = AUTHOR_PERM_KEYS.filter((key) => effective[key]).length;
    const enabled = types.filter((t) => t.enabled).length;
    const open = (key: string, disabled = false) => kit.button(key, (b) => b.setLabel("Open").setDisabled(disabled));
    const max = guild.max_open_per_user;
    const items: Item[] = [
        {
            text: `**General:** up to ${max} open ${max === 1 ? "ticket" : "tickets"} per member`,
            button: open("general"),
            note: note("Default category, ticket limit and who can close."),
        },
        {
            text: `**Roles:** ${guild.admin_role_ids.length} admin, ${guild.staff_role_ids.length} staff`,
            button: open("roles"),
            note: note("Who manages tickets and who handles them."),
        },
        {
            text: `**Author permissions:** ${allowed} of ${AUTHOR_PERM_KEYS.length} allowed`,
            button: open("perms"),
            note: note("What a member can do inside the ticket they opened."),
        },
        {
            text: `**Types:** ${types.length}, ${enabled} enabled`,
            button: open("types"),
            note: note("The kinds of ticket members can open."),
        },
        { text: "**Panels**", button: open("panels", !canOpenPanels), note: note("The messages members click to open tickets.") },
        {
            text: `**Logs:** ${guild.log_channel_id ? `<#${guild.log_channel_id}>` : "None"}`,
            button: open("logs"),
            note: note("Where ticket events and transcripts are posted."),
        },
    ];
    const container = box();
    headline(container, "## Ticket settings");
    addItems(container, items, COMPACT);
    return wrap(container);
}

function general(s: ConfigState, kit: RenderKit): ViewRender {
    const { guild } = s;
    const container = box();
    headline(container, "## General");
    addItems(
        container,
        [
            {
                text: `**Open tickets per member:** ${guild.max_open_per_user}`,
                button: button(kit, "maxOpen", "Change"),
                note: note("A member must close a ticket before opening more than this."),
            },
            {
                text: `**Authors can close:** ${onOff(guild.author_can_close)}`,
                button: toggle(kit, "authorClose", guild.author_can_close),
                note: note("Lets the member who opened an unclaimed ticket close it."),
            },
        ],
        COMPACT,
    );
    addDivider(container);
    container.addTextDisplayComponents((td) =>
        td.setContent(
            `**Default category:** ${guild.default_category_id ? `<#${guild.default_category_id}>` : "None"}\n${note("New tickets go here unless their type has its own category.")}`,
        ),
    );
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("category", (c) => {
                c.setChannelTypes(ChannelType.GuildCategory).setMinValues(0).setMaxValues(1).setPlaceholder("None");
                return guild.default_category_id ? c.setDefaultChannels(guild.default_category_id) : c;
            }),
        ),
    );
    addDivider(container);
    addWarnings(container, s.warnings);
    container.addActionRowComponents(backRow(kit));
    return wrap(container);
}

function rolesScreen(s: ConfigState, kit: RenderKit): ViewRender {
    const { guild } = s;
    const select = (key: string, ids: string[]) =>
        kit.row(
            kit.roleSelect(key, (r) => {
                r.setMinValues(0).setMaxValues(25).setPlaceholder("None");
                return ids.length > 0 ? r.setDefaultRoles(...ids.slice(0, 25)) : r;
            }),
        );
    const container = box();
    headline(container, "## Roles");
    container.addTextDisplayComponents((td) => td.setContent(`**Admin roles**\n${note("Can manage every ticket and these settings.")}`));
    container.addActionRowComponents(select("adminRoles", guild.admin_role_ids));
    addDivider(container);
    container.addTextDisplayComponents((td) =>
        td.setContent(`**Staff roles**\n${note("Handle the tickets of every type without staff roles of its own.")}`),
    );
    container.addActionRowComponents(select("staffRoles", guild.staff_role_ids));
    addDivider(container);
    addWarnings(container, s.warnings);
    container.addActionRowComponents(backRow(kit));
    return wrap(container);
}

function permsScreen(s: ConfigState, kit: RenderKit): ViewRender {
    const container = box();
    headline(container, "## Author permissions");
    addItems(container, permItems(kit, mergeAuthorPerms(s.guild.author_perms), "perm"), COMPACT);
    addDivider(container);
    addWarnings(container, s.warnings);
    container.addActionRowComponents(backRow(kit));
    return wrap(container);
}

function logs(s: ConfigState, kit: RenderKit): ViewRender {
    const { guild } = s;
    const container = box();
    headline(container, "## Logs");
    container.addTextDisplayComponents((td) =>
        td.setContent(
            `**Log channel:** ${guild.log_channel_id ? `<#${guild.log_channel_id}>` : "None"}\n${note("Events and close transcripts are posted here.")}`,
        ),
    );
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("logChannel", (c) => {
                c.setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setPlaceholder("None");
                return guild.log_channel_id ? c.setDefaultChannels(guild.log_channel_id) : c;
            }),
        ),
    );
    addDivider(container);
    container.addTextDisplayComponents((td) => td.setContent(`**Logged events**\n${note("Only the events you pick are posted.")}`));
    container.addActionRowComponents(
        kit.row(
            kit.stringSelect("logEvents", (m) =>
                m
                    .setMinValues(0)
                    .setMaxValues(LOG_EVENTS.length)
                    .setPlaceholder("No events")
                    .addOptions(LOG_EVENTS.map((e) => ({ ...e, default: guild.log_events.includes(e.value) }))),
            ),
        ),
    );
    addDivider(container);
    addItems(
        container,
        [
            {
                text: `**DM the transcript:** ${onOff(guild.dm_transcript)}`,
                button: toggle(kit, "dmTranscript", guild.dm_transcript),
                note: note("Sends the author a copy when their ticket closes."),
            },
        ],
        COMPACT,
    );
    addDivider(container);
    addWarnings(container, s.warnings);
    container.addActionRowComponents(backRow(kit));
    return wrap(container);
}

/** Renders the Overview and the server-wide screens; null for any other screen. */
export function renderGeneralScreens(s: ConfigState, kit: RenderKit, canOpenPanels: boolean): ViewRender | null {
    switch (s.screen) {
        case "overview":
            return overview(s, kit, canOpenPanels);
        case "general":
            return general(s, kit);
        case "roles":
            return rolesScreen(s, kit);
        case "perms":
            return permsScreen(s, kit);
        case "logs":
            return logs(s, kit);
        default:
            return null;
    }
}
