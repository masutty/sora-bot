import { ButtonStyle } from "discord.js";
import {
    confirm,
    defineView,
    type HandlerContext,
    type HandlerResult,
    type ModalSpec,
    paginationHandlers,
    type ViewDefinition,
} from "@/define";
import { EmbedFormatter } from "@/utils/format";
import type * as guildRepo from "../repository/guilds.repository";
import type * as typeRepo from "../repository/types.repository";
import { AUTHOR_PERM_KEYS, mergeAuthorPerms } from "../services/author-perms";
import { formatMissing, logChannelMissing } from "../services/bot-perms";
import { type Exists, type LiveType, liveGuild, livePanel, liveType, lostWarnings } from "../services/live";
import type { PanelService } from "../services/panel.service";
import { mentionWarnings, type PermProber, ticketWarnings } from "../services/predict";
import { TEMPLATE_VARIABLES } from "../services/template";
import { settings } from "../settings";
import {
    type AuthorPerms,
    type GuildRow,
    type LogEvent,
    type MentionMode,
    type PanelRow,
    type Question,
    TicketsError,
    type TypeRow,
} from "../types";
import { adminOnly, assertAdmin, assertMayMention, assertSees, type Drafts, form, type Who } from "./guard";
import {
    copyName,
    DESCRIPTION_MAX,
    NAME_MAX,
    type Parsed,
    parseMaxOpen,
    parseQuestionText,
    parseTypeDetails,
    parseWelcome,
    WELCOME_MAX,
} from "./settings.input";
import { renderGeneralScreens } from "./settings.screens";
import { currentType, renderTypeScreens, TYPES_PER_PAGE, typePageCount } from "./settings-types.screens";
import { mentionRoleIds } from "./ticket.render";

export type SettingsScreen =
    | "hub"
    | "server"
    | "how"
    | "category"
    | "limits"
    | "roles"
    | "perms"
    | "logs"
    | "types"
    | "type"
    | "typeMore"
    | "typeRoles"
    | "typeCategory"
    | "typePerms"
    | "mention"
    | "questions"
    | "question";

export interface SettingsState {
    screen: SettingsScreen;
    guild: GuildRow;
    types: LiveType[];
    panels: PanelRow[];
    /** Only a server administrator changes who the Ticket Admins are. */
    canEditAdmins: boolean;
    /** Page of the Types list (0-based). */
    page: number;
    typeId: number | null;
    questionIndex: number | null;
    /** Bot-permission problems of the screen shown; see `screenWarnings`. */
    warnings: string[];
    drafts: Drafts;
}

type Ctx = HandlerContext<SettingsState, void>;

/** Everything the panel needs from the outside, injected so tests never touch the database or Discord. */
export interface SettingsDeps {
    guildId: string;
    who: Who;
    exists: Exists;
    listPanels(guildId: string): Promise<PanelRow[]>;
    getGuild(guildId: string): Promise<GuildRow>;
    upsertGuild(guildId: string, patch: guildRepo.GuildPatch): Promise<GuildRow>;
    listTypes(guildId: string): Promise<TypeRow[]>;
    insertType(guildId: string, data: typeRepo.NewType): Promise<TypeRow>;
    updateType(id: number, patch: typeRepo.TypePatch): Promise<TypeRow | null>;
    deleteType(id: number): Promise<boolean>;
    moveType(guildId: string, id: number, direction: -1 | 1): Promise<boolean>;
    duplicateType(id: number, name: string): Promise<TypeRow | null>;
    /** Both refreshers never throw. */
    panels: Pick<PanelService, "refreshPanelsForType" | "refreshGuildPanels">;
    /** What the bot can do in the places the screens point at, for the permission warnings. */
    probe: PermProber;
    /** Puts the role overwrites of the guild's open tickets back in line with the role lists; never throws. */
    resyncRoles(guildId: string): Promise<void>;
    /** The panel manager and the setup, as children on the same message. */
    openPanels(c: Ctx): Promise<void>;
    openSetup(c: Ctx): Promise<void>;
}

const RED = 0xda373c;

