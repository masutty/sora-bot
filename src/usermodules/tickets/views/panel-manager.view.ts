import { ButtonStyle } from "discord.js";
import {
    confirm,
    defineView,
    type GuildCommandContext,
    type HandlerContext,
    type ModalSpec,
    paginationHandlers,
    UserFacingError,
    type ViewDefinition,
} from "@/define";
import { EmbedFormatter } from "@/utils/format";
import * as guildRepo from "../repository/guilds.repository";
import * as panelRepo from "../repository/panels.repository";
import * as typeRepo from "../repository/types.repository";
import { type Exists, existsIn, livePanel, liveType } from "../services/live";
import { defaultPanelDeps, type PanelService, panelService, panelWrites } from "../services/panel.service";
import { settings } from "../settings";
import type { ButtonStyleName, Layout, PanelGroup } from "../types";
import { actorOf, adminOnly, assertAdmin, assertSees, form, type Who } from "./guard";
import { capacity } from "./panel.render";
import { BUTTON_STYLES, GROUP_STYLES, NO_GROUP } from "./panel-entries.screens";
import { renderManager } from "./panel-manager.screens";
import {
    type ChannelAction,
    currentEntry,
    currentGroup,
    currentPanel,
    listLength,
    MAX_GROUP_TITLE,
    MAX_GROUPS,
    type ManagerState,
    nextGroupKey,
    pageCount,
    parseColor,
    parseEmoji,
    parseImageUrl,
    parseName,
    parseOptionalText,
    refusalText,
    visibleOf,
} from "./panel-manager.state";

/** What the manager needs from the DB and Discord, injected so tests never touch either. */
export interface PanelManagerDeps {
    guildId: string;
    who: Who;
    exists: Exists;
    store: Pick<
        typeof panelRepo,
        "listPanels" | "updatePanel" | "listGuildEntries" | "addEntry" | "updateEntry" | "removeEntry" | "moveEntry"
    >;
    listTypes: typeof typeRepo.listTypes;
    service: Pick<
        PanelService,
        | "createPanel"
        | "duplicatePanel"
        | "deletePanel"
        | "updatePanel"
        | "publishPanel"
        | "movePanel"
        | "setLayout"
        | "onePanelPerType"
        | "messageGone"
        | "channelProblem"
    >;
}

export function buildPanelManagerDeps(ctx: GuildCommandContext): PanelManagerDeps {
    return {
        guildId: ctx.guild.id,
        who: actorOf(ctx.guild, ctx.user.id, guildRepo.getGuild),
        exists: existsIn(ctx.guild),
        store: { listPanels: panelRepo.listPanels, listGuildEntries: panelRepo.listGuildEntries, ...panelWrites },
        listTypes: typeRepo.listTypes,
        service: panelService(defaultPanelDeps(ctx.client)),
    };
}

type Ctx = HandlerContext<ManagerState, void>;

const LAYOUT_NAMES: Layout[] = ["classic", "inline", "select", "single", "grouped", "compact"];
const GROUP_TITLE = "Group title";

/**
 * The panel manager: the panels list and, per panel, its editor (content, images, color, layout, dividers,
 * types, groups), preview, publish/update, move, duplicate and delete. Opened from settings with
 * `c.open`: Back on the list hands the message back.
 */
