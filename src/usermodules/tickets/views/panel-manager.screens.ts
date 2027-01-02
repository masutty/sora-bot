import { ButtonStyle, ChannelType, MessageFlags } from "discord.js";
import { addDivider, addItems, type Item, type RenderKit, type ViewRender } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { settings } from "../settings";
import type { Layout, PanelRow } from "../types";
import { buildPanelPayload, measure, PANEL_LIMITS, visibleEntries } from "./panel.render";
import { entriesScreens } from "./panel-entries.screens";
import {
    capitalize,
    currentPanel,
    hex,
    LAYOUTS,
    type ManagerScreen,
    type ManagerState,
    refusalText,
    statusOf,
    visibleOf,
} from "./panel-manager.state";
import { accent, listFooter, type Parts, pageSlice, row, text } from "./panel-manager.ui";
import { addWarnings, button, COMPACT, headline, note, onOff, plural, toggle } from "./settings.screens";

function listScreen(s: ManagerState, kit: RenderKit): Parts {
    const box = accent();
    headline(box, "## Ticket panels");
    if (s.panels.length === 0) text(box, "No panels yet.");
    const items: Item[] = pageSlice(s.panels, s.page).map((p, slot) => {
        const shown = visibleEntries(
            s.allEntries.filter((e) => e.panel_id === p.id),
            s.types,
        ).length;
        const where = p.channel_id ? ` <#${p.channel_id}>` : "";
        return {
            text: `- **${p.name}**\n> ${statusOf(s, p).text} \`🎫 ${shown}\`${where}`,
            button: kit.button(`open:${slot}`, (b) => b.setLabel("Edit")),
        };
    });
    addItems(box, items);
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
            kit.button("exit", (b) => b.setLabel("Back")),
        ]),
    ];
}

/** What members see now, and the one button that changes it. */
function statusItem(s: ManagerState, kit: RenderKit, panel: PanelRow): Item {
    const { status, text: shown } = statusOf(s, panel);
    const where = panel.channel_id ? `<#${panel.channel_id}>` : "";
    const action = (key: string, label: string, enabled = true) =>
        kit.button(key, (b) =>
            b
                .setLabel(label)
                .setStyle(status === "posted" ? ButtonStyle.Secondary : ButtonStyle.Primary)
                .setDisabled(!enabled || !s.fit.ok),
        );
    const line = `**Status:** ${shown}`;
    switch (status) {
        case "unposted":
            return { text: line, note: note("Members can't see this panel yet."), button: action("publish", "Publish") };
        case "gone":
            return { text: line, note: note(`Someone deleted it in ${where}. Post it again.`), button: action("repost", "Repost") };
        case "changed":
            return { text: `${line} ${where}`, note: note("Members still see the old version."), button: action("update", "Update") };
        case "posted":
            return { text: `${line} ${where}`, note: note("Members see the latest version."), button: action("update", "Update", false) };
    }
}

/** What is edited often, and publishing. The rest is in `moreScreen`. */
function editorScreen(s: ManagerState, kit: RenderKit): Parts {
    const panel = currentPanel(s);
    if (!panel) return listScreen(s, kit);
    const box = accent(panel.color);
    headline(box, `## ${panel.name}`);
    addItems(box, [statusItem(s, kit, panel)], COMPACT);
    addDivider(box);
    const items: Item[] = [
        { text: "**Content**", note: note("Title, text and footer."), button: button(kit, "content", "Edit") },
        {
            text: `**Ticket types:** ${visibleOf(s).length} shown`,
            note: note("What members can pick, and its order."),
            button: button(kit, "entries", "Edit"),
        },
    ];
    if (panel.layout === "grouped") {
        items.push({
            text: `**Groups:** ${panel.groups.length}`,
            note: note("The headings that types go under."),
            button: button(kit, "groups", "Edit"),
        });
    }
    addItems(box, items, COMPACT);
    addDivider(box);
    const more = note("Layout, images, color, move and delete.");
    addItems(box, [{ text: "**More options**", note: more, button: button(kit, "more", "Open") }], COMPACT);
    addWarnings(box, s.fit.ok ? [] : [refusalText(s.fit)]);
    return [box, row(button(kit, "preview", "Preview"), button(kit, "back", "Back"))];
}

