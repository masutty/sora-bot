import { type ButtonBuilder, ButtonStyle, ChannelType, ContainerBuilder, MessageFlags } from "discord.js";
import { addDivider, addItems, type Item, type RenderKit, type ViewRender } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { AUTHOR_PERM_KEYS, mergeAuthorPerms } from "../services/author-perms";
import { settings } from "../settings";
import type { AuthorPerms, LogEvent } from "../types";
import { NOT_SET, shortRoles, warningLines } from "./limits";
import type { SettingsState } from "./settings.view";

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

type Row = ReturnType<RenderKit["row"]>;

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
    addDivider(container);
    container.addTextDisplayComponents((td) => td.setContent(warningLines(warnings)));
}
export const roles = (ids: readonly string[], empty = NOT_SET) => (ids.length > 0 ? ids.map((id) => `<@&${id}>`).join(", ") : empty);
export const typeTitle = (t: { emoji: string | null; name: string }) => (t.emoji ? `${t.emoji} ${t.name}` : t.name);
export const status = (enabled: boolean) => (enabled ? "`✅ Enabled`" : "`❌ Disabled`");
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

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** One setting: bold title, the value under it, and its button. */
function addSetting(container: ContainerBuilder, title: string, value: string, accessory: ButtonBuilder): void {
    container.addSectionComponents((section) =>
        section.addTextDisplayComponents((td) => td.setContent(`**${title}**\n${value}`)).setButtonAccessory(accessory),
    );
}

function panelsSummary({ panels }: SettingsState): string {
    if (panels.length === 0) return "None";
    const posted = panels.filter((p) => p.channel_id);
    const only = posted[0];
    if (panels.length === 1) return only ? `Posted in <#${only.channel_id}>` : "1 panel, not posted";
    return `${panels.length} panels, ${posted.length} posted`;
}

function logsSummary({ guild }: SettingsState): string {
    const copy = guild.dm_transcript ? ", and authors get a transcript by DM" : "";
    if (!guild.log_channel_id) return `${NOT_SET}${copy}`;
    return `<#${guild.log_channel_id}>, ${guild.log_events.length} of ${LOG_EVENTS.length} events${copy}`;
}

/** What is used often, and the way to everything else. Problems of the server settings are told here too. */
function hub(s: SettingsState, kit: RenderKit): ViewRender {
    const { types } = s;
    const enabled = types.filter((t) => t.enabled).length;
    const container = box();
    headline(container, "## Ticket settings");
    addSetting(container, "Panels", panelsSummary(s), button(kit, "panels", "Edit"));
    const typesText = types.length > 0 ? `${plural(types.length, "type")}, ${enabled} enabled` : "None";
    addSetting(container, "Ticket types", typesText, button(kit, "types", "Edit"));
    addDivider(container);
    addSetting(container, "Server settings", "Category, roles, logs, permissions and limits.", button(kit, "server", "Open"));
    addDivider(container);
    addSetting(container, "Setup", "Go through the main settings again, step by step.", button(kit, "setup", "Run the setup again"));
    addSetting(container, "Help", "Add a new ticket type in three steps.", button(kit, "how", "How does this work?"));
    addWarnings(container, s.warnings);
    return wrap(container, kit.row(button(kit, "close", "Close")));
}

/** Set once and rarely changed. */
function serverScreen(s: SettingsState, kit: RenderKit): ViewRender {
    const { guild } = s;
    const effective = mergeAuthorPerms(guild.author_perms);
    const allowed = AUTHOR_PERM_KEYS.filter((key) => effective[key]).length;
    const container = box();
    const add = (title: string, value: string, key: string) => addSetting(container, title, value, button(kit, key, "Edit"));

    headline(container, "## Server settings");
    add("Category", guild.default_category_id ? `<#${guild.default_category_id}>` : NOT_SET, "category");
    add("Roles", `Staff: ${shortRoles(guild.staff_role_ids)}\nAdmins: ${shortRoles(guild.admin_role_ids)}`, "roles");
    add("Logs", logsSummary(s), "logs");
    addDivider(container);
    add("Author permissions", `${allowed} of ${AUTHOR_PERM_KEYS.length} allowed`, "perms");
    const limit = `${plural(guild.max_open_per_user, "open ticket")} per member`;
    add("Limits", `${limit}, and authors ${guild.author_can_close ? "can" : "can't"} close their own`, "limits");
    addWarnings(container, s.warnings);
    return wrap(container, backRow(kit));
}

