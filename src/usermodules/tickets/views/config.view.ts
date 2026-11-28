import { ButtonStyle } from "discord.js";
import {
    confirm,
    defineView,
    type GuildCommandContext,
    type HandlerContext,
    type HandlerResult,
    paginationHandlers,
    type ViewDefinition,
} from "@/define";
import { EmbedFormatter } from "@/utils/format";
import * as guildRepo from "../repository/guilds.repository";
import * as typeRepo from "../repository/types.repository";
import { AUTHOR_PERM_KEYS, mergeAuthorPerms } from "../services/author-perms";
import { formatMissing, logChannelMissing } from "../services/bot-perms";
import { configWrites } from "../services/config.service";
import { defaultPanelDeps, type PanelService, panelService } from "../services/panel.service";
import { mentionWarnings, type PermProber, ticketWarnings } from "../services/predict";
import { TEMPLATE_VARIABLES } from "../services/template";
import { defaultTicketDeps, syncStaffOverwrites } from "../services/ticket.service";
import { settings } from "../settings";
import type { AuthorPerms, GuildRow, LogEvent, MentionMode, Question, TypeRow } from "../types";
import {
    copyName,
    DESCRIPTION_MAX,
    NAME_MAX,
    parseMaxOpen,
    parseQuestionText,
    parseTypeDetails,
    parseWelcome,
    WELCOME_MAX,
} from "./config.input";
import { renderGeneralScreens } from "./config.screens";
import { currentType, renderTypeScreens, TYPES_PER_PAGE, typePageCount } from "./config-types.screens";

export type ConfigScreen =
    | "overview"
    | "general"
    | "roles"
    | "perms"
    | "logs"
    | "types"
    | "type"
    | "typeRoles"
    | "typeCategory"
    | "typePerms"
    | "mention"
    | "questions"
    | "question";

export interface ConfigState {
    screen: ConfigScreen;
    guild: GuildRow;
    types: TypeRow[];
    /** Page of the Types list (0-based). */
    page: number;
    typeId: number | null;
    questionIndex: number | null;
    /** Bot-permission problems of the screen shown; see `screenWarnings`. */
    warnings: string[];
}

type Ctx = HandlerContext<ConfigState, void>;

/** Everything the panel needs from the outside, injected so tests never touch the database or Discord. */
export interface ConfigDeps {
    guildId: string;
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
    /** Opens the panel manager from the Panels section; without it the section's button is disabled. */
    openPanels?: (c: Ctx) => Promise<void>;
}

const RED = 0xda373c;