function moreScreen(s: ManagerState, kit: RenderKit): Parts {
    const panel = currentPanel(s);
    if (!panel) return listScreen(s, kit);
    const box = accent(panel.color);
    headline(box, `## ${panel.name}: more options`);
    text(box, "**Layout**");
    box.addActionRowComponents(
        kit.row(
            kit.stringSelect("layout", (m) =>
                m.addOptions(
                    (Object.keys(LAYOUTS) as Layout[]).map((value) => ({
                        label: capitalize(value),
                        value,
                        description: LAYOUTS[value],
                        default: value === panel.layout,
                    })),
                ),
            ),
        ),
    );
    addDivider(box);
    const images = [panel.banner_url && "banner", panel.thumbnail_url && "thumbnail"].filter(Boolean).join(" and ");
    addItems(
        box,
        [
            {
                text: `**Images:** ${images ? capitalize(images) : "None"}`,
                note: note("A banner on top and a small picture beside the text."),
                button: button(kit, "images", "Edit"),
            },
            {
                text: `**Color:** ${panel.color === null ? "Default" : hex(panel.color)}`,
                note: note("The line on the left of the panel."),
                button: button(kit, "color", "Edit"),
            },
            {
                text: `**Dividers:** ${onOff(panel.dividers)}`,
                note: note("Thin lines between ticket types."),
                button: toggle(kit, "dividers", panel.dividers),
            },
        ],
        COMPACT,
    );
    addWarnings(box, s.fit.ok ? [] : [refusalText(s.fit)]);
    addDivider(box);
    const actions = [button(kit, "duplicate", "Duplicate"), kit.button("delete", (b) => b.setLabel("Delete").setStyle(ButtonStyle.Danger))];
    if (panel.channel_id && panel.message_id) actions.unshift(button(kit, "move", "Move"));
    box.addActionRowComponents(kit.row(...actions));
    return [box, row(button(kit, "back", "Back"))];
}

function channelCopy(s: ManagerState): { title: string; body: string; confirm: string } {
    const panel = currentPanel(s);
    switch (s.channelAction) {
        case "publish":
            return { title: `Publish ${panel?.name}`, body: "Pick the channel where members open tickets.", confirm: "Publish" };
        case "move":
            return {
                title: `Move ${panel?.name}`,
                body: `It is in <#${panel?.channel_id}> now. That message is deleted after the move.`,
                confirm: "Move",
            };
        case "onePerType": {
            const count = plural(s.types.filter((t) => t.enabled).length, "panel");
            return { title: "One panel per type", body: `Posts one panel for each enabled type: ${count}.`, confirm: "Create panels" };
        }
    }
}

function channelScreen(s: ManagerState, kit: RenderKit): Parts {
    const copy = channelCopy(s);
    const box = accent(s.channelAction === "onePerType" ? null : currentPanel(s)?.color);
    headline(box, `## ${copy.title}`);
    text(box, copy.body);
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
    addWarnings(box, s.channelProblem ? [s.channelProblem] : []);
    const ready = Boolean(s.channelId) && !s.channelProblem;
    return [
        box,
        row(
            kit.button("confirmChannel", (b) => b.setLabel(copy.confirm).setStyle(ButtonStyle.Primary).setDisabled(!ready)),
            button(kit, "back", "Back"),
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
        text(box, `## Preview\nThis panel is too big to preview here.${s.fit.ok ? " You can still post it." : ""}`);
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
    more: moreScreen,
    channel: channelScreen,
    preview: previewScreen,
    report: reportScreen,
    ...entriesScreens,
};

export function renderManager(s: ManagerState, kit: RenderKit): ViewRender {
    return { flags: MessageFlags.IsComponentsV2, components: SCREENS[s.screen](s, kit), allowedMentions: NO_PINGS };
}
