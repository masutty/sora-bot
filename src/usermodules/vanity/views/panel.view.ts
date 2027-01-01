import {
    ButtonStyle,
    ChannelType,
    ContainerBuilder,
    type MessageComponentInteraction,
    MessageFlags,
    SeparatorSpacingSize,
} from "discord.js";
import { batchEta, defineView, paginationRow, type RenderKit, type ViewRender } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { Logger } from "@/utils/logging";
import type { VanityService } from "../services/vanity.service";

const logger = new Logger("vanity.panel");
const ACCENT = 0x5865f2;
const DANGER = 0xda373c;
/** Each role row is a separator, a section, its text and its button: 6 rows stay under Discord's 40 components. */
export const ROLES_PER_PAGE = 6;
const MEMBERS_PER_PAGE = 20;

export interface PanelDeps {
    service: Pick<
        VanityService,
        "roles" | "members" | "holders" | "granted" | "makeVanity" | "unmakeVanity" | "mustManage" | "grant" | "revoke" | "takeOff"
    >;
    roleName(roleId: string): string;
    /** The member's display name, for the Revoke select's labels. */
    memberName(userId: string): string;
    /** Where the members' post is now, or null when there's none (or it was deleted by hand). */
    post(): Promise<{ channelId: string } | null>;
    /** Role changes already queued in the server, which a new removal waits behind. */
    backlog(): number;
    /** Posts in the channel if this member could too, and deletes the old post; resolves with a refusal or null. */
    postIn(channelId: string, userId: string): Promise<string | null>;
    /** Takes the role off these members through the role batch. */
    takeOffMany(
        roleId: string,
        userIds: string[],
        onProgress: (finished: number, total: number) => Promise<void>,
    ): Promise<{ failed: number }>;
}

type Screen = "home" | "addRole" | "postIn" | "role" | "member" | "removeAsk" | "removing" | "makeAsk" | "revokeAsk" | "done";

export type PanelStart =
    | { screen: "home" }
    | { screen: "member"; userId: string }
    | { screen: "makeAsk"; roleId: string; userIds: string[] }
    | { screen: "revokeAsk"; roleId: string; userIds: string[]; text: string };

export interface PanelInput {
    guildId: string;
    by: string;
    start: PanelStart;
}

export interface PanelState {
    guildId: string;
    by: string;
    screen: Screen;
    /** The screen a prompt goes back to. */
    back: Screen | null;
    roles: { roleId: string; members: number }[];
    post: { channelId: string } | null;
    page: number;
    search: string;
    roleId: string | null;
    members: string[];
    memberPage: number;
    userId: string | null;
    granted: string[];
    /** Members a pending prompt is about. */
    pending: string[];
    notice: string | null;
    progress: { finished: number; total: number } | null;
}

const count = (n: number) => (n === 1 ? "1 member" : `${n} members`);
const users = (ids: string[]) => ids.map((id) => `<@${id}>`).join(", ");
const divider = (c: ContainerBuilder) => c.addSeparatorComponents((s) => s.setDivider(true).setSpacing(SeparatorSpacingSize.Small));
const text = (c: ContainerBuilder, content: string) => c.addTextDisplayComponents((td) => td.setContent(content));

function filtered(s: PanelState, deps: PanelDeps) {
    const q = s.search.toLowerCase();
    return q ? s.roles.filter((r) => deps.roleName(r.roleId).toLowerCase().includes(q)) : s.roles;
}
const pagesOf = (n: number, per: number) => Math.max(1, Math.ceil(n / per));
const pageSlice = <T>(list: T[], page: number, per: number) => list.slice(page * per, (page + 1) * per);

function payload(containers: ContainerBuilder[], rows: ViewRender["components"] = []): ViewRender {
    return { flags: MessageFlags.IsComponentsV2, components: [...containers, ...(rows ?? [])], allowedMentions: NO_PINGS };
}

function notice(c: ContainerBuilder, s: PanelState) {
    if (!s.notice) return;
    divider(c);
    text(c, s.notice);
}

