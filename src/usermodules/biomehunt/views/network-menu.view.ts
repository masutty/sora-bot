import { ButtonStyle } from "discord.js";
import { confirm, defineView, type HandlerContext, paginationHandlers, UserFacingError, type ViewDefinition } from "@/define";
import { EmbedFormatter } from "@/utils/format";
import type { NetworkConfigPatch, NetworkExclusionRow } from "../repository/network.repository";
import { type EligibilityGap, getNetworkBiomes, type ServerCard } from "../services/network-eligibility.service";
import type { SubmitJoinResult } from "../services/network-membership.service";
import type { MadeItem, NetworkItem } from "../services/network-setup.service";
import { NetworkStatus } from "../types";
import { excludedPages, type NetworkScreen, pingPages, renderNetworkMenu } from "./network-menu.screens";

const RED = 0xda373c;
const EVERYONE = "That role is everyone. Pick another one.";
const INVITE_RE = /^https:\/\/(?:discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]+$/;
const USER_ID_RE = /^(?:<@!?)?(\d{17,20})>?$/;

export function isValidInvite(url: string): boolean {
    return INVITE_RE.test(url);
}

/** Everything the menu shows. Channels and roles deleted in Discord are already left out. */
export interface NetworkSnapshot {
    status: NetworkStatus;
    forced: boolean;
    /** A member whose biomes aren't published until the requirements are met again. */
    held: boolean;
    banned: boolean;
    /** What the bot lacks to post in the Network and alerts channels. */
    missing: { networkChannel: string[]; staffChannel: string[] };
    networkChannelId: string | null;
    staffChannelId: string | null;
    staffRoleId: string | null;
    announceRoleId: string | null;
    inviteUrl: string | null;
    /** Biome to role id. */
    pings: Record<string, string>;
    gaps: EligibilityGap[];
    card: ServerCard;
    exclusions: NetworkExclusionRow[];
}

export interface NetworkMenuState extends NetworkSnapshot {
    screen: NetworkScreen;
    /** Page of the open list: excluded members or pings. */
    page: number;
    /** What was typed in a refused form, given back the next time it opens. */
    inviteDraft: string | null;
    excludeDraft: string | null;
}

type Ctx = HandlerContext<NetworkMenuState, void>;

/** What the View needs that would otherwise be a DB/Discord call or another menu, injected so its tests never hit any of them. */
export interface NetworkMenuDeps {
    guildId: string;
    load(): Promise<NetworkSnapshot>;
    /** Why this person can't pick the role to be pinged, or the channel to be posted in; null when they can. Read now. */
    pingProblem(userId: string, roleId: string): Promise<string | null>;
    postProblem(userId: string, channelId: string): Promise<string | null>;
    /** Creates the server's Network row. Runs before every write to it. */
    ensureRow(): Promise<void>;
    updateConfig(patch: NetworkConfigPatch): Promise<void>;
    setPing(biome: string, roleId: string | null): Promise<void>;
    /** Every live and delayed forward channel: the Network channel must be none of them. */
    localForwardChannelIds(): Promise<Set<string>>;
    make(item: NetworkItem): Promise<MadeItem>;
    /** Lets the alerts role see an alerts channel the bot made. */
    letSeeAlerts(channelId: string, roleId: string): Promise<void>;
    /** Takes a bot-made alerts channel back from the role that was replaced. */
    dropAlertsRole(channelId: string, roleId: string): Promise<void>;
    submitJoin(): Promise<SubmitJoinResult>;
    /** False when the server was no longer `from`. */
    leave(from: NetworkStatus): Promise<boolean>;
    exclude(userId: string, adminId: string): Promise<void>;
    include(userId: string): Promise<void>;
    openForwarding(c: Ctx): Promise<void>;
}

/**
 * `/network`: where the server stands in the Network, what it still needs, and a screen per setting. Every change
 * saves at once.
 */
