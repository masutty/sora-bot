import { DiscordAPIError, RESTJSONErrorCodes } from "discord.js";
import { config } from "@/config";
import { defineView, type HandlerContext, type ViewDefinition } from "@/define";
import type { GuildPatch } from "../services/config.service";
import { liveGuild, livePanel, liveType } from "../services/live";
import type { PermProber } from "../services/predict";
import { defaultPanel, type FinishDeps, type PostedPanel, postDefaultPanel, setupWarnings } from "../services/setup.service";
import { type GuildRow, TicketsError } from "../types";
import { adminOnly, assertMayMention, assertSees, type Who } from "./guard";
import { renderSetup } from "./setup.screens";

export type SetupContext = HandlerContext<SetupState, void>;

/** Everything the setup needs from the outside, injected so tests never touch the database or Discord. */
export interface SetupDeps extends FinishDeps {
    guildId: string;
    who: Who;
    getGuild(guildId: string): Promise<GuildRow>;
    upsertGuild(guildId: string, patch: GuildPatch): Promise<GuildRow>;
    probe: PermProber;
    /** Puts the role overwrites of the open tickets back in line with the role lists; never throws. */
    resyncRoles(guildId: string): Promise<void>;
    /** Each one makes something new and throws, leaving nothing behind, when it can't. */
    createCategory(): Promise<string>;
    createPanelChannel(): Promise<string>;
    createStaffRole(): Promise<string>;
    createLogChannel(roleIds: readonly string[]): Promise<string>;
    openSettings(c: SetupContext): Promise<void>;
}

export interface SetupInput {
    /** Opened from settings: the last screen goes back to them. */
    fromSettings?: boolean;
}

export interface SetupState {
    screen: "place" | "staff" | "log" | "done" | "cancelled";
    fromSettings: boolean;
    /** What the selects show; saved on the step's Next. */
    categoryId: string | null;
    panelChannelId: string | null;
    staffRoleIds: string[];
    logChannelId: string | null;
    /** What Skip goes back to. The panel channel has no column, so it is only confirmed here until the end. */
    saved: { categoryId: string | null; panelChannelId: string | null; staffRoleIds: string[]; logChannelId: string | null };
    /** What "Create" made, so a second press reuses it. */
    created: { categoryId?: string; channelId?: string; roleId?: string; logId?: string };
    done: { guild: GuildRow; panel: PostedPanel; warnings: string[] } | null;
}

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

/** The service already refuses without the server permission; Discord can still refuse for another reason. */
function createFailure(err: unknown, what: "category" | "panelChannel" | "staff" | "log"): string {
    if (!(err instanceof DiscordAPIError) || err.code !== RESTJSONErrorCodes.MissingPermissions)
        return "I couldn't create it. Try again, or pick one yourself.";
    const permission = what === "staff" ? "Manage Roles" : "Manage Channels";
    return `I couldn't create it. Give me the **${permission}** permission, or pick one yourself.`;
}

/**
 * `/ticket setup`: where tickets go, who answers and the log channel, then the default panel is posted. A step saves
 * on its own Next; Skip and Back save nothing. One View, because the last screen has buttons too.
 */
