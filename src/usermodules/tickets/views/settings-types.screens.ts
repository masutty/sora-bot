import { ButtonStyle, ChannelType } from "discord.js";
import { addDivider, addItems, type Item, paginationRow, type RenderKit, type ViewRender } from "@/define";
import { mergeAuthorPerms } from "../services/author-perms";
import type { LiveType } from "../services/live";
import { settings } from "../settings";
import type { MentionMode, Question, TypeRow } from "../types";
import { NOT_SET } from "./limits";
import {
    addWarnings,
    backRow,
    box,
    button,
    COMPACT,
    headline,
    note,
    onOff,
    permItems,
    roles,
    status,
    toggle,
    typeTitle,
    wrap,
} from "./settings.screens";
import type { SettingsState } from "./settings.view";

export const TYPES_PER_PAGE = settings.listPerPage;
export const typePageCount = (count: number) => Math.max(1, Math.ceil(count / TYPES_PER_PAGE));

const MENTION_LABEL: Record<MentionMode, { label: string; description: string }> = {
    staff: { label: "Staff roles", description: "Ping the staff roles of the type" },
    none: { label: "Nobody", description: "Ping only the author" },
    roles: { label: "Chosen roles", description: "Ping the roles you pick" },
};

export const currentType = (s: SettingsState): LiveType | undefined => s.types.find((t) => t.id === s.typeId);

const typeCategory = (t: LiveType) => (t.category_id ? `<#${t.category_id}>` : "Server default");

const mentionText = (t: TypeRow) =>
    t.mention_mode === "roles" ? `Chosen roles (${roles(t.mention_role_ids)})` : MENTION_LABEL[t.mention_mode].label;

function typeList(s: SettingsState, kit: RenderKit): ViewRender {
    const from = s.page * TYPES_PER_PAGE;
    const shown = s.types.slice(from, from + TYPES_PER_PAGE);
    const container = box();
    headline(container, `## Ticket types (${s.types.length}/${settings.maxTypes})`);
    if (shown.length === 0) container.addTextDisplayComponents((td) => td.setContent("No types yet."));
    const asked = (t: TypeRow) => (t.questions.length > 0 ? ` \`📝 ${t.questions.length}\`` : "");
    addItems(
        container,
        shown.map((t, i) => ({
            text: `- **${typeTitle(t)}**\n> ${status(t.enabled)}${asked(t)}`,
            button: button(kit, `open:${i}`, "Edit"),
        })),
    );
    const row = backRow(
        kit,
        "back",
        kit.button("create", (b) =>
            b
                .setLabel("Create")
                .setStyle(ButtonStyle.Success)
                .setDisabled(s.types.length >= settings.maxTypes),
        ),
    );
    const pages = typePageCount(s.types.length);
    return pages > 1 ? wrap(container, paginationRow(kit, s.page, pages) as never, row) : wrap(container, row);
}

/** What is edited often. The rest is in `typeMore`. */
function typeEditor(s: SettingsState, kit: RenderKit, t: LiveType): ViewRender {
    const container = box(t.color);
    headline(container, t.description ? `## ${typeTitle(t)}\n${t.description}` : `## ${typeTitle(t)}`);
    const flip = kit.button("enabled", (b) =>
        b.setLabel(t.enabled ? "Disable" : "Enable").setStyle(t.enabled ? ButtonStyle.Danger : ButtonStyle.Success),
    );
    addItems(container, [{ text: `**Status:** ${status(t.enabled)}`, button: flip }]);
    addDivider(container);
    const items: Item[] = [
        { text: "**Details**", button: button(kit, "details", "Edit"), note: note("Name, emoji, description and color.") },
        {
            text: `**Questions:** ${t.questions.length} of ${settings.maxQuestions}`,
            button: button(kit, "questions", "Edit"),
            note: note("The form members fill in before the ticket opens."),
        },
        {
            text: `**Ask for confirmation:** ${onOff(t.confirm_open)}`,
            button: toggle(kit, "confirmOpen", t.confirm_open),
            note: note("Members confirm first, so nobody opens a ticket by mistake."),
        },
        {
            text: `**Welcome message:** ${t.welcome_message ? "Custom" : "Default"}`,
            button: button(kit, "welcome", "Edit"),
            note: note("The first message in the ticket."),
        },
        {
            text: `**Mentions:** ${mentionText(t)}`,
            button: button(kit, "mention", "Edit"),
            note: note("Who gets pinged when a ticket opens."),
        },
    ];
    addItems(container, items, COMPACT);
    addDivider(container);
    const more = note("Staff roles, category, permissions, order and delete.");
    addItems(container, [{ text: "**More options**", button: button(kit, "typeMore", "Open"), note: more }], COMPACT);
    addWarnings(container, s.warnings);
    return wrap(container, kit.row(button(kit, "types", "Back")));
}