/** The parsed value of a form, or the refusal the admin is told. */
function accepted<T>(parsed: Parsed<T>): T {
    if (!parsed.ok) throw new TicketsError(parsed.reason);
    return parsed.value;
}

/** `/ticket settings`: the one hub for server settings, panels, ticket types and their forms. Every change is saved at once. */
export function settingsView(deps: SettingsDeps): ViewDefinition<SettingsState, void, void> {
    const { guildId } = deps;

    /** What the screens show: saved channels and roles that are gone read as not set. */
    async function load() {
        const [guild, types, panels] = await Promise.all([deps.getGuild(guildId), deps.listTypes(guildId), deps.listPanels(guildId)]);
        return {
            guild: liveGuild(guild, deps.exists),
            types: types.map((t) => liveType(t, deps.exists)),
            panels: panels.map((p) => livePanel(p, deps.exists)),
        };
    }

    async function reload(s: SettingsState): Promise<void> {
        Object.assign(s, await load());
        s.page = Math.min(s.page, typePageCount(s.types.length) - 1);
        if (s.typeId !== null && !s.types.some((t) => t.id === s.typeId))
            Object.assign(s, { screen: "types", typeId: null, questionIndex: null });
    }

    const saveGuild = async (c: Ctx, patch: guildRepo.GuildPatch) => {
        c.state.guild = liveGuild(await deps.upsertGuild(guildId, patch), deps.exists);
    };

    /** Saves a role list, then fixes the overwrites of the tickets that are open. */
    const saveRoles = async (c: Ctx, patch: guildRepo.GuildPatch) => {
        await saveGuild(c, patch);
        await deps.resyncRoles(guildId);
    };

    const defaultWarnings = (guild: GuildRow) =>
        ticketWarnings(deps.probe, {
            guildId,
            categoryId: guild.default_category_id,
            adminRoleIds: guild.admin_role_ids,
            staffRoleIds: guild.staff_role_ids,
            type: null,
            authorPerms: mergeAuthorPerms(guild.author_perms),
        });

    async function logWarnings(guild: GuildRow): Promise<string[]> {
        if (!guild.log_channel_id) return [];
        const log = await deps.probe.channelPerms(guild.log_channel_id);
        if (!log) return [`I can't see <#${guild.log_channel_id}>.`];
        const missing = formatMissing(logChannelMissing(log.have), `#${log.name}`, "post logs");
        return missing ? [missing] : [];
    }

    /** Bot-permission problems of the screen shown. A failed lookup shows none. */
    async function screenWarnings(s: SettingsState): Promise<string[]> {
        const { guild } = s;
        const t = currentType(s);
        try {
            switch (s.screen) {
                case "hub":
                case "server":
                    return [...(await defaultWarnings(guild)), ...(await logWarnings(guild))];
                case "category":
                case "roles":
                case "perms":
                    return await defaultWarnings(guild);
                case "type":
                case "typeMore":
                    return t ? lostWarnings(t) : [];
                case "typeRoles":
                case "typeCategory":
                case "typePerms":
                case "mention": {
                    if (!t) return [];
                    const target = {
                        guildId,
                        categoryId: t.category_id ?? guild.default_category_id,
                        adminRoleIds: guild.admin_role_ids,
                        staffRoleIds: t.lostStaff ? [] : guild.staff_role_ids,
                        type: t,
                        authorPerms: mergeAuthorPerms(guild.author_perms, t.author_perms),
                    };
                    const found =
                        s.screen === "mention"
                            ? await mentionWarnings(deps.probe, target.categoryId, target)
                            : await ticketWarnings(deps.probe, target);
                    return [...lostWarnings(t), ...found];
                }
                case "logs":
                    return await logWarnings(guild);
                default:
                    return [];
            }
        } catch {
            return [];
        }
    }

    /** The type in the editor, or null (and back to the list) when it is gone. */
    async function typeOf(c: Ctx): Promise<TypeRow | null> {
        const t = currentType(c.state);
        if (t) return t;
        await reload(c.state);
        Object.assign(c.state, { screen: "types", typeId: null, questionIndex: null });
        return null;
    }

    /** Saves a type patch; `refresh` re-posts the panels that show the type. */
    async function patchType(c: Ctx, patch: typeRepo.TypePatch, refresh = false): Promise<void> {
        const t = await typeOf(c);
        if (!t) return;
        const saved = await deps.updateType(t.id, patch);
        if (!saved) return void (await reload(c.state));
        c.state.types = c.state.types.map((x) => (x.id === saved.id ? liveType(saved, deps.exists) : x));
        if (refresh) await deps.panels.refreshPanelsForType(guildId, saved.id);
    }

    const go = (screen: SettingsScreen) => (c: Ctx) => {
        c.state.screen = screen;
        if (screen === "types") Object.assign(c.state, { typeId: null, questionIndex: null });
    };

    /** The type modal fields, filled with the type's current values when editing. */
    const detailFields = (t?: TypeRow) => [
        { key: "name", label: "Name", required: true, maxLength: NAME_MAX, value: t?.name },
        {
            key: "emoji",
            label: "Emoji",
            required: false,
            maxLength: 64,
            placeholder: settings.defaultTypeEmoji,
            value: t?.emoji ?? undefined,
        },
        { key: "description", label: "Description", required: false, maxLength: DESCRIPTION_MAX, value: t?.description ?? undefined },
        {
            key: "color",
            label: "Color",
            required: false,
            maxLength: 7,
            placeholder: "#5865F2",
            value: t?.color == null ? undefined : `#${t.color.toString(16).padStart(6, "0")}`,
        },
    ];

    async function questionsOf(c: Ctx): Promise<Question[] | null> {
        const t = await typeOf(c);
        return t ? t.questions.map((q) => ({ ...q })) : null;
    }

    /** Drafts are kept by position: once questions move, an old one would open on another question. */
    const dropQuestionDrafts = (c: Ctx) => {
        for (const key of Object.keys(c.state.drafts)) if (key.startsWith(`question:${c.state.typeId}:`)) delete c.state.drafts[key];
    };

    const currentQuestion = (c: Ctx) => {
        const i = c.state.questionIndex;
        return { i, list: currentType(c.state)?.questions.map((q) => ({ ...q })) ?? [] };
    };

    const editQuestion = (change: (q: Question) => Question) => async (c: Ctx) => {
        const { i, list } = currentQuestion(c);
        if (i === null || !list[i]) return;
        list[i] = change(list[i] as Question);
        await patchType(c, { questions: list });
    };

    const moveQuestion = (direction: -1 | 1) => async (c: Ctx) => {
        const { i, list } = currentQuestion(c);
        if (i === null || !list[i] || !list[i + direction]) return;
        [list[i], list[i + direction]] = [list[i + direction] as Question, list[i] as Question];
        c.state.questionIndex = i + direction;
        dropQuestionDrafts(c);
        await patchType(c, { questions: list });
    };

    /** Turning it on gives ticket authors a permission, so it takes someone who has it. */
    const assertMayAllow = async (key: keyof AuthorPerms, on: boolean) => {
        if (key === "mentionEveryone" && on && !(await deps.who()).mentionEveryone)
            throw new TicketsError("You need **Mention Everyone** to let ticket authors use it.");
    };

    const togglePerm = async (c: Ctx, key: keyof AuthorPerms) => {
        const on = !mergeAuthorPerms(c.state.guild.author_perms)[key];
        await assertMayAllow(key, on);
        await saveGuild(c, { author_perms: { ...c.state.guild.author_perms, [key]: on } });
    };

    const toggleTypePerm = async (c: Ctx, key: keyof AuthorPerms) => {
        const t = await typeOf(c);
        if (!t) return;
        const on = !mergeAuthorPerms(c.state.guild.author_perms, t.author_perms)[key];
        await assertMayAllow(key, on);
        await patchType(c, { author_perms: { ...(t.author_perms ?? {}), [key]: on } });
    };

    /** Runs every handler, then refreshes the warnings of the screen it leaves the view on. */
    function withWarnings(handlers: Record<string, (c: Ctx) => HandlerResult<SettingsState>>) {
        const wrapped = Object.entries(handlers).map(([key, handler]) => [
            key,
            async (c: Ctx) => {
                const next = (await handler(c)) as SettingsState | undefined;
                const s = next ?? c.state;
                s.warnings = await screenWarnings(s);
                return next;
            },
        ]);
        return Object.fromEntries(wrapped) as Record<string, (c: Ctx) => Promise<SettingsState | undefined>>;
    }

    function openType(slot: number) {
        return (c: Ctx) => {
            const t = c.state.types[c.state.page * TYPES_PER_PAGE + slot];
            if (t) Object.assign(c.state, { screen: "type", typeId: t.id });
        };
    }

    function openQuestion(i: number) {
        return (c: Ctx) => {
            if (currentType(c.state)?.questions[i]) Object.assign(c.state, { screen: "question", questionIndex: i });
        };
    }

    async function moveType(c: Ctx, direction: -1 | 1) {
        const t = await typeOf(c);
        if (!t) return;
        await deps.moveType(guildId, t.id, direction);
        await reload(c.state);
        await deps.panels.refreshGuildPanels(guildId);
    }

    const noEveryone = (ids: readonly string[]) => {
        if (ids.includes(guildId)) throw new TicketsError("The everyone role can't be a staff or admin role.");
    };

    /** Only what is added: a role that was already mentioned stays as it is. */
    const mayMention = (ids: readonly string[], before: readonly string[] = []) =>
        assertMayMention(deps.who, deps.probe.roles(ids.filter((id) => !before.includes(id))));

    /** Opens a child menu; what it changed is read again afterwards. */
    const child = (open: (c: Ctx) => Promise<void>) => async (c: Ctx) => {
        await open(c);
        await reload(c.state);
    };

    return defineView<SettingsState, void, void>({
        name: "tickets.settings",
        access: "invoker",
        initial: async () => {
            const [loaded, actor] = await Promise.all([load(), deps.who()]);
            const state: SettingsState = {
                screen: "hub",
                ...loaded,
                canEditAdmins: actor.administrator,
                page: 0,
                typeId: null,
                questionIndex: null,
                warnings: [],
                drafts: {},
            };
            state.warnings = await screenWarnings(state);
            return state;
        },
        render: (s, kit) =>
            renderGeneralScreens(s, kit) ?? renderTypeScreens(s, kit) ?? (renderGeneralScreens({ ...s, screen: "hub" }, kit) as never),
        on: adminOnly<SettingsState, void>(
            deps.who,
            withWarnings({
                ...paginationHandlers<SettingsState>({ pages: (s) => typePageCount(s.types.length) }),
                ...Object.fromEntries(Array.from({ length: TYPES_PER_PAGE }, (_, i) => [`open:${i}`, openType(i)])),
                ...Object.fromEntries(Array.from({ length: settings.maxQuestions }, (_, i) => [`question:${i}`, openQuestion(i)])),
                ...Object.fromEntries(AUTHOR_PERM_KEYS.map((key) => [`perm:${key}`, (c: Ctx) => togglePerm(c, key)])),
                ...Object.fromEntries(AUTHOR_PERM_KEYS.map((key) => [`typePerm:${key}`, (c: Ctx) => toggleTypePerm(c, key)])),

                back: go("hub"),
                server: go("server"),
                how: go("how"),
                close: (c) => c.done(),
                category: go("category"),
                limits: go("limits"),
                roles: go("roles"),
                perms: go("perms"),
                logs: go("logs"),
                types: go("types"),
                typeRoles: go("typeRoles"),
                typeCategoryOpen: go("typeCategory"),
                typePermsOpen: go("typePerms"),
                mention: go("mention"),
                type: go("type"),
                typeMore: go("typeMore"),
                questions: go("questions"),
                panels: child(deps.openPanels),
                setup: child(deps.openSetup),

                maxOpen: (c) =>
                    form(
                        c,
                        deps.who,
                        "maxOpen",
                        {
                            title: "Open tickets per member",
                            fields: [
                                {
                                    key: "max",
                                    label: `1 to ${settings.maxOpenPerUserCap}`,
                                    required: true,
                                    maxLength: 2,
                                    value: String(c.state.guild.max_open_per_user),
                                },
                            ],
                        },
                        async (values) => {
                            await saveGuild(c, { max_open_per_user: accepted(parseMaxOpen(values.max ?? "")) });
                        },
                    ),
                authorClose: (c) => saveGuild(c, { author_can_close: !c.state.guild.author_can_close }),
                defaultCategory: async (c) => {
                    await assertSees(deps.who, c.values[0]);
                    await saveGuild(c, { default_category_id: c.values[0] ?? null });
                },
                adminRoles: async (c) => {
                    if (!(await deps.who()).administrator) throw new TicketsError("Only server administrators can change admin roles.");
                    noEveryone(c.values);
                    await saveRoles(c, { admin_role_ids: c.values });
                },
                staffRoles: async (c) => {
                    noEveryone(c.values);
                    // Whatever the types say now: a new type mentions the general staff until told otherwise.
                    await mayMention(c.values, c.state.guild.staff_role_ids);
                    await saveRoles(c, { staff_role_ids: c.values });
                },
                logChannel: async (c) => {
                    await assertSees(deps.who, c.values[0]);
                    await saveGuild(c, { log_channel_id: c.values[0] ?? null });
                },
                logEvents: (c) => saveGuild(c, { log_events: c.values as LogEvent[] }),
                dmTranscript: (c) => saveGuild(c, { dm_transcript: !c.state.guild.dm_transcript }),

                create: async (c) => {
                    if (c.state.types.length >= settings.maxTypes)
                        return void (await c.notify(`A server can have up to ${settings.maxTypes} types.`));
                    await form(c, deps.who, "newType", { title: "New ticket type", fields: detailFields() }, async (values) => {
                        const created = await deps.insertType(guildId, accepted(parseTypeDetails(values)));
                        await reload(c.state);
                        Object.assign(c.state, { screen: "type", typeId: created.id });
                    });
                },
                details: async (c) => {
                    const t = await typeOf(c);
                    if (!t) return;
                    await form(c, deps.who, `details:${t.id}`, { title: "Type details", fields: detailFields(t) }, (values) =>
                        patchType(c, accepted(parseTypeDetails(values)), true),
                    );
                },
                enabled: async (c) => {
                    const t = await typeOf(c);
                    if (t) await patchType(c, { enabled: !t.enabled }, true);
                },
                confirmOpen: async (c) => {
                    const t = await typeOf(c);
                    if (t) await patchType(c, { confirm_open: !t.confirm_open });
                },
                typeStaff: async (c) => {
                    noEveryone(c.values);
                    const t = await typeOf(c);
                    if (!t) return;
                    if (t.mention_mode === "staff") await mayMention(c.values, t.staff_role_ids);
                    await patchType(c, { staff_role_ids: c.values });
                    await deps.resyncRoles(guildId);
                },
                staffDefault: async (c) => {
                    await patchType(c, { staff_role_ids: [] });
                    await deps.resyncRoles(guildId);
                },
                typeCategory: async (c) => {
                    await assertSees(deps.who, c.values[0]);
                    await patchType(c, { category_id: c.values[0] ?? null });
                },
                categoryDefault: (c) => patchType(c, { category_id: null }),
                permsDefault: (c) => patchType(c, { author_perms: null }),
                mentionMode: async (c) => {
                    const t = await typeOf(c);
                    if (!t) return;
                    const mode = c.values[0] as MentionMode;
                    if (mode !== t.mention_mode) await mayMention(mentionRoleIds(c.state.guild, { ...t, mention_mode: mode }));
                    await patchType(c, { mention_mode: mode });
                },
                mentionRoles: async (c) => {
                    const t = await typeOf(c);
                    if (!t) return;
                    await mayMention(c.values, t.mention_role_ids);
                    await patchType(c, { mention_role_ids: c.values });
                },
                moveUp: (c) => moveType(c, -1),
                moveDown: (c) => moveType(c, 1),
                duplicate: async (c) => {
                    const t = await typeOf(c);
                    if (!t) return;
                    if (c.state.types.length >= settings.maxTypes)
                        return void (await c.notify(`A server can have up to ${settings.maxTypes} types.`));
                    const copy = await deps.duplicateType(t.id, copyName(t.name));
                    await reload(c.state);
                    if (copy) Object.assign(c.state, { screen: "type", typeId: copy.id });
                },
                delete: async (c) => {
                    const t = await typeOf(c);
                    if (!t) return;
                    const removed = await c.open(
                        confirm({
                            name: "tickets.settings.delete",
                            title: `Delete ${t.name}?`,
                            body: "Its panel buttons go too. Open tickets keep working.",
                            color: RED,
                            confirmLabel: "Delete",
                            confirmStyle: ButtonStyle.Danger,
                            onConfirm: async () => {
                                await assertAdmin(deps.who);
                                await deps.deleteType(t.id);
                                return EmbedFormatter.success("Type deleted.");
                            },
                        }),
                        undefined,
                    );
                    if (!removed) return;
                    Object.assign(c.state, { screen: "types", typeId: null, questionIndex: null });
                    await reload(c.state);
                    await deps.panels.refreshGuildPanels(guildId);
                },

                welcome: async (c) => {
                    const t = await typeOf(c);
                    if (!t) return;
                    const variables = TEMPLATE_VARIABLES.join(" ");
                    const spec: ModalSpec = {
                        title: "Welcome message",
                        text: `Variables: ${variables}`,
                        fields: [
                            {
                                key: "welcome",
                                label: "Message (empty uses the default)",
                                style: "paragraph",
                                required: false,
                                maxLength: WELCOME_MAX,
                                placeholder: variables,
                                value: t.welcome_message ?? undefined,
                            },
                        ],
                    };
                    await form(c, deps.who, `welcome:${t.id}`, spec, (values) =>
                        patchType(c, { welcome_message: accepted(parseWelcome(values.welcome ?? "")) }),
                    );
                },

                addQuestion: async (c) => {
                    const list = await questionsOf(c);
                    if (!list) return;
                    if (list.length >= settings.maxQuestions)
                        return void (await c.notify(`A type can have up to ${settings.maxQuestions} questions.`));
                    const spec = { title: "New question", fields: questionFields() };
                    await form(c, deps.who, `newQuestion:${c.state.typeId}`, spec, async (values) => {
                        await patchType(c, {
                            questions: [...list, { ...accepted(parseQuestionText(values)), required: true, long: false }],
                        });
                        Object.assign(c.state, { screen: "question", questionIndex: list.length });
                    });
                },
                qText: async (c) => {
                    const { i, list } = currentQuestion(c);
                    const q = i === null ? undefined : list[i];
                    if (!q) return;
                    const spec = { title: "Question", fields: questionFields(q) };
                    await form(c, deps.who, `question:${c.state.typeId}:${i}`, spec, async (values) => {
                        const parsed = accepted(parseQuestionText(values));
                        const { placeholder: _old, ...rest } = q;
                        await editQuestion(() => ({ ...rest, ...parsed }))(c);
                    });
                },
                qRequired: editQuestion((q) => ({ ...q, required: !q.required })),
                qLong: editQuestion((q) => ({ ...q, long: !q.long })),
                qUp: moveQuestion(-1),
                qDown: moveQuestion(1),
                qRemove: async (c) => {
                    const { i, list } = currentQuestion(c);
                    if (i === null || !list[i]) return;
                    list.splice(i, 1);
                    dropQuestionDrafts(c);
                    await patchType(c, { questions: list });
                    Object.assign(c.state, { screen: "questions", questionIndex: null });
                },
            }),
        ),
    });
}

const questionFields = (q?: Question) => [
    { key: "label", label: "Question", required: true, maxLength: settings.limits.inputLabel, value: q?.label },
    { key: "placeholder", label: "Placeholder", required: false, maxLength: settings.limits.placeholder, value: q?.placeholder },
];
