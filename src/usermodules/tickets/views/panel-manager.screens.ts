import { ButtonStyle, ChannelType, MessageFlags } from "discord.js";
import { addDivider, addItems, type Item, type RenderKit, type ViewRender } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { settings } from "../settings";
import type { Layout } from "../types";
import { buildPanelPayload, measure, PANEL_LIMITS } from "./panel.render";
import { entriesScreens } from "./panel-entries.screens";
import { currentPanel, hex, type ManagerScreen, type ManagerState, refusalText, visibleOf } from "./panel-manager.state";
import { accent, listFooter, type Parts, pageSlice, row, text } from "./panel-manager.ui";

const LAYOUTS: Record<Layout, string> = {
    classic: "A text list with buttons below",
    inline: "A button beside each type",
    select: "One dropdown menu",
    single: "One type with one button",
    grouped: "Types under group headings",
    compact: "Title and buttons only",
};

function listScreen(s: ManagerState, kit: RenderKit): Parts {
    const box = accent();
    text(box, "## Ticket panels");
    if (s.panels.length === 0) text(box, "No panels yet.");
    const items: Item[] = pageSlice(s.panels, s.page).map((p, slot) => ({
        text: `**${p.name}**`,
        note: `-# ${p.channel_id ? `Posted in <#${p.channel_id}>` : "Not posted"}`,
        button: kit.button(`open:${slot}`, (b) => b.setLabel("Edit")),
    }));
    if (items.length > 0) {
        addDivider(box);
        addItems(box, items, { notesBeside: true });
    }
    return [
        box,
        ...listFooter(s, kit, s.panels.length, [
            kit.button("newPanel", (b) =>
                b
                    .setLabel("New panel")
                    .setStyle(ButtonStyle.Success)
                    .setDisabled(s.panels.length >= settings.maxPanels),
            ),
            kit.button("onePerType", (b) => b.setLabel("One panel per type")),
            kit.button("exit", (b) => b.setLabel(s.exitLabel)),
        ]),
    ];
}

function statusLine(s: ManagerState): string {
    const panel = currentPanel(s);
    if (s.gone) return "- **Status:** ❌ The message was deleted";
    return `- **Status:** ${panel?.channel_id ? `✅ Posted in <#${panel.channel_id}>` : "Not posted"}`;
}

function editorScreen(s: ManagerState, kit: RenderKit): Parts {
    const panel = currentPanel(s);
    if (!panel) return listScreen(s, kit);
    const box = accent(panel.color);
    const lines = [`## ${panel.name}`, statusLine(s), `- **Types:** ${visibleOf(s).length} shown`];
    if (!s.fit.ok) {
        const [reason, ...tip] = refusalText(s.fit).split(/(?<=\.) (?=Try |Split )/);
        lines.push(`- **Fit:** ❌ ${reason}`, ...tip.map((t) => `> ${t}`));
    }
    text(box, lines.join("\n"));
    addDivider(box);

    const snippet = panel.body ? panel.body.replace(/\s+/g, " ").slice(0, 60) : "No text";
    const images = [panel.banner_url && "banner", panel.thumbnail_url && "thumbnail"].filter(Boolean).join(" and ");
    const items: Item[] = [
        {
            text: `**Content:** ${panel.title || "No title"}`,
            note: `-# ${snippet}`,
            button: kit.button("content", (b) => b.setLabel("Edit")),
        },
        { text: `**Images:** ${images || "None"}`, button: kit.button("images", (b) => b.setLabel("Edit")) },
        {
            text: `**Color:** ${panel.color === null ? "Default" : hex(panel.color)}`,
            button: kit.button("color", (b) => b.setLabel("Edit")),
        },
        {
            text: `**Dividers:** ${panel.dividers ? "On" : "Off"}`,
            note: "-# Thin lines between ticket types.",
            button: kit.button("dividers", (b) =>
                b.setLabel(panel.dividers ? "Turn off" : "Turn on").setStyle(panel.dividers ? ButtonStyle.Success : ButtonStyle.Secondary),
            ),
        },
        { text: `**Types:** ${s.entries.length}`, button: kit.button("entries", (b) => b.setLabel("Manage")) },
    ];
    if (panel.layout === "grouped") {
        items.push({ text: `**Groups:** ${panel.groups.length}`, button: kit.button("groups", (b) => b.setLabel("Manage")) });
    }
    addItems(box, items, { notesBeside: true });
    addDivider(box);
    text(box, `**Layout:** ${panel.layout}`);
    box.addActionRowComponents(
        kit.row(
            kit.stringSelect("layout", (m) =>
                m.setPlaceholder("Layout").addOptions(
                    (Object.keys(LAYOUTS) as Layout[]).map((value) => ({
                        label: value,
                        value,
                        description: LAYOUTS[value],
                        default: value === panel.layout,
                    })),
                ),
            ),
        ),
    );

    const posted = Boolean(panel.channel_id && panel.message_id);
    const publish = !posted
        ? kit.button("publish", (b) => b.setLabel("Publish").setStyle(ButtonStyle.Primary))
        : s.gone
          ? kit.button("repost", (b) => b.setLabel("Repost").setStyle(ButtonStyle.Primary))
          : kit.button("update", (b) => b.setLabel("Update").setStyle(ButtonStyle.Primary));
    const actions = [kit.button("preview", (b) => b.setLabel("Preview")), publish];
    if (posted) actions.push(kit.button("move", (b) => b.setLabel("Move")));
    actions.push(
        kit.button("duplicate", (b) => b.setLabel("Duplicate")),
        kit.button("delete", (b) => b.setLabel("Delete").setStyle(ButtonStyle.Danger)),
    );
    return [box, row(...actions), row(kit.button("back", (b) => b.setLabel("Back")))];
}