export function setupView(deps: SetupDeps): ViewDefinition<SetupState, void, SetupInput> {
    const { guildId } = deps;

    /** Each button makes one thing, and only while it is empty. */
    async function create(s: SetupState, what: "category" | "panelChannel" | "staff" | "log"): Promise<void> {
        // Something made here and deleted since is made again.
        if (s.created.categoryId && !deps.exists.channel(s.created.categoryId)) delete s.created.categoryId;
        if (s.created.channelId && !deps.exists.channel(s.created.channelId)) delete s.created.channelId;
        if (s.created.roleId && !deps.exists.role(s.created.roleId)) delete s.created.roleId;
        if (s.created.logId && !deps.exists.channel(s.created.logId)) delete s.created.logId;
        if (what === "category") {
            if (s.categoryId) return;
            s.created.categoryId ??= await deps.createCategory();
            s.categoryId = s.created.categoryId;
        } else if (what === "panelChannel") {
            if (s.panelChannelId) return;
            s.created.channelId ??= await deps.createPanelChannel();
            s.panelChannelId = s.created.channelId;
        } else if (what === "staff") {
            if (s.staffRoleIds.length > 0) return;
            s.created.roleId ??= await deps.createStaffRole();
            s.staffRoleIds = [s.created.roleId];
        } else {
            if (s.logChannelId) return;
            const { staff_role_ids, admin_role_ids } = await deps.getGuild(guildId);
            s.created.logId ??= await deps.createLogChannel([...staff_role_ids, ...admin_role_ids]);
            s.logChannelId = s.created.logId;
        }
    }

    async function finish(s: SetupState): Promise<void> {
        const panel = await postDefaultPanel(deps, guildId, s.saved.panelChannelId);
        const [row, typeRows] = await Promise.all([deps.getGuild(guildId), deps.listTypes(guildId)]);
        const guild = liveGuild(row, deps.exists);
        const types = typeRows.map((t) => liveType(t, deps.exists));
        const panelChannelId = panel.ok ? panel.channelId : s.saved.panelChannelId;
        const found = await setupWarnings(deps.probe, { guild, types, panelChannelId }).catch(() => []);
        // A refused post usually says the same as one of the warnings.
        s.done = { guild, panel, warnings: found.filter((w) => panel.ok || w !== panel.reason) };
        s.screen = "done";
    }

    async function next(s: SetupState): Promise<void> {
        if (s.screen === "place") {
            if (s.categoryId !== s.saved.categoryId) await deps.upsertGuild(guildId, { default_category_id: s.categoryId });
            s.saved.categoryId = s.categoryId;
            s.saved.panelChannelId = s.panelChannelId;
            s.screen = "staff";
        } else if (s.screen === "staff") {
            // Unchanged, it would only undo what someone else saved meanwhile.
            if (!sameIds(s.staffRoleIds, s.saved.staffRoleIds)) {
                await deps.upsertGuild(guildId, { staff_role_ids: s.staffRoleIds });
                await deps.resyncRoles(guildId);
            }
            s.saved.staffRoleIds = s.staffRoleIds;
            s.screen = "log";
        } else if (s.screen === "log" && s.logChannelId) {
            if (s.logChannelId !== s.saved.logChannelId) await deps.upsertGuild(guildId, { log_channel_id: s.logChannelId });
            s.saved.logChannelId = s.logChannelId;
            await finish(s);
        }
    }

    async function skip(s: SetupState): Promise<void> {
        if (s.screen === "place") {
            s.categoryId = s.saved.categoryId;
            s.panelChannelId = s.saved.panelChannelId;
            s.screen = "staff";
        } else if (s.screen === "staff") {
            s.staffRoleIds = s.saved.staffRoleIds;
            s.screen = "log";
        } else if (s.screen === "log") {
            s.logChannelId = s.saved.logChannelId;
            await finish(s);
        }
    }

    return defineView<SetupState, void, SetupInput>({
        name: "tickets.setup",
        access: "invoker",
        timeoutMs: config.ui.flowStepTimeoutMs,
        initial: async (input) => {
            const [row, panels] = await Promise.all([deps.getGuild(guildId), deps.listPanels(guildId)]);
            const guild = liveGuild(row, deps.exists);
            const own = defaultPanel(panels, deps.exists);
            const saved = {
                categoryId: guild.default_category_id,
                panelChannelId: own ? livePanel(own, deps.exists).channel_id : null,
                staffRoleIds: guild.staff_role_ids,
                logChannelId: guild.log_channel_id,
            };
            return { screen: "place", fromSettings: input?.fromSettings ?? false, ...saved, saved, created: {}, done: null };
        },
        render: renderSetup,
        on: adminOnly<SetupState, void>(deps.who, {
            next: (c) => next(c.state),
            skip: (c) => skip(c.state),
            back: (c) => {
                c.state.screen = c.state.screen === "log" ? "staff" : "place";
            },
            cancel: (c) => {
                c.state.screen = "cancelled";
                c.done();
            },
            ...Object.fromEntries(
                (["category", "panelChannel", "staff", "log"] as const).map((what) => [
                    `create-${what}`,
                    async (c: SetupContext) => {
                        try {
                            await create(c.state, what);
                        } catch (err) {
                            if (err instanceof TicketsError) throw err;
                            await c.notify(createFailure(err, what));
                        }
                    },
                ]),
            ),
            category: async (c) => {
                await assertSees(deps.who, c.values[0]);
                c.state.categoryId = c.values[0] ?? null;
            },
            panelChannel: async (c) => {
                await assertSees(deps.who, c.values[0]);
                c.state.panelChannelId = c.values[0] ?? null;
            },
            staff: async (c) => {
                if (c.values.includes(guildId)) throw new TicketsError("The everyone role can't be a staff role.");
                const added = c.values.filter((id) => !c.state.staffRoleIds.includes(id));
                await assertMayMention(deps.who, deps.probe.roles(added));
                c.state.staffRoleIds = [...c.values];
            },
            log: async (c) => {
                await assertSees(deps.who, c.values[0]);
                c.state.logChannelId = c.values[0] ?? null;
            },
            settings: async (c) => {
                if (!c.state.fromSettings) await deps.openSettings(c);
                c.done();
            },
            close: (c) => c.done(),
        }),
    });
}