function typeMore(s: SettingsState, kit: RenderKit, t: LiveType): ViewRender {
    const index = s.types.findIndex((x) => x.id === t.id);
    const container = box(t.color);
    headline(container, `## ${typeTitle(t)}: more options`);
    const items: Item[] = [
        {
            text: `**Staff roles:** ${t.lostStaff ? NOT_SET : roles(t.staff_role_ids, "General staff")}`,
            button: button(kit, "typeRoles", "Edit"),
            note: note("Who handles these tickets; the general staff when empty."),
        },
        {
            text: `**Category:** ${typeCategory(t)}`,
            button: button(kit, "typeCategoryOpen", "Edit"),
            note: note("Where these tickets are created."),
        },
        {
            text: `**Author permissions:** ${t.author_perms ? "Custom" : "Server default"}`,
            button: button(kit, "typePermsOpen", "Edit"),
            note: note("What the author can do in these tickets."),
        },
    ];
    addItems(container, items, COMPACT);
    addWarnings(container, s.warnings);
    addDivider(container);
    container.addActionRowComponents(
        kit.row(
            kit.button("moveUp", (b) => b.setLabel("Move up").setDisabled(index <= 0)),
            kit.button("moveDown", (b) => b.setLabel("Move down").setDisabled(index === s.types.length - 1)),
            button(kit, "duplicate", "Duplicate"),
            kit.button("delete", (b) => b.setLabel("Delete").setStyle(ButtonStyle.Danger)),
        ),
    );
    return wrap(container, backRow(kit, "type"));
}

function staffRoles(s: SettingsState, kit: RenderKit, t: LiveType): ViewRender {
    const container = box(t.color);
    headline(container, `## ${typeTitle(t)}: staff roles`);
    container.addTextDisplayComponents((td) => td.setContent(note("Leave it empty to use the general staff roles.")));
    container.addActionRowComponents(
        kit.row(
            kit.roleSelect("typeStaff", (r) => {
                r.setMinValues(0)
                    .setMaxValues(25)
                    .setPlaceholder(t.lostStaff ? NOT_SET : "General staff");
                return t.staff_role_ids.length > 0 ? r.setDefaultRoles(...t.staff_role_ids.slice(0, 25)) : r;
            }),
        ),
    );
    addWarnings(container, s.warnings);
    const usesOwn = t.staff_role_ids.length > 0 || Boolean(t.lostStaff);
    return wrap(
        container,
        backRow(
            kit,
            "typeMore",
            kit.button("staffDefault", (b) => b.setLabel("Use general staff").setDisabled(!usesOwn)),
        ),
    );
}

function category(s: SettingsState, kit: RenderKit, t: LiveType): ViewRender {
    const container = box(t.color);
    headline(container, `## ${typeTitle(t)}: category`);
    container.addTextDisplayComponents((td) => td.setContent(`**Category:** ${typeCategory(t)}`));
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("typeCategory", (c) => {
                c.setChannelTypes(ChannelType.GuildCategory).setMinValues(1).setMaxValues(1).setPlaceholder("Server default");
                return t.category_id ? c.setDefaultChannels(t.category_id) : c;
            }),
        ),
    );
    addWarnings(container, s.warnings);
    return wrap(
        container,
        backRow(
            kit,
            "typeMore",
            kit.button("categoryDefault", (b) => b.setLabel("Use server default").setDisabled(!t.category_id)),
        ),
    );
}

function typePerms(s: SettingsState, kit: RenderKit, t: TypeRow): ViewRender {
    const container = box(t.color);
    headline(container, `## ${typeTitle(t)}: author permissions`);
    addItems(container, permItems(kit, mergeAuthorPerms(s.guild.author_perms, t.author_perms), "typePerm"), COMPACT);
    addWarnings(container, s.warnings);
    return wrap(
        container,
        backRow(
            kit,
            "typeMore",
            kit.button("permsDefault", (b) => b.setLabel("Use server default").setDisabled(!t.author_perms)),
        ),
    );
}