const CHANNEL_TITLES: Record<string, { title: string; confirm: string }> = {
    publish: { title: "Publish panel", confirm: "Publish" },
    move: { title: "Move panel", confirm: "Move" },
    onePerType: { title: "One panel per type", confirm: "Create panels" },
};

function channelScreen(s: ManagerState, kit: RenderKit): Parts {
    const panel = currentPanel(s);
    const copy = CHANNEL_TITLES[s.channelAction] as { title: string; confirm: string };
    const box = accent(s.channelAction === "onePerType" ? null : panel?.color);
    const lines = [`## ${copy.title}`];
    if (s.channelAction === "onePerType") lines.push(`- **Types:** ${s.types.filter((t) => t.enabled).length} enabled`);
    if (s.channelAction === "move" && panel?.channel_id) lines.push(`- **Now in:** <#${panel.channel_id}>`);
    text(box, lines.join("\n"));
    box.addActionRowComponents(
        kit.row(
            kit.channelSelect("channel", (c) => {
                c.setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                    .setMinValues(1)
                    .setMaxValues(1)
                    .setPlaceholder("Pick a channel");
                return s.channelId ? c.setDefaultChannels(s.channelId) : c;
            }),
        ),
    );
    return [
        box,
        row(
            kit.button("confirmChannel", (b) => b.setLabel(copy.confirm).setStyle(ButtonStyle.Primary).setDisabled(!s.channelId)),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
}

/** Marks every button and select of the built message as disabled, so the preview can't open tickets. */
function disabled(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(disabled);
    if (!node || typeof node !== "object") return node;
    const copy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) copy[key] = disabled(value);
    const interactive = (copy.type === 2 && copy.style !== 5) || (typeof copy.type === "number" && copy.type >= 3 && copy.type <= 8);
    if (interactive && copy.type !== 4) copy.disabled = true;
    return copy;
}

/** The Back row of the preview: one action row and its button. */
const BACK_ROW_COMPONENTS = 2;

function previewScreen(s: ManagerState, kit: RenderKit): Parts {
    const panel = currentPanel(s);
    if (!panel) return listScreen(s, kit);
    const built = buildPanelPayload(panel, visibleOf(s)).components.map((c) => disabled(c.toJSON()));
    // The Back row (row + button) shares the message with the panel.
    const needed = measure(built).components + BACK_ROW_COMPONENTS;
    if (needed > PANEL_LIMITS.components) {
        const box = accent(panel.color);
        text(box, `## Preview\nThis preview needs ${needed} components; a message holds ${PANEL_LIMITS.components}.`);
        return [box, row(kit.button("back", (b) => b.setLabel("Back")))];
    }
    return [...(built as Parts), row(kit.button("back", (b) => b.setLabel("Back")))];
}

function reportScreen(s: ManagerState, kit: RenderKit): Parts {
    const box = accent();
    const report = s.report;
    const lines = ["## One panel per type"];
    if (report) {
        lines.push(`- **Posted:** ${report.panels.length} in <#${report.channelId}>`);
        for (const panel of report.panels) lines.push(`> ${panel.name}`);
        if (report.failed.length > 0) {
            lines.push(`- **Failed:** ${report.failed.length}`);
            for (const f of report.failed) lines.push(`> **${f.typeName}:** ${f.reason}`);
        }
    }
    text(box, lines.join("\n"));
    return [box, row(kit.button("back", (b) => b.setLabel("Back")))];
}

const SCREENS: Record<ManagerScreen, (s: ManagerState, kit: RenderKit) => Parts> = {
    list: listScreen,
    editor: editorScreen,
    channel: channelScreen,
    preview: previewScreen,
    report: reportScreen,
    ...entriesScreens,
};

export function renderManager(s: ManagerState, kit: RenderKit): ViewRender {
    return { flags: MessageFlags.IsComponentsV2, components: SCREENS[s.screen](s, kit), allowedMentions: NO_PINGS };
}