export function panelManagerView(deps: PanelManagerDeps): ViewDefinition<ManagerState, void, void> {
    const { guildId, store, service } = deps;

    /** Re-reads everything the screens show; falls back a screen when what was open is gone. */
    async function reload(s: ManagerState): Promise<void> {
        const [panels, types, entries] = await Promise.all([
            store.listPanels(guildId),
            deps.listTypes(guildId),
            store.listGuildEntries(guildId),
        ]);
        s.panels = panels.map((p) => livePanel(p, deps.exists));
        s.types = types.map((t) => liveType(t, deps.exists));
        s.allEntries = entries;
        const panel = currentPanel(s);
        if (!panel) {
            const lost = s.panelId !== null;
            Object.assign(s, { panelId: null, entries: [], typeId: null, groupKey: null, gone: false });
            if (lost) s.screen = "list";
        } else {
            s.entries = entries.filter((e) => e.panel_id === panel.id);
            s.fit = capacity(panel, visibleOf(s));
            if (s.typeId !== null && !currentEntry(s)) {
                s.typeId = null;
                if (s.screen === "entry") s.screen = "entries";
            }
            if (s.groupKey !== null && !currentGroup(s)) {
                s.groupKey = null;
                if (s.screen === "group") s.screen = "groups";
            }
            if (s.screen === "groups" || s.screen === "group") {
                if (panel.layout !== "grouped") s.screen = "editor";
            }
        }
        s.page = Math.min(s.page, pageCount(listLength(s)) - 1);
    }

    /** Moves to another screen, back to the first page. */
    const go = (s: ManagerState, screen: ManagerState["screen"]) => {
        s.screen = screen;
        s.page = 0;
    };

    const slotHandlers = (prefix: string, open: (s: ManagerState, index: number) => void | Promise<void>) =>
        Object.fromEntries(
            Array.from({ length: settings.listPerPage }, (_, slot) => [
                `${prefix}:${slot}`,
                async (c: Ctx) => {
                    await open(c.state, c.state.page * settings.listPerPage + slot);
                    await reload(c.state);
                },
            ]),
        );

    async function patchPanel(c: Ctx, patch: panelRepo.PanelPatch): Promise<void> {
        const panel = currentPanel(c.state);
        if (!panel) return;
        await store.updatePanel(panel.id, patch);
        await reload(c.state);
    }

    async function editContent(c: Ctx): Promise<void> {
        const panel = currentPanel(c.state);
        if (!panel) return;
        const spec: ModalSpec = {
            title: "Content",
            fields: [
                { key: "title", label: "Title", value: panel.title ?? undefined, placeholder: panel.name, required: false, maxLength: 256 },
                { key: "body", label: "Text", style: "paragraph", value: panel.body ?? undefined, required: false, maxLength: 4000 },
                { key: "footer", label: "Footer", value: panel.footer ?? undefined, required: false, maxLength: 256 },
            ],
        };
        await form(c, deps.who, `content:${panel.id}`, spec, (values) =>
            patchPanel(c, {
                title: parseOptionalText(values.title),
                body: parseOptionalText(values.body),
                footer: parseOptionalText(values.footer),
            }),
        );
    }

    async function editImages(c: Ctx): Promise<void> {
        const panel = currentPanel(c.state);
        if (!panel) return;
        const spec: ModalSpec = {
            title: "Images",
            fields: [
                {
                    key: "banner",
                    label: "Banner link",
                    value: panel.banner_url ?? undefined,
                    placeholder: "https://",
                    required: false,
                    maxLength: 512,
                },
                {
                    key: "thumbnail",
                    label: "Thumbnail link",
                    value: panel.thumbnail_url ?? undefined,
                    placeholder: "https://",
                    required: false,
                    maxLength: 512,
                },
            ],
        };
        await form(c, deps.who, `images:${panel.id}`, spec, async (values) =>
            patchPanel(c, {
                banner_url: parseImageUrl(values.banner, "banner"),
                thumbnail_url: parseImageUrl(values.thumbnail, "thumbnail"),
            }),
        );
    }

    async function editColor(c: Ctx): Promise<void> {
        const panel = currentPanel(c.state);
        if (!panel) return;
        const spec: ModalSpec = {
            title: "Color",
            fields: [
                {
                    key: "color",
                    label: "Color (empty for the default)",
                    value: panel.color === null ? undefined : `#${panel.color.toString(16).padStart(6, "0")}`,
                    placeholder: "#5865F2",
                    required: false,
                    maxLength: 7,
                },
            ],
        };
        await form(c, deps.who, `color:${panel.id}`, spec, async (values) => patchPanel(c, { color: parseColor(values.color) }));
    }

    async function setLayout(c: Ctx): Promise<void> {
        const panel = currentPanel(c.state);
        const layout = c.values[0] as Layout | undefined;
        if (!panel || !layout || !LAYOUT_NAMES.includes(layout)) return;
        const result = await service.setLayout(panel.id, layout);
        if (!result.ok) await c.notify(refusalText(result));
        await reload(c.state);
    }

    /** Publish and Repost share the channel the panel already has; Publish asks for one first. */
    async function runUpdate(c: Ctx): Promise<void> {
        const panel = currentPanel(c.state);
        if (!panel) return;
        const result = await service.updatePanel(panel.id);
        if (result.ok) {
            c.state.gone = false;
            await c.notify("Panel updated.");
        } else {
            if ("gone" in result && result.gone) c.state.gone = true;
            await c.notify(refusalText(result));
        }
        await reload(c.state);
    }

    async function repost(c: Ctx): Promise<void> {
        const panel = currentPanel(c.state);
        if (!panel?.channel_id) return;
        const result = await service.publishPanel(panel.id, panel.channel_id);
        if (result.ok) {
            c.state.gone = false;
            await c.notify(`Posted in <#${panel.channel_id}>.`);
        } else {
            await c.notify(refusalText(result));
        }
        await reload(c.state);
    }

    function openChannel(c: Ctx, action: ChannelAction): void {
        Object.assign(c.state, { screen: "channel", channelAction: action, channelId: null, channelProblem: null, page: 0 });
    }

    async function confirmChannel(c: Ctx): Promise<void> {
        const { channelId, channelAction } = c.state;
        const panel = currentPanel(c.state);
        if (!channelId) return;
        await assertSees(deps.who, channelId);
        if (channelAction === "onePerType") {
            const result = await service.onePanelPerType(guildId, channelId);
            if (!result.ok) return void (await c.notify(refusalText(result)));
            c.state.report = { channelId, panels: result.panels, failed: result.failed };
            go(c.state, "report");
            await reload(c.state);
            return;
        }
        if (!panel) return;
        const result =
            channelAction === "move" ? await service.movePanel(panel.id, channelId) : await service.publishPanel(panel.id, channelId);
        if (!result.ok) return void (await c.notify(refusalText(result)));
        c.state.gone = false;
        go(c.state, "editor");
        await reload(c.state);
        await c.notify(`${channelAction === "move" ? "Moved to" : "Posted in"} <#${channelId}>.`);
    }

    async function deletePanel(c: Ctx): Promise<void> {
        const panel = currentPanel(c.state);
        if (!panel) return;
        const deleted = await c.open(
            confirm({
                name: "tickets.panel-delete",
                title: "Delete this panel?",
                body: `**${panel.name}** and its posted message.`,
                color: 0xda373c,
                confirmLabel: "Delete",
                confirmStyle: ButtonStyle.Danger,
                cancelLabel: "Cancel",
                onConfirm: async () => {
                    await assertAdmin(deps.who);
                    await service.deletePanel(panel.id);
                    return EmbedFormatter.info("Panel deleted.");
                },
            }),
            undefined,
        );
        if (deleted !== true) return;
        Object.assign(c.state, { panelId: null, screen: "list", page: 0 });
        await reload(c.state);
    }

    const addTypes = async (c: Ctx) => {
        const panel = currentPanel(c.state);
        if (!panel) return;
        const known = new Set(c.state.types.map((t) => t.id));
        for (const value of c.values) {
            const typeId = Number(value);
            if (known.has(typeId)) await store.addEntry(panel.id, typeId);
        }
        await reload(c.state);
    };

    async function editEntry(c: Ctx): Promise<void> {
        const panel = currentPanel(c.state);
        const entry = currentEntry(c.state);
        if (!panel || !entry) return;
        const spec: ModalSpec = {
            title: "Button",
            fields: [
                { key: "label", label: "Label (empty for the type name)", value: entry.label ?? undefined, required: false, maxLength: 80 },
                {
                    key: "emoji",
                    label: "Emoji (empty for the type emoji)",
                    value: entry.emoji ?? undefined,
                    required: false,
                    maxLength: 64,
                },
            ],
        };
        await form(c, deps.who, `button:${panel.id}:${entry.type_id}`, spec, async (values) => {
            await store.updateEntry(panel.id, entry.type_id, { label: parseOptionalText(values.label), emoji: parseEmoji(values.emoji) });
            await reload(c.state);
        });
    }

    async function moveEntry(c: Ctx, step: -1 | 1): Promise<void> {
        const panel = currentPanel(c.state);
        const entry = currentEntry(c.state);
        if (!panel || !entry) return;
        await store.moveEntry(panel.id, entry.type_id, step);
        await reload(c.state);
    }

    async function setGroups(c: Ctx, groups: PanelGroup[]): Promise<void> {
        await patchPanel(c, { groups });
    }

    async function addGroup(c: Ctx): Promise<void> {
        const panel = currentPanel(c.state);
        if (!panel) return;
        if (panel.groups.length >= MAX_GROUPS) throw new UserFacingError(`A panel can have at most ${MAX_GROUPS} groups.`);
        const spec = { title: "New group", fields: [{ key: "title", label: GROUP_TITLE, required: true, maxLength: MAX_GROUP_TITLE }] };
        await form(c, deps.who, `newGroup:${panel.id}`, spec, async (values) => {
            const title = parseName(values.title, "group title", MAX_GROUP_TITLE);
            await setGroups(c, [...panel.groups, { key: nextGroupKey(panel.groups), title, style: "classic" }]);
            c.state.page = pageCount(panel.groups.length + 1) - 1;
        });
    }

    async function renameGroup(c: Ctx): Promise<void> {
        const panel = currentPanel(c.state);
        const group = currentGroup(c.state);
        if (!panel || !group) return;
        const spec = {
            title: "Group",
            fields: [{ key: "title", label: GROUP_TITLE, value: group.title, required: true, maxLength: MAX_GROUP_TITLE }],
        };
        await form(c, deps.who, `group:${panel.id}:${group.key}`, spec, async (values) => {
            const title = parseName(values.title, "group title", MAX_GROUP_TITLE);
            await setGroups(
                c,
                panel.groups.map((g) => (g.key === group.key ? { ...g, title } : g)),
            );
        });
    }

    async function moveGroup(c: Ctx, step: -1 | 1): Promise<void> {
        const panel = currentPanel(c.state);
        const group = currentGroup(c.state);
        if (!panel || !group) return;
        const groups = [...panel.groups];
        const from = groups.indexOf(group);
        const to = from + step;
        if (to < 0 || to >= groups.length) return;
        [groups[from], groups[to]] = [groups[to] as PanelGroup, groups[from] as PanelGroup];
        await setGroups(c, groups);
    }

    async function removeGroup(c: Ctx): Promise<void> {
        const panel = currentPanel(c.state);
        const group = currentGroup(c.state);
        if (!panel || !group) return;
        for (const entry of c.state.entries.filter((e) => e.group_key === group.key)) {
            await store.updateEntry(panel.id, entry.type_id, { group_key: null });
        }
        await setGroups(
            c,
            panel.groups.filter((g) => g.key !== group.key),
        );
        go(c.state, "groups");
    }

    /** One step back, per screen. */
    const back = (s: ManagerState): void => {
        const target: Partial<Record<ManagerState["screen"], ManagerState["screen"]>> = {
            editor: "list",
            more: "editor",
            preview: "editor",
            entries: "editor",
            groups: "editor",
            entry: "entries",
            group: "groups",
            report: "list",
            channel: ({ onePerType: "list", move: "more", publish: "editor" } as const)[s.channelAction],
        };
        const next = target[s.screen];
        if (!next) return;
        if (s.screen === "entry") s.typeId = null;
        if (s.screen === "group") s.groupKey = null;
        if (next === "list") s.panelId = null;
        go(s, next);
    };

    return defineView<ManagerState, void, void>({
        name: "tickets.panels",
        initial: async () => {
            const s: ManagerState = {
                screen: "list",
                page: 0,
                panels: [],
                panelId: null,
                allEntries: [],
                entries: [],
                types: [],
                fit: { ok: true },
                gone: false,
                typeId: null,
                groupKey: null,
                channelAction: "publish",
                channelId: null,
                channelProblem: null,
                report: null,
                drafts: {},
            };
            await reload(s);
            return s;
        },
        render: renderManager,
        on: adminOnly<ManagerState, void>(deps.who, {
            ...paginationHandlers<ManagerState>({ pages: (s) => pageCount(listLength(s)) }),
            ...slotHandlers("open", async (s, i) => {
                const panel = s.panels[i];
                if (!panel) return;
                // Asked here: with nothing to update, no click would find out that someone deleted the message.
                const gone = panel.channel_id !== null && (await service.messageGone(panel.id));
                Object.assign(s, { panelId: panel.id, screen: "editor", page: 0, gone });
            }),
            ...slotHandlers("entry", (s, i) => {
                const entry = s.entries[i];
                if (entry) Object.assign(s, { typeId: entry.type_id, screen: "entry", page: 0 });
            }),
            ...slotHandlers("group", (s, i) => {
                const group = currentPanel(s)?.groups[i];
                if (group) Object.assign(s, { groupKey: group.key, screen: "group", page: 0 });
            }),

            exit: (c) => c.done(undefined),
            back: (c) => back(c.state),

            newPanel: (c) =>
                form(
                    c,
                    deps.who,
                    "newPanel",
                    { title: "New panel", fields: [{ key: "name", label: "Name", required: true, maxLength: 100 }] },
                    async (values) => {
                        const name = parseName(values.name, "name", 100);
                        const result = await service.createPanel(guildId, name);
                        if (!result.ok) throw new UserFacingError(refusalText(result));
                        Object.assign(c.state, { panelId: result.panel.id, screen: "editor", page: 0, gone: false });
                        await reload(c.state);
                    },
                ),
            onePerType: (c) => openChannel(c, "onePerType"),
            channel: async (c) => {
                const channelId = c.values[0] ?? null;
                await assertSees(deps.who, channelId);
                c.state.channelId = channelId;
                c.state.channelProblem = channelId && (await service.channelProblem(channelId));
            },
            confirmChannel: confirmChannel,

            content: editContent,
            images: editImages,
            color: editColor,
            layout: setLayout,
            dividers: async (c) => {
                const panel = currentPanel(c.state);
                if (panel) await patchPanel(c, { dividers: !panel.dividers });
            },
            entries: (c) => go(c.state, "entries"),
            groups: (c) => go(c.state, "groups"),
            preview: (c) => go(c.state, "preview"),
            more: (c) => go(c.state, "more"),

            publish: (c) => openChannel(c, "publish"),
            update: runUpdate,
            repost: repost,
            move: (c) => openChannel(c, "move"),
            duplicate: async (c) => {
                const panel = currentPanel(c.state);
                if (!panel) return;
                const result = await service.duplicatePanel(panel.id);
                if (!result.ok) return void (await c.notify(refusalText(result)));
                Object.assign(c.state, { panelId: result.panel.id, screen: "editor", page: 0, gone: false });
                await reload(c.state);
            },
            delete: deletePanel,

            addType: addTypes,
            entryEdit: editEntry,
            entryStyle: async (c) => {
                const panel = currentPanel(c.state);
                const entry = currentEntry(c.state);
                const style = c.values[0] as ButtonStyleName | undefined;
                if (!panel || !entry || !style || !BUTTON_STYLES.includes(style)) return;
                await store.updateEntry(panel.id, entry.type_id, { style });
                await reload(c.state);
            },
            entryGroup: async (c) => {
                const panel = currentPanel(c.state);
                const entry = currentEntry(c.state);
                const key = c.values[0];
                if (!panel || !entry || !key) return;
                if (key !== NO_GROUP && !panel.groups.some((g) => g.key === key)) return;
                await store.updateEntry(panel.id, entry.type_id, { group_key: key === NO_GROUP ? null : key });
                await reload(c.state);
            },
            entryUp: (c) => moveEntry(c, -1),
            entryDown: (c) => moveEntry(c, 1),
            entryRemove: async (c) => {
                const panel = currentPanel(c.state);
                const entry = currentEntry(c.state);
                if (!panel || !entry) return;
                await store.removeEntry(panel.id, entry.type_id);
                go(c.state, "entries");
                await reload(c.state);
            },

            groupAdd: addGroup,
            groupRename: renameGroup,
            groupStyle: async (c) => {
                const panel = currentPanel(c.state);
                const group = currentGroup(c.state);
                const style = c.values[0] as PanelGroup["style"] | undefined;
                if (!panel || !group || !style || !GROUP_STYLES.includes(style)) return;
                await setGroups(
                    c,
                    panel.groups.map((g) => (g.key === group.key ? { ...g, style } : g)),
                );
            },
            groupUp: (c) => moveGroup(c, -1),
            groupDown: (c) => moveGroup(c, 1),
            groupRemove: removeGroup,
        }),
    });
}
