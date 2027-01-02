import { ButtonStyle } from "discord.js";
import { addDivider, addItems, type Item, type RenderKit } from "@/define";
import type { ButtonStyleName } from "../types";
import {
    capitalize,
    currentEntry,
    currentGroup,
    currentPanel,
    entryLabel,
    LAYOUTS,
    MAX_GROUPS,
    type ManagerScreen,
    type ManagerState,
    typeOf,
} from "./panel-manager.state";
import { accent, listFooter, type Parts, pageSlice, row, text } from "./panel-manager.ui";
import { button, COMPACT, headline, note, plural, status, typeTitle } from "./settings.screens";

export const BUTTON_STYLES: ButtonStyleName[] = ["primary", "secondary", "success", "danger"];
export const GROUP_STYLES = ["classic", "inline"] as const;
export const NO_GROUP = "none";
/** Discord allows 25 options in one select. */
const MAX_SELECT_OPTIONS = 25;

/** Discord calls them primary, secondary and so on; admins see a color. */
const BUTTON_COLORS: Record<ButtonStyleName, { emoji: string; label: string }> = {
    primary: { emoji: "🟦", label: "Blue" },
    secondary: { emoji: "⬛", label: "Gray" },
    success: { emoji: "🟩", label: "Green" },
    danger: { emoji: "🟥", label: "Red" },
};

function entriesScreen(s: ManagerState, kit: RenderKit): Parts {
    const panel = currentPanel(s);
    const box = accent(panel?.color);
    headline(box, `## ${panel?.name ?? "Panel"}: ticket types`);
    if (s.entries.length === 0) text(box, "No ticket types yet.");
    const items: Item[] = pageSlice(s.entries, s.page).map((entry, slot) => {
        const type = typeOf(s, entry.type_id);
        const name = typeTitle({ emoji: entry.emoji || type?.emoji || null, name: entryLabel(s, entry) });
        const color = BUTTON_COLORS[entry.style ?? "primary"];
        const off = type?.enabled === false ? `${status(false)} ` : "";
        return {
            text: `- **${name}**\n> ${off}\`${color.emoji} ${color.label}\``,
            button: kit.button(`entry:${slot}`, (b) => b.setLabel("Edit")),
        };
    });
    addItems(box, items);

    const inPanel = new Set(s.entries.map((e) => e.type_id));
    const addable = s.types.filter((t) => !inPanel.has(t.id)).slice(0, MAX_SELECT_OPTIONS);
    if (addable.length > 0) {
        addDivider(box);
        box.addActionRowComponents(
            kit.row(
                kit.stringSelect("addType", (m) =>
                    m
                        .setPlaceholder("Add ticket types")
                        .setMinValues(1)
                        .setMaxValues(addable.length)
                        .addOptions(
                            addable.map((t) => ({
                                label: t.name.slice(0, 100),
                                value: String(t.id),
                                ...(t.enabled ? {} : { description: "Disabled, so members won't see it" }),
                            })),
                        ),
                ),
            ),
        );
    } else if (s.types.length === 0) {
        text(box, "This server has no ticket types yet.");
    }
    return [box, ...listFooter(s, kit, s.entries.length, [kit.button("back", (b) => b.setLabel("Back"))])];
}

