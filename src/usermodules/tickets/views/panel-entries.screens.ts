import { ButtonStyle } from "discord.js";
import { addDivider, addItems, type Item, type RenderKit } from "@/define";
import type { ButtonStyleName } from "../types";
import {
    currentEntry,
    currentGroup,
    currentPanel,
    entryLabel,
    MAX_GROUPS,
    type ManagerScreen,
    type ManagerState,
    typeOf,
} from "./panel-manager.state";
import { accent, listFooter, type Parts, pageSlice, row, text } from "./panel-manager.ui";

export const BUTTON_STYLES: ButtonStyleName[] = ["primary", "secondary", "success", "danger"];
export const GROUP_STYLES = ["classic", "inline"] as const;
export const NO_GROUP = "none";
/** Discord allows 25 options in one select. */
const MAX_SELECT_OPTIONS = 25;

const cap = (value: string) => `${value[0]?.toUpperCase()}${value.slice(1)}`;

function entriesScreen(s: ManagerState, kit: RenderKit): Parts {
    const panel = currentPanel(s);
    const box = accent(panel?.color);
    text(box, `## ${panel?.name ?? "Panel"}: ticket types`);
    if (s.entries.length === 0) text(box, "No ticket types yet.");
    const items: Item[] = pageSlice(s.entries, s.page).map((entry, slot) => {
        const type = typeOf(s, entry.type_id);
        const emoji = entry.emoji || type?.emoji;
        return {
            text: `${emoji ? `${emoji} ` : ""}**${entryLabel(s, entry)}**`,
            note: type?.enabled === false ? "-# ❌ Disabled, hidden from the panel" : undefined,
            button: kit.button(`entry:${slot}`, (b) => b.setLabel("Edit")),
        };
    });
    if (items.length > 0) {
        addDivider(box);
        addItems(box, items, { notesBeside: true });
    }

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
                                ...(t.enabled ? {} : { description: "Disabled" }),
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
    const emoji = entry.emoji || type?.emoji;
    const lines = [
        `## ${emoji ? `${emoji} ` : ""}${entryLabel(s, entry)}`,
        `- **Type:** ${type?.name ?? "Unknown"}`,
        `- **Button:** ${cap(entry.style ?? "primary")}`,
    ];
    if (panel.layout === "grouped") {
        lines.push(`- **Group:** ${panel.groups.find((g) => g.key === entry.group_key)?.title ?? "None"}`);
    }
    if (type?.enabled === false) lines.push("- **Status:** ❌ Disabled, hidden from the panel");
    text(box, lines.join("\n"));
    box.addActionRowComponents(
        kit.row(
            kit.stringSelect("entryStyle", (m) =>
                m.setPlaceholder("Button style").addOptions(
                    BUTTON_STYLES.map((value) => ({
                        label: cap(value),
                        value,
                        default: value === (entry.style ?? "primary"),
                    })),
                ),
            ),
        ),
    );
    if (panel.layout === "grouped" && panel.groups.length > 0) {
        box.addActionRowComponents(
            kit.row(
                kit.stringSelect("entryGroup", (m) =>
                    m.setPlaceholder("Group").addOptions(
                        { label: "No group", value: NO_GROUP, default: !entry.group_key },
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
    const index = s.entries.indexOf(entry);
    return [
        box,
        row(
            kit.button("entryEdit", (b) => b.setLabel("Edit")),
            kit.button("entryUp", (b) => b.setLabel("Move up").setDisabled(index <= 0)),
            kit.button("entryDown", (b) => b.setLabel("Move down").setDisabled(index >= s.entries.length - 1)),
            kit.button("entryRemove", (b) => b.setLabel("Remove").setStyle(ButtonStyle.Danger)),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
}

function groupsScreen(s: ManagerState, kit: RenderKit): Parts {
    const panel = currentPanel(s);
    const box = accent(panel?.color);
    text(box, `## ${panel?.name ?? "Panel"}: groups`);
    const groups = panel?.groups ?? [];
    if (groups.length === 0) text(box, "No groups yet.");
    const items: Item[] = pageSlice(groups, s.page).map((g, slot) => ({
        text: `**${g.title}**`,
        note: `-# ${s.entries.filter((e) => e.group_key === g.key).length} types, ${g.style}`,
        button: kit.button(`group:${slot}`, (b) => b.setLabel("Edit")),
    }));
    if (items.length > 0) {
        addDivider(box);
        addItems(box, items, { notesBeside: true });
    }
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
    text(box, [`## ${group.title}`, `- **Style:** ${cap(group.style)}`, `- **Types:** ${members}`].join("\n"));
    box.addActionRowComponents(
        kit.row(
            kit.stringSelect("groupStyle", (m) =>
                m
                    .setPlaceholder("Style")
                    .addOptions(GROUP_STYLES.map((value) => ({ label: cap(value), value, default: value === group.style }))),
            ),
        ),
    );
    const index = panel.groups.indexOf(group);
    return [
        box,
        row(
            kit.button("groupRename", (b) => b.setLabel("Rename")),
            kit.button("groupUp", (b) => b.setLabel("Move up").setDisabled(index <= 0)),
            kit.button("groupDown", (b) => b.setLabel("Move down").setDisabled(index >= panel.groups.length - 1)),
            kit.button("groupRemove", (b) => b.setLabel("Remove").setStyle(ButtonStyle.Danger)),
            kit.button("back", (b) => b.setLabel("Back")),
        ),
    ];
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