export function networkMenuView(deps: NetworkMenuDeps): ViewDefinition<NetworkMenuState, void, undefined> {
    const reload = async (c: Ctx) => {
        Object.assign(c.state, await deps.load());
    };

    /** Saves a change to the Network row. `problem` is about what they picked. */
    async function write(c: Ctx, change: () => Promise<unknown>, problem?: () => Promise<string | null>): Promise<boolean> {
        const refusal = await problem?.();
        if (refusal) {
            await c.notify(refusal);
            return false;
        }
        await deps.ensureRow();
        await change();
        await reload(c);
        return true;
    }

    async function showStaffChannel(c: Ctx): Promise<void> {
        const { staffChannelId, staffRoleId } = c.state;
        if (!staffChannelId || !staffRoleId) return;
        try {
            await deps.letSeeAlerts(staffChannelId, staffRoleId);
        } catch {
            await c.notify(`I couldn't let <@&${staffRoleId}> see <#${staffChannelId}>. Give it View Channel there.`);
        }
    }

    /** One press, one thing made, saved at once. Nothing is made when it was set in the meantime. True once saved. */
    async function create(
        c: Ctx,
        item: NetworkItem,
        isEmpty: (s: NetworkSnapshot) => boolean,
        save: (id: string) => Promise<unknown>,
    ): Promise<boolean> {
        await deps.ensureRow();
        await reload(c);
        if (!isEmpty(c.state)) return false;
        let made: MadeItem;
        try {
            made = await deps.make(item);
        } catch (err) {
            if (!(err instanceof UserFacingError)) throw err;
            await c.notify(err.message);
            return false;
        }
        try {
            await save(made.id);
        } catch (err) {
            await made.undo();
            throw err;
        }
        await reload(c);
        return true;
    }

    async function exclude(c: Ctx, userId: string): Promise<void> {
        await reload(c);
        if (c.state.exclusions.some((e) => e.discord_user_id === userId)) {
            await c.notify(`<@${userId}> is already excluded.`);
            return;
        }
        await deps.exclude(userId, c.user.id);
        await reload(c);
        c.state.page = 0;
    }

    /** Asks before leaving the Network or withdrawing the request. */
    async function leave(c: Ctx, from: NetworkStatus): Promise<void> {
        const pending = from === NetworkStatus.PENDING;
        let gone = true;
        const confirmed = await c.open(
            confirm({
                name: "biomehunt.network-leave",
                title: pending ? "Cancel the request?" : "Leave the Network?",
                body: pending
                    ? "The bot owner won't review it. To join, you have to ask again."
                    : "You stop getting biomes from other servers, and yours are no longer shared. To come back, you have to ask to join again.",
                color: RED,
                confirmLabel: pending ? "Cancel request" : "Leave",
                confirmStyle: ButtonStyle.Danger,
                cancelLabel: pending ? "Keep it" : "Cancel",
                cancelStyle: ButtonStyle.Secondary,
                onConfirm: async () => {
                    gone = await deps.leave(from);
                    return EmbedFormatter.success("Done.");
                },
            }),
            undefined,
        );
        if (confirmed === undefined) return;
        await reload(c);
        if (confirmed && !gone) {
            await c.notify(pending ? "This request was already decided." : "This server was already out of the Network.");
        }
    }

    const goTo = (screen: NetworkScreen) => (c: Ctx) => {
        Object.assign(c.state, { screen, page: 0 });
    };

    return defineView<NetworkMenuState, void, undefined>({
        name: "biomehunt.network",
        initial: async () => ({ ...(await deps.load()), screen: "home", page: 0, inviteDraft: null, excludeDraft: null }),
        render: renderNetworkMenu,
        on: {
            close: (c) => c.done(),
            back: goTo("home"),
            "edit:channel": goTo("channel"),
            "edit:staff": goTo("staff"),
            "edit:pings": goTo("pings"),
            "edit:announce": goTo("announce"),
            "edit:excluded": goTo("excluded"),

            forwarding: async (c) => {
                await deps.openForwarding(c);
                await reload(c);
            },

            channel: async (c) => {
                const id = c.values[0];
                if (!id) return;
                if ((await deps.localForwardChannelIds()).has(id)) {
                    await c.notify("That channel already gets your own forwards. Pick another one.");
                    return;
                }
                await write(
                    c,
                    () => deps.updateConfig({ networkChannelId: id }),
                    () => deps.postProblem(c.user.id, id),
                );
            },
            createChannel: async (c) => {
                await create(
                    c,
                    { kind: "networkChannel" },
                    (s) => !s.networkChannelId,
                    (id) => deps.updateConfig({ networkChannelId: id }),
                );
            },

            staffChannel: async (c) => {
                const id = c.values[0];
                if (!id) return;
                const saved = await write(
                    c,
                    () => deps.updateConfig({ staffChannelId: id }),
                    () => deps.postProblem(c.user.id, id),
                );
                if (saved) await showStaffChannel(c);
            },
            staffRole: async (c) => {
                const id = c.values[0];
                if (!id) return;
                if (id === deps.guildId) {
                    await c.notify(EVERYONE);
                    return;
                }
                await reload(c);
                const before = c.state.staffRoleId;
                const saved = await write(
                    c,
                    () => deps.updateConfig({ staffRoleId: id }),
                    () => deps.pingProblem(c.user.id, id),
                );
                if (!saved) return;
                const channelId = c.state.staffChannelId;
                if (channelId && before && before !== id) {
                    try {
                        await deps.dropAlertsRole(channelId, before);
                    } catch {
                        await c.notify(`I couldn't remove <@&${before}> from <#${channelId}>. Remove it there yourself.`);
                    }
                }
                await showStaffChannel(c);
            },
            createStaffChannel: async (c) => {
                const made = await create(
                    c,
                    { kind: "staffChannel", roleId: c.state.staffRoleId },
                    (s) => !s.staffChannelId,
                    (id) => deps.updateConfig({ staffChannelId: id }),
                );
                if (made) await showStaffChannel(c);
            },
            createStaffRole: async (c) => {
                const made = await create(
                    c,
                    { kind: "staffRole" },
                    (s) => !s.staffRoleId,
                    (id) => deps.updateConfig({ staffRoleId: id }),
                );
                if (made) await showStaffChannel(c);
            },

            // The biomes are read when the menu opens: the registry changes while the bot runs.
            ...Object.fromEntries(
                getNetworkBiomes().flatMap((biome) => [
                    [
                        `ping:${biome}`,
                        async (c: Ctx) => {
                            const roleId = c.values[0] ?? null;
                            if (roleId === deps.guildId) {
                                await c.notify(EVERYONE);
                                return;
                            }
                            await write(
                                c,
                                () => deps.setPing(biome, roleId),
                                async () => roleId && deps.pingProblem(c.user.id, roleId),
                            );
                        },
                    ],
                    [
                        `createPing:${biome}`,
                        async (c: Ctx) => {
                            await create(
                                c,
                                { kind: "pingRole", biome },
                                (s) => !s.pings[biome],
                                (id) => deps.setPing(biome, id),
                            );
                        },
                    ],
                ]),
            ),

            announceRole: async (c) => {
                const roleId = c.values[0] ?? null;
                if (roleId === deps.guildId) {
                    await c.notify(EVERYONE);
                    return;
                }
                await write(
                    c,
                    () => deps.updateConfig({ announceRoleId: roleId }),
                    async () => roleId && deps.pingProblem(c.user.id, roleId),
                );
            },
            createAnnounceRole: async (c) => {
                await create(
                    c,
                    { kind: "announceRole" },
                    (s) => !s.announceRoleId,
                    (id) => deps.updateConfig({ announceRoleId: id }),
                );
            },

            invite: async (c) => {
                const value = c.state.inviteDraft ?? c.state.inviteUrl;
                const values = await c.modal({
                    title: "Server invite",
                    text: "Shown on your server's Network posts, so people can join you. Leave it empty to remove it.",
                    fields: [
                        {
                            key: "url",
                            label: "Invite link",
                            required: false,
                            placeholder: "https://discord.gg/yourserver",
                            maxLength: 100,
                            ...(value ? { value } : {}),
                        },
                    ],
                });
                if (!values) return;
                const url = (values.url ?? "").trim();
                if (url && !isValidInvite(url)) {
                    c.state.inviteDraft = url;
                    await c.notify(
                        "That isn't a Discord invite link. Use `https://discord.gg/...`. Press Edit again, your text is still there.",
                    );
                    return;
                }
                if (await write(c, () => deps.updateConfig({ inviteUrl: url || null }))) c.state.inviteDraft = null;
            },

            exclude: async (c) => {
                const userId = c.values[0];
                if (userId) await exclude(c, userId);
            },
            excludeById: async (c) => {
                const values = await c.modal({
                    title: "Exclude by ID",
                    text: "For someone who already left the server.",
                    fields: [
                        {
                            key: "id",
                            label: "User ID",
                            required: true,
                            placeholder: "123456789012345678",
                            maxLength: 30,
                            ...(c.state.excludeDraft ? { value: c.state.excludeDraft } : {}),
                        },
                    ],
                });
                if (!values) return;
                const typed = (values.id ?? "").trim();
                const userId = USER_ID_RE.exec(typed)?.[1];
                if (!userId) {
                    c.state.excludeDraft = typed;
                    await c.notify("That isn't a user ID. Press Exclude by ID again, your text is still there.");
                    return;
                }
                c.state.excludeDraft = null;
                await exclude(c, userId);
            },
            ...Object.fromEntries(
                Array.from({ length: excludedPages.size }, (_, slot) => [
                    `include:${slot}`,
                    async (c: Ctx) => {
                        const row = c.state.exclusions[c.state.page * excludedPages.size + slot];
                        if (!row) return;
                        await deps.include(row.discord_user_id);
                        await reload(c);
                        c.state.page = Math.min(c.state.page, excludedPages.count(c.state) - 1);
                    },
                ]),
            ),
            ...paginationHandlers<NetworkMenuState>({ pages: (s) => (s.screen === "pings" ? pingPages() : excludedPages.count(s)) }),

            ask: async (c) => {
                await reload(c);
                if (c.state.status !== NetworkStatus.NONE || c.state.banned) return;
                if (c.state.gaps.length > 0) {
                    await c.notify("Something changed. Check what is missing.");
                    return;
                }
                let result: SubmitJoinResult;
                try {
                    result = await deps.submitJoin();
                } catch (err) {
                    if (!(err instanceof UserFacingError)) throw err;
                    await c.notify(err.message);
                    await reload(c);
                    return;
                }
                await reload(c);
                if (result.kind === "ineligible") await c.notify("Something changed. Check what is missing.");
                if (result.kind === "not_available") await c.notify("This server is already in the Network or waiting for approval.");
            },
            cancelRequest: (c) => leave(c, NetworkStatus.PENDING),
            leave: (c) => leave(c, NetworkStatus.MEMBER),
        },
    });
}