function homeScreen(s: PanelState, deps: PanelDeps, kit: RenderKit): ViewRender {
    const list = filtered(s, deps);
    const pages = pagesOf(list.length, ROLES_PER_PAGE);
    const c = new ContainerBuilder().setAccentColor(ACCENT);
    const where = s.post ? `Posted in <#${s.post.channelId}>.` : "Not posted.";
    text(c, `## Vanity roles\n${where}${s.search ? `\nMatching "${s.search}".` : ""}`);
    if (list.length === 0) {
        divider(c);
        text(c, s.search ? "No vanity role matches that." : "No vanity roles yet.");
    }
    pageSlice(list, s.page, ROLES_PER_PAGE).forEach((role, i) => {
        divider(c);
        c.addSectionComponents((sec) =>
            sec
                .addTextDisplayComponents((td) => td.setContent(`<@&${role.roleId}>\n${count(role.members)}`))
                .setButtonAccessory(kit.button(`open:${i}`, (b) => b.setLabel("Open"))),
        );
    });
    notice(c, s);
    const rows = [
        kit.row(
            kit.button("addRole", (b) => b.setLabel("Add role").setStyle(ButtonStyle.Primary)),
            kit.button("postIn", (b) => b.setLabel("Post in...")),
            kit.button("search", (b) => b.setLabel(s.search ? "Clear search" : "Search")),
            kit.button("close", (b) => b.setLabel("Close")),
        ),
    ];
    return payload([c], pages > 1 ? [paginationRow(kit, s.page, pages), ...rows] : rows);
}

function pickScreen(s: PanelState, kit: RenderKit): ViewRender {
    const c = new ContainerBuilder().setAccentColor(ACCENT);
    text(c, s.screen === "addRole" ? "## Add a vanity role" : "## Post the Choose roles button");
    notice(c, s);
    const select =
        s.screen === "addRole"
            ? kit.roleSelect("pickRole", (r) => r.setPlaceholder("Pick a role"))
            : kit.channelSelect("pickChannel", (r) => r.setPlaceholder("Pick a channel").setChannelTypes(ChannelType.GuildText));
    return payload([c], [kit.row(select), kit.row(kit.button("back", (b) => b.setLabel("Back")))]);
}

function roleScreen(s: PanelState, deps: PanelDeps, kit: RenderKit): ViewRender {
    const pages = pagesOf(s.members.length, MEMBERS_PER_PAGE);
    const slice = pageSlice(s.members, s.memberPage, MEMBERS_PER_PAGE);
    const c = new ContainerBuilder().setAccentColor(ACCENT);
    text(c, `## <@&${s.roleId}>`);
    divider(c);
    text(c, slice.length ? users(slice) : "Nobody has it yet.");
    notice(c, s);
    const rows: Array<NonNullable<ViewRender["components"]>[number]> = [
        kit.row(kit.userSelect("grant", (u) => u.setPlaceholder("Grant to members").setMinValues(1).setMaxValues(25))),
    ];
    if (slice.length) {
        rows.push(
            kit.row(
                kit.stringSelect("revoke", (sel) =>
                    sel
                        .setPlaceholder("Revoke from members")
                        .setMinValues(1)
                        .setMaxValues(slice.length)
                        .addOptions(slice.map((id) => ({ label: deps.memberName(id).slice(0, 100), value: id }))),
                ),
            ),
        );
    }
    if (pages > 1) rows.push(paginationRow(kit, s.memberPage, pages));
    rows.push(
        kit.row(
            kit.button("back", (b) => b.setLabel("Back")),
            kit.button("remove", (b) => b.setLabel("Remove role").setStyle(ButtonStyle.Danger)),
        ),
    );
    return payload([c], rows);
}

function memberScreen(s: PanelState, deps: PanelDeps, kit: RenderKit): ViewRender {
    const list = filtered(s, deps);
    const pages = pagesOf(list.length, ROLES_PER_PAGE);
    const c = new ContainerBuilder().setAccentColor(ACCENT);
    text(c, `## Vanity roles of <@${s.userId}>${s.search ? `\nMatching "${s.search}".` : ""}`);
    if (list.length === 0) {
        divider(c);
        text(c, s.search ? "No vanity role matches that." : "No vanity roles yet.");
    }
    pageSlice(list, s.page, ROLES_PER_PAGE).forEach((role, i) => {
        const has = s.granted.includes(role.roleId);
        divider(c);
        c.addSectionComponents((sec) =>
            sec
                .addTextDisplayComponents((td) => td.setContent(`<@&${role.roleId}>`))
                .setButtonAccessory(
                    kit.button(`toggle:${i}`, (b) =>
                        b.setLabel(has ? "Revoke" : "Grant").setStyle(has ? ButtonStyle.Danger : ButtonStyle.Success),
                    ),
                ),
        );
    });
    notice(c, s);
    const rows = [
        kit.row(
            kit.button("search", (b) => b.setLabel(s.search ? "Clear search" : "Search")),
            kit.button("close", (b) => b.setLabel("Close")),
        ),
    ];
    return payload([c], pages > 1 ? [paginationRow(kit, s.page, pages), ...rows] : rows);
}