function mention(s: SettingsState, kit: RenderKit, t: TypeRow): ViewRender {
    const container = box(t.color);
    headline(container, `## ${typeTitle(t)}: mentions`);
    container.addTextDisplayComponents((td) => td.setContent(note("The author is always pinged.")));
    container.addActionRowComponents(
        kit.row(
            kit.stringSelect("mentionMode", (m) =>
                m.addOptions(
                    (Object.keys(MENTION_LABEL) as MentionMode[]).map((mode) => ({
                        value: mode,
                        ...MENTION_LABEL[mode],
                        default: mode === t.mention_mode,
                    })),
                ),
            ),
        ),
    );
    if (t.mention_mode === "roles") {
        container.addActionRowComponents(
            kit.row(
                kit.roleSelect("mentionRoles", (r) => {
                    r.setMinValues(0).setMaxValues(25).setPlaceholder(NOT_SET);
                    return t.mention_role_ids.length > 0 ? r.setDefaultRoles(...t.mention_role_ids.slice(0, 25)) : r;
                }),
            ),
        );
    }
    addWarnings(container, s.warnings);
    return wrap(container, backRow(kit, "type"));
}

const questionSummary = (q: Question) => `${q.long ? "Paragraph" : "Short"}, ${q.required ? "required" : "optional"}`;

function questions(kit: RenderKit, t: TypeRow): ViewRender {
    const container = box(t.color);
    headline(container, `## ${typeTitle(t)}: questions (${t.questions.length}/${settings.maxQuestions})`);
    if (t.questions.length === 0)
        container.addTextDisplayComponents((td) => td.setContent("No questions: the ticket opens without a form."));
    addItems(
        container,
        t.questions.map((q, i) => ({
            text: `**${i + 1}\\. ${q.label}:** ${questionSummary(q)}`,
            button: button(kit, `question:${i}`, "Edit"),
        })),
        COMPACT,
    );
    return wrap(
        container,
        backRow(
            kit,
            "type",
            kit.button("addQuestion", (b) =>
                b
                    .setLabel("Add")
                    .setStyle(ButtonStyle.Success)
                    .setDisabled(t.questions.length >= settings.maxQuestions),
            ),
        ),
    );
}

function question(kit: RenderKit, t: TypeRow, q: Question, index: number): ViewRender {
    const container = box(t.color);
    headline(container, `## Question ${index + 1}`);
    container.addTextDisplayComponents((td) =>
        td.setContent([`- **Label:** ${q.label}`, `- **Placeholder:** ${q.placeholder ?? "None"}`].join("\n")),
    );
    addDivider(container);
    addItems(
        container,
        [
            { text: "**Text**", button: button(kit, "qText", "Edit"), note: note("The question and its placeholder.") },
            {
                text: `**Required:** ${q.required ? "Yes" : "No"}`,
                button: toggle(kit, "qRequired", q.required),
                note: note("Members can't submit the form without an answer."),
            },
            {
                text: `**Answer:** ${q.long ? "Paragraph" : "Short"}`,
                button: button(kit, "qLong", q.long ? "Make short" : "Make paragraph"),
                note: note("A paragraph box fits longer answers."),
            },
        ],
        COMPACT,
    );
    return wrap(
        container,
        kit.row(
            kit.button("qUp", (b) => b.setLabel("Move up").setDisabled(index === 0)),
            kit.button("qDown", (b) => b.setLabel("Move down").setDisabled(index === t.questions.length - 1)),
            kit.button("qRemove", (b) => b.setLabel("Remove").setStyle(ButtonStyle.Danger)),
            button(kit, "questions", "Back"),
        ),
    );
}

/** Renders the Types list and every type screen; null for any other screen. */
export function renderTypeScreens(s: SettingsState, kit: RenderKit): ViewRender | null {
    if (s.screen === "types") return typeList(s, kit);
    const t = currentType(s);
    if (!t) return typeList(s, kit);
    switch (s.screen) {
        case "type":
            return typeEditor(s, kit, t);
        case "typeMore":
            return typeMore(s, kit, t);
        case "typeRoles":
            return staffRoles(s, kit, t);
        case "typeCategory":
            return category(s, kit, t);
        case "typePerms":
            return typePerms(s, kit, t);
        case "mention":
            return mention(s, kit, t);
        case "questions":
            return questions(kit, t);
        case "question": {
            const q = s.questionIndex === null ? undefined : t.questions[s.questionIndex];
            return q ? question(kit, t, q, s.questionIndex as number) : questions(kit, t);
        }
        default:
            return null;
    }
}