function entryScreen(s: ManagerState, kit: RenderKit): Parts {
    const panel = currentPanel(s);
    const entry = currentEntry(s);
    if (!panel || !entry) return entriesScreen(s, kit);
    const type = typeOf(s, entry.type_id);
    const box = accent(panel.color);
    headline(box, `## ${typeTitle({ emoji: entry.emoji || type?.emoji || null, name: entryLabel(s, entry) })}`);
    if (type?.enabled === false) {
        text(box, `**Status:** ${status(false)}\n${note("Hidden from the panel until the ticket type is enabled.")}`);
        addDivider(box);
    }
    const own = [entry.emoji, entry.label].filter(Boolean).join(" ");
    const changes = note("Changes the name and emoji on this panel only.");
    addItems(
        box,
        [{ text: `**Button text:** ${own || "Same as the type"}`, note: changes, button: button(kit, "entryEdit", "Edit") }],
        COMPACT,
    );
    addDivider(box);
    text(box, "**Button color**");
    box.addActionRowComponents(
        kit.row(
            kit.stringSelect("entryStyle", (m) =>
                m.addOptions(
                    BUTTON_STYLES.map((value) => ({
                        label: BUTTON_COLORS[value].label,
                        emoji: BUTTON_COLORS[value].emoji,
                        value,
                        default: value === (entry.style ?? "primary"),
                    })),
                ),
            ),
        ),
    );
    if (panel.layout === "grouped" && panel.groups.length > 0) {
        text(box, "**Group**");
        box.addActionRowComponents(
            kit.row(
                kit.stringSelect("entryGroup", (m) =>
                    m.addOptions(
                        { label: "No group", value: NO_GROUP, default: !panel.groups.some((g) => g.key === entry.group_key) },
                        ...panel.groups.map((g) => ({
                            label: g.title.slice(0, 100),
                            value: g.key,
                            default: g.key === entry.group_key,
                        })),
                    ),
                ),
            ),
        );
    }
    addDivider(box);
    const index = s.entries.indexOf(entry);
    box.addActionRowComponents(
        kit.row(
            kit.button("entryUp", (b) => b.setLabel("Move up").setDisabled(index <= 0)),
            kit.button("entryDown", (b) => b.setLabel("Move down").setDisabled(index >= s.entries.length - 1)),
            kit.button("entryRemove", (b) => b.setLabel("Remove").setStyle(ButtonStyle.Danger)),
        ),
    );
    return [box, row(button(kit, "back", "Back"))];
}

function groupsScreen(s: ManagerState, kit: RenderKit): Parts {
    const panel = currentPanel(s);
    const box = accent(panel?.color);
    headline(box, `## ${panel?.name ?? "Panel"}: groups`);
    const groups = panel?.groups ?? [];
    if (groups.length === 0) text(box, "No groups yet.");
    const items: Item[] = pageSlice(groups, s.page).map((g, slot) => ({
        text: `- **${g.title}**\n> \`🎫 ${s.entries.filter((e) => e.group_key === g.key).length}\``,
        button: kit.button(`group:${slot}`, (b) => b.setLabel("Edit")),
    }));
    addItems(box, items);
    return [
        box,
        ...listFooter(s, kit, groups.length, [
            kit.button("groupAdd", (b) =>
                b
                    .setLabel("Add group")
                    .setStyle(ButtonStyle.Success)
                    .setDisabled(groups.length >= MAX_GROUPS),
            ),
            kit.button("back", (b) => b.setLabel("Back")),
        ]),
    ];
}

function groupScreen(s: ManagerState, kit: RenderKit): Parts {
    const panel = currentPanel(s);
    const group = currentGroup(s);
    if (!panel || !group) return groupsScreen(s, kit);
    const box = accent(panel.color);
    const members = s.entries.filter((e) => e.group_key === group.key).length;
    headline(box, `## ${group.title}`);
    addItems(
        box,
        [
            {
                text: `**Name:** ${group.title}`,
                note: note(`${plural(members, "ticket type")} under it.`),
                button: button(kit, "groupRename", "Edit"),
            },
        ],
        COMPACT,
    );
    addDivider(box);
    text(box, "**Layout**");
    box.addActionRowComponents(
        kit.row(
            kit.stringSelect("groupStyle", (m) =>
                m.addOptions(
                    GROUP_STYLES.map((value) => ({
                        label: capitalize(value),
                        value,
                        description: LAYOUTS[value],
                        default: value === group.style,
                    })),
                ),
            ),
        ),
    );
    addDivider(box);
    const index = panel.groups.indexOf(group);
    box.addActionRowComponents(
        kit.row(
            kit.button("groupUp", (b) => b.setLabel("Move up").setDisabled(index <= 0)),
            kit.button("groupDown", (b) => b.setLabel("Move down").setDisabled(index >= panel.groups.length - 1)),
            kit.button("groupRemove", (b) => b.setLabel("Remove").setStyle(ButtonStyle.Danger)),
        ),
    );
    return [box, row(button(kit, "back", "Back"))];
}

export const entriesScreens: Record<
    Extract<ManagerScreen, "entries" | "entry" | "groups" | "group">,
    (s: ManagerState, kit: RenderKit) => Parts
> = {
    entries: entriesScreen,
    entry: entryScreen,
    groups: groupsScreen,
    group: groupScreen,
};