function promptScreen(s: PanelState, deps: PanelDeps, kit: RenderKit): ViewRender {
    const c = new ContainerBuilder().setAccentColor(s.screen === "removeAsk" ? DANGER : ACCENT);
    if (s.screen === "makeAsk") {
        text(c, `<@&${s.roleId}> isn't a vanity role. Do you want to make it a vanity role?`);
        return payload(
            [c],
            [
                kit.row(
                    kit.button("makeYes", (b) => b.setLabel("Yes").setStyle(ButtonStyle.Success)),
                    kit.button("cancel", (b) => b.setLabel("Cancel")),
                ),
            ],
        );
    }
    if (s.screen === "revokeAsk") {
        text(c, `${s.notice ?? ""} Do you want to take the role off them too?`);
        return payload(
            [c],
            [
                kit.row(
                    kit.button("takeOff", (b) => b.setLabel("Take it off").setStyle(ButtonStyle.Danger)),
                    kit.button("keep", (b) => b.setLabel("Keep it")),
                ),
            ],
        );
    }
    // removeAsk
    const lead = `**Remove <@&${s.roleId}> from vanity roles?**`;
    if (s.pending.length === 0) {
        text(c, lead);
        return payload(
            [c],
            [
                kit.row(
                    kit.button("removeOnly", (b) => b.setLabel("Remove").setStyle(ButtonStyle.Danger)),
                    kit.button("cancel", (b) => b.setLabel("Cancel")),
                ),
            ],
        );
    }
    text(
        c,
        `${lead}\n${count(s.pending.length)} ${s.pending.length === 1 ? "has" : "have"} it on. Do you want to take it off them too? That takes ${batchEta(s.pending.length + deps.backlog())}.`,
    );
    return payload(
        [c],
        [
            kit.row(
                kit.button("removeTake", (b) => b.setLabel("Remove and take it off").setStyle(ButtonStyle.Danger)),
                kit.button("removeOnly", (b) => b.setLabel("Remove only")),
                kit.button("cancel", (b) => b.setLabel("Cancel")),
            ),
        ],
    );
}

/** The progress line of a running removal. */
export function progressText(roleId: string, finished: number, total: number): string {
    return `**Taking <@&${roleId}> off**\n${finished} / ${total} members, ${batchEta(total - finished)} left.`;
}

function plainScreen(content: string, accent = ACCENT): ViewRender {
    const c = new ContainerBuilder().setAccentColor(accent);
    text(c, content);
    return payload([c]);
}

async function reload(s: PanelState, deps: PanelDeps): Promise<void> {
    s.roles = await deps.service.roles(s.guildId);
    if (s.screen === "home") s.post = await deps.post();
    if (s.roleId && s.screen === "role") s.members = await deps.service.members(s.guildId, s.roleId);
    if (s.userId && s.screen === "member") s.granted = await deps.service.granted(s.guildId, s.userId);
}

async function goTo(s: PanelState, deps: PanelDeps, screen: Screen): Promise<void> {
    s.screen = screen;
    s.notice = null;
    await reload(s, deps);
}

/**
 * Edits the panel's message from outside the engine (a running removal). The interaction token
 * dies after 15 minutes and may not be answered yet on the first edit, so the message itself is
 * edited when the interaction can't be.
 */
export function editFrom(raw: unknown) {
    return async (view: ViewRender) => {
        const interaction = raw as Partial<MessageComponentInteraction> | undefined;
        try {
            if (!interaction?.editReply) throw new Error("No interaction to edit");
            await interaction.editReply(view as never);
        } catch {
            await interaction?.message?.edit(view as never).catch((err) => logger.warn(`Vanity progress edit failed: ${err}`));
        }
    };
}