function howScreen(kit: RenderKit): ViewRender {
    const container = box();
    headline(container, "## How does this work?");
    container.addTextDisplayComponents((td) =>
        td.setContent("Members open a ticket from a panel. Each option on the panel is a ticket type."),
    );
    container.addTextDisplayComponents((td) =>
        td.setContent(
            [
                "**Add a new type**",
                "1. Open **Ticket types** and press **Create**.",
                "2. Open **Panels**, pick your panel and add the type in **Types**.",
                "3. Press **Update** on the panel, so members see it.",
            ].join("\n"),
        ),
    );
    return wrap(container, backRow(kit));
}

function categoryScreen(s: SettingsState, kit: RenderKit): ViewRender {
    const { guild } = s;
    const container = box();
    headline(container, "## Category");
    container.addTextDisplayComponents((td) => td.setContent("New tickets go here unless their type has its own category."));
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("defaultCategory", (c) => {
                c.setChannelTypes(ChannelType.GuildCategory).setMinValues(0).setMaxValues(1).setPlaceholder(NOT_SET);
                return guild.default_category_id ? c.setDefaultChannels(guild.default_category_id) : c;
            }),
        ),
    );
    addWarnings(container, s.warnings);
    return wrap(container, backRow(kit, "server"));
}

function limitsScreen(s: SettingsState, kit: RenderKit): ViewRender {
    const { guild } = s;
    const container = box();
    headline(container, "## Limits");
    addItems(
        container,
        [
            {
                text: `**Open tickets per member:** ${guild.max_open_per_user}`,
                button: button(kit, "maxOpen", "Edit"),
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
    return wrap(container, backRow(kit, "server"));
}

function rolesScreen(s: SettingsState, kit: RenderKit): ViewRender {
    const { guild } = s;
    const select = (key: string, ids: string[], disabled = false) =>
        kit.row(
            kit.roleSelect(key, (r) => {
                r.setMinValues(0).setMaxValues(25).setPlaceholder(NOT_SET).setDisabled(disabled);
                return ids.length > 0 ? r.setDefaultRoles(...ids.slice(0, 25)) : r;
            }),
        );
    const container = box();
    headline(container, "## Roles");
    const locked = s.canEditAdmins ? "" : " Only server administrators can change them.";
    container.addTextDisplayComponents((td) =>
        td.setContent(`**Admin roles**\n${note(`Can manage every ticket and these settings.${locked}`)}`),
    );
    container.addActionRowComponents(select("adminRoles", guild.admin_role_ids, !s.canEditAdmins));
    addDivider(container);
    container.addTextDisplayComponents((td) =>
        td.setContent(`**Staff roles**\n${note("Handle the tickets of every type without staff roles of its own.")}`),
    );
    container.addActionRowComponents(select("staffRoles", guild.staff_role_ids));
    addWarnings(container, s.warnings);
    return wrap(container, backRow(kit, "server"));
}

function permsScreen(s: SettingsState, kit: RenderKit): ViewRender {
    const container = box();
    headline(container, "## Author permissions");
    addItems(container, permItems(kit, mergeAuthorPerms(s.guild.author_perms), "perm"), COMPACT);
    addWarnings(container, s.warnings);
    return wrap(container, backRow(kit, "server"));
}

function logs(s: SettingsState, kit: RenderKit): ViewRender {
    const { guild } = s;
    const container = box();
    headline(container, "## Logs");
    container.addTextDisplayComponents((td) =>
        td.setContent(
            `**Log channel:** ${guild.log_channel_id ? `<#${guild.log_channel_id}>` : NOT_SET}\n${note("Events and close transcripts are posted here.")}`,
        ),
    );
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("logChannel", (c) => {
                c.setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setPlaceholder(NOT_SET);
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
    addWarnings(container, s.warnings);
    return wrap(container, backRow(kit, "server"));
}

/** Renders the hub and the server-wide screens; null for any other screen. */
export function renderGeneralScreens(s: SettingsState, kit: RenderKit): ViewRender | null {
    switch (s.screen) {
        case "hub":
            return hub(s, kit);
        case "server":
            return serverScreen(s, kit);
        case "how":
            return howScreen(kit);
        case "category":
            return categoryScreen(s, kit);
        case "limits":
            return limitsScreen(s, kit);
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