/** `/ticket config`: server settings, ticket types and their forms. Every change is saved at once. */
export function configView(deps: ConfigDeps): ViewDefinition<ConfigState, void, void> {
    const { guildId } = deps;

    async function reload(s: ConfigState): Promise<void> {
        [s.guild, s.types] = await Promise.all([deps.getGuild(guildId), deps.listTypes(guildId)]);
        s.page = Math.min(s.page, typePageCount(s.types.length) - 1);
        if (s.typeId !== null && !s.types.some((t) => t.id === s.typeId))
            Object.assign(s, { screen: "types", typeId: null, questionIndex: null });
    }

    const saveGuild = async (c: Ctx, patch: guildRepo.GuildPatch) => {
        c.state.guild = await deps.upsertGuild(guildId, patch);
    };

    /** Saves a role list, then fixes the overwrites of the tickets that are open. */
    const saveRoles = async (c: Ctx, patch: guildRepo.GuildPatch) => {
        await saveGuild(c, patch);
        await deps.resyncRoles(guildId);
    };

    /** Bot-permission problems of the screen shown. A failed lookup shows none. */
    async function screenWarnings(s: ConfigState): Promise<string[]> {
        const { guild } = s;
        const t = currentType(s);
        try {
            switch (s.screen) {
                case "general":
                case "roles":
                case "perms":
                    return await ticketWarnings(deps.probe, {
                        guildId,
                        categoryId: guild.default_category_id,
                        adminRoleIds: guild.admin_role_ids,
                        staffRoleIds: guild.staff_role_ids,
                        type: null,
                        authorPerms: mergeAuthorPerms(guild.author_perms),
                    });
                case "typeRoles":
                case "typeCategory":
                case "typePerms":
                case "mention": {
                    if (!t) return [];
                    const target = {
                        guildId,
                        categoryId: t.category_id ?? guild.default_category_id,
                        adminRoleIds: guild.admin_role_ids,
                        staffRoleIds: guild.staff_role_ids,
                        type: t,
                        authorPerms: mergeAuthorPerms(guild.author_perms, t.author_perms),
                    };
                    return s.screen === "mention"
                        ? await mentionWarnings(deps.probe, target.categoryId, target)
                        : await ticketWarnings(deps.probe, target);
                }
                case "logs": {
                    if (!guild.log_channel_id) return [];
                    const log = await deps.probe.channelPerms(guild.log_channel_id);
                    if (!log) return [`I can't see <#${guild.log_channel_id}>.`];
                    const missing = formatMissing(logChannelMissing(log.have), `#${log.name}`, "post logs");
                    return missing ? [missing] : [];
                }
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
        c.state.types = c.state.types.map((x) => (x.id === saved.id ? saved : x));
        if (refresh) await deps.panels.refreshPanelsForType(guildId, saved.id);
    }

    const go = (screen: ConfigScreen) => (c: Ctx) => {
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
        await patchType(c, { questions: list });
    };

    const togglePerm = (c: Ctx, key: keyof AuthorPerms) =>
        saveGuild(c, { author_perms: { ...c.state.guild.author_perms, [key]: !mergeAuthorPerms(c.state.guild.author_perms)[key] } });

    const toggleTypePerm = async (c: Ctx, key: keyof AuthorPerms) => {
        const t = await typeOf(c);
        if (!t) return;
        const effective = mergeAuthorPerms(c.state.guild.author_perms, t.author_perms);
        await patchType(c, { author_perms: { ...(t.author_perms ?? {}), [key]: !effective[key] } });
    };

    /** Runs every handler, then refreshes the warnings of the screen it leaves the view on. */
    function withWarnings(handlers: Record<string, (c: Ctx) => HandlerResult<ConfigState>>) {
        const wrapped = Object.entries(handlers).map(([key, handler]) => [
            key,
            async (c: Ctx) => {
                const next = (await handler(c)) as ConfigState | undefined;
                const s = next ?? c.state;
                s.warnings = await screenWarnings(s);
                return next;
            },
        ]);
        return Object.fromEntries(wrapped) as Record<string, (c: Ctx) => Promise<ConfigState | undefined>>;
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

    return defineView<ConfigState, void, void>({
        name: "tickets.config",
        access: "invoker",
        initial: async () => {
            const [guild, types] = await Promise.all([deps.getGuild(guildId), deps.listTypes(guildId)]);
            return { screen: "overview", guild, types, page: 0, typeId: null, questionIndex: null, warnings: [] };
        },
        render: (s, kit) =>
            renderGeneralScreens(s, kit, deps.openPanels !== undefined) ??
            renderTypeScreens(s, kit) ??
            (renderGeneralScreens({ ...s, screen: "overview" }, kit, false) as never),
        on: withWarnings({
            ...paginationHandlers<ConfigState>({ pages: (s) => typePageCount(s.types.length) }),
            ...Object.fromEntries(Array.from({ length: TYPES_PER_PAGE }, (_, i) => [`open:${i}`, openType(i)])),
            ...Object.fromEntries(Array.from({ length: settings.maxQuestions }, (_, i) => [`question:${i}`, openQuestion(i)])),
            ...Object.fromEntries(AUTHOR_PERM_KEYS.map((key) => [`perm:${key}`, (c: Ctx) => togglePerm(c, key)])),
            ...Object.fromEntries(AUTHOR_PERM_KEYS.map((key) => [`typePerm:${key}`, (c: Ctx) => toggleTypePerm(c, key)])),

            back: go("overview"),
            general: go("general"),
            roles: go("roles"),
            perms: go("perms"),
            logs: go("logs"),
            types: go("types"),
            typeRoles: go("typeRoles"),
            typeCategoryOpen: go("typeCategory"),
            typePermsOpen: go("typePerms"),
            mention: go("mention"),
            type: go("type"),
            questions: go("questions"),
            panels: async (c) => {
                await deps.openPanels?.(c);
            },

            maxOpen: async (c) => {
                const values = await c.modal({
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
                });
                if (!values) return;
                const parsed = parseMaxOpen(values.max ?? "");
                if (!parsed.ok) return void (await c.notify(parsed.reason));
                await saveGuild(c, { max_open_per_user: parsed.value });
            },
            authorClose: (c) => saveGuild(c, { author_can_close: !c.state.guild.author_can_close }),
            category: (c) => saveGuild(c, { default_category_id: c.values[0] ?? null }),
            adminRoles: (c) => saveRoles(c, { admin_role_ids: c.values }),
            staffRoles: (c) => saveRoles(c, { staff_role_ids: c.values }),
            logChannel: (c) => saveGuild(c, { log_channel_id: c.values[0] ?? null }),
            logEvents: (c) => saveGuild(c, { log_events: c.values as LogEvent[] }),
            dmTranscript: (c) => saveGuild(c, { dm_transcript: !c.state.guild.dm_transcript }),

            create: async (c) => {
                if (c.state.types.length >= settings.maxTypes)
                    return void (await c.notify(`A server can have up to ${settings.maxTypes} types.`));
                const values = await c.modal({ title: "New ticket type", fields: detailFields() });
                if (!values) return;
                const parsed = parseTypeDetails(values);
                if (!parsed.ok) return void (await c.notify(parsed.reason));
                const created = await deps.insertType(guildId, parsed.value);
                await reload(c.state);
                Object.assign(c.state, { screen: "type", typeId: created.id });
            },
            details: async (c) => {
                const t = await typeOf(c);
                if (!t) return;
                const values = await c.modal({ title: "Type details", fields: detailFields(t) });
                if (!values) return;
                const parsed = parseTypeDetails(values);
                if (!parsed.ok) return void (await c.notify(parsed.reason));
                await patchType(c, parsed.value, true);
            },
            enabled: async (c) => {
                const t = await typeOf(c);
                if (t) await patchType(c, { enabled: !t.enabled }, true);
            },
            typeStaff: async (c) => {
                await patchType(c, { staff_role_ids: c.values });
                await deps.resyncRoles(guildId);
            },
            typeCategory: (c) => patchType(c, { category_id: c.values[0] ?? null }),
            categoryDefault: (c) => patchType(c, { category_id: null }),
            permsDefault: (c) => patchType(c, { author_perms: null }),
            mentionMode: (c) => patchType(c, { mention_mode: c.values[0] as MentionMode }),
            mentionRoles: (c) => patchType(c, { mention_role_ids: c.values }),
            moveUp: (c) => moveType(c, -1),
            moveDown: (c) => moveType(c, 1),
            duplicate: async (c) => {
                const t = await typeOf(c);
                if (!t) return;
                if (c.state.types.length >= settings.maxTypes)
                    return void (await c.notify(`A server can have up to ${settings.maxTypes} types.`));
                const copy = await deps.duplicateType(t.id, copyName(t.name));
                await reload(c.state);
                if (copy) c.state.typeId = copy.id;
            },
            delete: async (c) => {
                const t = await typeOf(c);
                if (!t) return;
                const removed = await c.open(
                    confirm({
                        name: "tickets.config.delete",
                        title: `Delete ${t.name}?`,
                        body: "Its panel buttons go too. Open tickets keep working.",
                        color: RED,
                        confirmLabel: "Delete",
                        confirmStyle: ButtonStyle.Danger,
                        cancelStyle: ButtonStyle.Secondary,
                        onConfirm: async () => {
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
                const values = await c.modal({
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
                });
                if (!values) return;
                const parsed = parseWelcome(values.welcome ?? "");
                if (!parsed.ok) return void (await c.notify(parsed.reason));
                await patchType(c, { welcome_message: parsed.value });
            },

            addQuestion: async (c) => {
                const list = await questionsOf(c);
                if (!list) return;
                if (list.length >= settings.maxQuestions)
                    return void (await c.notify(`A type can have up to ${settings.maxQuestions} questions.`));
                const values = await c.modal({ title: "New question", fields: questionFields() });
                if (!values) return;
                const parsed = parseQuestionText(values);
                if (!parsed.ok) return void (await c.notify(parsed.reason));
                await patchType(c, { questions: [...list, { ...parsed.value, required: true, long: false }] });
                Object.assign(c.state, { screen: "question", questionIndex: list.length });
            },
            qText: async (c) => {
                const { i, list } = currentQuestion(c);
                const q = i === null ? undefined : list[i];
                if (!q) return;
                const values = await c.modal({ title: "Question", fields: questionFields(q) });
                if (!values) return;
                const parsed = parseQuestionText(values);
                if (!parsed.ok) return void (await c.notify(parsed.reason));
                const { placeholder: _old, ...rest } = q;
                await editQuestion(() => ({ ...rest, ...parsed.value }))(c);
            },
            qRequired: editQuestion((q) => ({ ...q, required: !q.required })),
            qLong: editQuestion((q) => ({ ...q, long: !q.long })),
            qUp: moveQuestion(-1),
            qDown: moveQuestion(1),
            qRemove: async (c) => {
                const { i, list } = currentQuestion(c);
                if (i === null || !list[i]) return;
                list.splice(i, 1);
                await patchType(c, { questions: list });
                Object.assign(c.state, { screen: "questions", questionIndex: null });
            },
        }),
    });
}

const questionFields = (q?: Question) => [
    { key: "label", label: "Question", required: true, maxLength: settings.limits.inputLabel, value: q?.label },
    { key: "placeholder", label: "Placeholder", required: false, maxLength: settings.limits.placeholder, value: q?.placeholder },
];

/** The bot's permissions and the roles of the server, looked up in the cache. */
function configProbe(ctx: GuildCommandContext): PermProber {
    const panelDeps = defaultPanelDeps(ctx.client);
    return {
        botId: ctx.client.user?.id ?? "",
        channelPerms: panelDeps.channelPerms,
        async guildPerms() {
            const me = ctx.guild.members.me ?? (await ctx.guild.members.fetchMe());
            return { have: me.permissions.bitfield, name: ctx.guild.name };
        },
        roles: (ids) =>
            ids.flatMap((id) => {
                const role = ctx.guild.roles.cache.get(id);
                return role ? [{ id, mentionable: role.mentionable }] : [];
            }),
    };
}

/** Production deps: the repositories and a panel service bound to the bot client. */
export function buildConfigDeps(ctx: GuildCommandContext, extra: Pick<ConfigDeps, "openPanels"> = {}): ConfigDeps {
    return {
        guildId: ctx.guild.id,
        getGuild: guildRepo.getGuild,
        upsertGuild: configWrites.upsertGuild,
        listTypes: typeRepo.listTypes,
        insertType: configWrites.insertType,
        updateType: configWrites.updateType,
        deleteType: configWrites.deleteType,
        moveType: configWrites.moveType,
        duplicateType: configWrites.duplicateType,
        panels: panelService(defaultPanelDeps(ctx.client)),
        probe: configProbe(ctx),
        resyncRoles: (id) => syncStaffOverwrites(defaultTicketDeps(ctx.client), id),
        ...extra,
    };
}