/** `s!vanity` - the staff panel: vanity roles, their members, one member's roles, and the members' post. */
export function panelView(deps: PanelDeps) {
    const toggleHandlers = Object.fromEntries(
        Array.from({ length: ROLES_PER_PAGE }, (_, i) => [
            `toggle:${i}`,
            async (c: { state: PanelState }) => {
                const s = c.state;
                const role = pageSlice(filtered(s, deps), s.page, ROLES_PER_PAGE)[i];
                if (!role || !s.userId) return;
                if (s.granted.includes(role.roleId)) {
                    const result = await deps.service.revoke({ guildId: s.guildId, by: s.by, userIds: [s.userId], roleId: role.roleId });
                    await reload(s, deps);
                    s.notice = result.text;
                    if (result.holding.length)
                        Object.assign(s, { screen: "revokeAsk", back: "member", roleId: role.roleId, pending: result.holding });
                    return;
                }
                const result = await deps.service.grant({ guildId: s.guildId, by: s.by, userIds: [s.userId], roleId: role.roleId });
                await reload(s, deps);
                s.notice = result.kind === "done" ? result.text : null;
            },
        ]),
    );
    const openHandlers = Object.fromEntries(
        Array.from({ length: ROLES_PER_PAGE }, (_, i) => [
            `open:${i}`,
            async (c: { state: PanelState }) => {
                const role = pageSlice(filtered(c.state, deps), c.state.page, ROLES_PER_PAGE)[i];
                if (!role) return;
                c.state.roleId = role.roleId;
                c.state.memberPage = 0;
                await goTo(c.state, deps, "role");
            },
        ]),
    );
    const listPages = (s: PanelState) =>
        s.screen === "role" ? pagesOf(s.members.length, MEMBERS_PER_PAGE) : pagesOf(filtered(s, deps).length, ROLES_PER_PAGE);
    const turn = (s: PanelState, to: (page: number, pages: number) => number) => {
        const pages = listPages(s);
        if (s.screen === "role") s.memberPage = to(s.memberPage, pages);
        else s.page = to(s.page, pages);
    };

    return defineView<PanelState, void, PanelInput>({
        name: "vanity.panel",
        initial: ({ guildId, by, start }) => ({
            guildId,
            by,
            screen: start.screen,
            back: null,
            roles: [],
            post: null,
            page: 0,
            search: "",
            roleId: "roleId" in start ? start.roleId : null,
            members: [],
            memberPage: 0,
            userId: "userId" in start ? start.userId : null,
            granted: [],
            pending: "userIds" in start ? start.userIds : [],
            notice: start.screen === "revokeAsk" ? start.text : null,
            progress: null,
        }),
        start: async (c) => {
            await reload(c.state, deps);
        },
        render: (s, kit) => {
            switch (s.screen) {
                case "home":
                    return homeScreen(s, deps, kit);
                case "addRole":
                case "postIn":
                    return pickScreen(s, kit);
                case "role":
                    return roleScreen(s, deps, kit);
                case "member":
                    return memberScreen(s, deps, kit);
                case "removing":
                    return plainScreen(progressText(s.roleId ?? "", s.progress?.finished ?? 0, s.progress?.total ?? 0), 0xf0b232);
                case "done":
                    return plainScreen(s.notice ?? "");
                default:
                    return promptScreen(s, deps, kit);
            }
        },
        on: {
            ...openHandlers,
            ...toggleHandlers,
            first: (c) => turn(c.state, () => 0),
            prev: (c) => turn(c.state, (p, n) => (p > 0 ? p - 1 : n - 1)),
            next: (c) => turn(c.state, (p, n) => (p < n - 1 ? p + 1 : 0)),
            last: (c) => turn(c.state, (_p, n) => n - 1),
            jump: () => {},
            close: (c) => c.done(),
            addRole: async (c) => goTo(c.state, deps, "addRole"),
            postIn: async (c) => goTo(c.state, deps, "postIn"),
            back: async (c) => {
                c.state.roleId = null;
                await goTo(c.state, deps, "home");
            },
            search: async (c) => {
                if (c.state.search) {
                    c.state.search = "";
                    c.state.page = 0;
                    return;
                }
                const answer = await c.modal({
                    title: "Search vanity roles",
                    fields: [{ key: "q", label: "Part of the role's name", maxLength: 100 }],
                });
                if (!answer) return;
                c.state.search = (answer.q ?? "").trim();
                c.state.page = 0;
            },
            pickRole: async (c) => {
                const roleId = c.values[0];
                if (!roleId) return;
                const result = await deps.service.makeVanity(c.state.guildId, c.state.by, roleId);
                await goTo(c.state, deps, "home");
                c.state.notice = result;
            },
            pickChannel: async (c) => {
                const channelId = c.values[0];
                if (!channelId) return;
                const refusal = await deps.postIn(channelId, c.user.id);
                await goTo(c.state, deps, "home");
                c.state.notice = refusal ?? `Posted in <#${channelId}>.`;
            },
            grant: async (c) => {
                const s = c.state;
                if (!s.roleId) return;
                const result = await deps.service.grant({ guildId: s.guildId, by: s.by, userIds: c.values, roleId: s.roleId });
                await reload(s, deps);
                s.notice = result.kind === "done" ? result.text : null;
            },
            revoke: async (c) => {
                const s = c.state;
                if (!s.roleId) return;
                const result = await deps.service.revoke({ guildId: s.guildId, by: s.by, userIds: c.values, roleId: s.roleId });
                await reload(s, deps);
                s.notice = result.text;
                if (result.holding.length) Object.assign(s, { screen: "revokeAsk", back: "role", pending: result.holding });
            },
            takeOff: async (c) => {
                const s = c.state;
                const done = await deps.service.takeOff(s.guildId, s.pending, s.roleId ?? "");
                await finishPrompt(c, s, done);
            },
            keep: async (c) => finishPrompt(c, c.state, `${c.state.notice ?? ""} The role stays on.`.trim()),
            remove: async (c) => {
                const s = c.state;
                if (!s.roleId) return;
                await deps.service.mustManage(s.guildId, s.by, s.roleId);
                s.pending = await deps.service.holders(s.guildId, s.roleId);
                s.screen = "removeAsk";
                s.notice = null;
            },
            removeOnly: async (c) => {
                const s = c.state;
                if (!s.roleId) return;
                await deps.service.unmakeVanity(s.guildId, s.by, s.roleId);
                const roleId = s.roleId;
                s.roleId = null;
                await goTo(s, deps, "home");
                s.notice = `<@&${roleId}> is no longer a vanity role.`;
            },
            removeTake: async (c) => {
                const s = c.state;
                const roleId = s.roleId;
                if (!roleId) return;
                const holders = s.pending;
                await deps.service.unmakeVanity(s.guildId, s.by, roleId);
                s.screen = "removing";
                s.progress = { finished: 0, total: holders.length };
                const edit = editFrom(c.raw);
                // Runs after this click is answered: the engine shows 0 / N, the batch edits the message as it goes.
                void deps
                    .takeOffMany(roleId, holders, async (finished, total) => {
                        s.progress = { finished, total };
                        if (finished < total) await edit(plainScreen(progressText(roleId, finished, total), 0xf0b232));
                    })
                    .then(async ({ failed }) => {
                        const took = holders.length - failed;
                        s.screen = "done";
                        s.notice = `<@&${roleId}> is no longer a vanity role, and ${count(took)} ${took === 1 ? "doesn't" : "don't"} have it anymore.${failed ? ` I couldn't take it off ${count(failed)}.` : ""}`;
                        await edit(plainScreen(s.notice));
                    });
            },
            makeYes: async (c) => {
                const s = c.state;
                if (!s.roleId) return;
                const made = await deps.service.makeVanity(s.guildId, s.by, s.roleId, { orExisting: true });
                const granted = await deps.service.grant({ guildId: s.guildId, by: s.by, userIds: s.pending, roleId: s.roleId });
                s.screen = "done";
                s.notice = `${made}\n${granted.kind === "done" ? granted.text : ""}`.trim();
                c.done();
            },
            cancel: async (c) => {
                const s = c.state;
                if (s.screen === "makeAsk") {
                    s.screen = "done";
                    s.notice = "Cancelled.";
                    c.done();
                    return;
                }
                await goTo(s, deps, "role");
            },
        },
    });

    async function finishPrompt(c: { done: () => void }, s: PanelState, line: string) {
        if (!s.back) {
            s.screen = "done";
            s.notice = line;
            c.done();
            return;
        }
        const back = s.back;
        s.back = null;
        await goTo(s, deps, back);
        s.notice = line;
    }
}
