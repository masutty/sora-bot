import { ButtonStyle, ChannelType, ContainerBuilder, type Guild, MessageFlags } from "discord.js";
import type { BotClient } from "@/core/bot-client";
import {
    addDivider,
    defineView,
    type HandlerContext,
    paginationHandlers,
    paginationRow,
    type RenderKit,
    type ViewDefinition,
} from "@/define";
import { NO_PINGS } from "@/utils/format";
import {
    type CurrentWebhook,
    currentWebhook,
    defaultLinkDeps,
    type LinkRequest,
    type LinkResult,
    type LinkWebhook,
    linkChannel,
    replaceWebhook,
} from "../services/channel-link.service";
import { macroChannelsByMember, type ScannedChannel, scanCategory } from "../services/channel-scan.service";
import {
    accessWarning,
    BLURPLE,
    failureText,
    GREEN,
    KEEP_OTHER_BOT,
    type MoveChoice,
    moveButtonStyle,
    moveHandlers,
    moveScreen,
    moveWebhook,
    newMove,
    oldChannelWarning,
    RED,
    showWebhooks,
    webhookSelect,
    YELLOW,
} from "./channel-link.screens";
import { plural } from "./member-admin.screens";

const PER_PAGE = 5;
/** Channels with a reason of their own on the last screen. The rest are counted, to fit one message. */
const MAX_REASONS = 15;
/** From here on the admin is told that it takes a while. */
const SLOW_FROM = 10;

export interface LinkCategoryDeps {
    botName: string;
    scan(categoryId: string): Promise<ScannedChannel[]>;
    /** Member -> their macro channel now. */
    currentChannels(): Promise<Map<string, string>>;
    /** Why this person can't own a macro channel, or null. */
    memberProblem(memberId: string): Promise<string | null>;
    currentWebhook(memberId: string): Promise<CurrentWebhook>;
    link(request: LinkRequest): Promise<LinkResult>;
    /** Gives a member linked with another bot's webhook one of ours. */
    replace(memberId: string, channelId: string): Promise<LinkResult>;
    /** Waits between members: Discord blocks a bot that opens many DMs at once. */
    pause(): Promise<void>;
}

export interface LinkCategoryInput {
    /** The button back to the menu that opened this. */
    back?: string;
}

interface LinkRow extends ScannedChannel {
    /** Its place among the category's channels in Discord. */
    order: number;
    memberId: string | null;
    /** "Don't link this channel". */
    skipped: boolean;
    /** Make a webhook here although the current ones are kept, because there is none. */
    create: boolean;
    /** Send them the new webhook by DM. */
    dm: boolean;
    /** The options for moving the member here, and whether the admin confirmed it. */
    move: MoveChoice | null;
    moving: boolean;
    /** Why linking it failed. */
    error: string | null;
}

export interface LinkCategoryState extends LinkCategoryInput {
    screen: "category" | "list" | "edit" | "move" | "done" | "replace" | "replaced";
    categoryId: string | null;
    /** Link with the webhooks the channels already have, instead of making new ones. */
    keep: boolean;
    rows: LinkRow[];
    /** Member -> the macro channel they had when the list was opened. */
    current: Map<string, string>;
    page: number;
    /** The channel being changed. */
    editing: string | null;
    results: LinkResult[];
}

type Ctx = HandlerContext<LinkCategoryState, void>;

export function defaultLinkCategoryDeps(client: BotClient, guild: Guild, adminId: string): LinkCategoryDeps {
    const deps = defaultLinkDeps(client, guild, adminId);
    return {
        botName: guild.members.me?.displayName ?? client.user?.username ?? "the bot",
        scan: (categoryId) => scanCategory(guild, categoryId),
        currentChannels: () => macroChannelsByMember(guild),
        memberProblem: async (memberId) => {
            const member = await guild.members.fetch(memberId).catch(() => null);
            if (!member) return "That user isn't in this server.";
            return member.user.bot ? "A bot can't have a macro channel." : null;
        },
        currentWebhook: (memberId) => currentWebhook(guild, memberId),
        link: (request) => linkChannel(request, deps),
        replace: (memberId, channelId) => replaceWebhook(memberId, channelId, deps),
        pause: () => new Promise((resolve) => setTimeout(resolve, 1000)),
    };
}

// --- What each channel still needs ---

type Status =
    | { kind: "linked" | "skipped" | "noAccess" | "noMember" | "noWebhook" | "pickWebhook" | "ready" }
    /** The member is on another channel of the list too. Neither is ready: the admin says which one is theirs. */
    | { kind: "twice"; channelId: string }
    | { kind: "hasChannel"; channelId: string };

/** Whether linking this channel makes a webhook. A member who is moved has options of their own for that. */
const makesWebhook = (s: LinkCategoryState, row: LinkRow) => (!s.keep || row.create) && !(row.memberId && s.current.has(row.memberId));
const foreignRows = (s: LinkCategoryState) => s.rows.filter((row) => row.linkedTo && row.linkedForeign);

function statusOf(s: LinkCategoryState, row: LinkRow): Status {
    if (row.linkedTo) return { kind: "linked" };
    if (row.skipped) return { kind: "skipped" };
    if (row.missing.length > 0) return { kind: "noAccess" };
    if (!row.memberId) return { kind: "noMember" };
    const other = s.rows.find((r) => r !== row && r.memberId === row.memberId && !r.linkedTo && !r.skipped && r.missing.length === 0);
    if (other) return { kind: "twice", channelId: other.channelId };
    const old = s.current.get(row.memberId);
    if (old) return row.moving ? { kind: "ready" } : { kind: "hasChannel", channelId: old };
    if (makesWebhook(s, row)) return { kind: "ready" };
    if (row.webhooks.length === 0) return { kind: "noWebhook" };
    return { kind: row.webhookId ? "ready" : "pickWebhook" };
}

const isReady = (s: LinkCategoryState, row: LinkRow) => statusOf(s, row).kind === "ready";
const readyRows = (s: LinkCategoryState) => s.rows.filter((row) => isReady(s, row));

function readyText(s: LinkCategoryState, row: LinkRow): string {
    const old = row.memberId ? s.current.get(row.memberId) : undefined;
    if (old) return `✅ Ready, moves from <#${old}>`;
    if (!makesWebhook(s, row)) return "✅ Ready";
    return row.dm ? "✅ Ready, I'll DM them the new webhook" : "✅ Ready, I won't DM them the new webhook";
}

/** A channel's status line and the button that fixes it. `primary`: it is needed to link the channel. */
function describeRow(s: LinkCategoryState, row: LinkRow): { text: string; button?: string; primary?: boolean } {
    const status = statusOf(s, row);
    switch (status.kind) {
        case "linked":
            return {
                text: row.linkedForeign
                    ? `🔗 Linked to <@${row.linkedTo}>, still on the other bot's webhook`
                    : `🔗 Already linked to <@${row.linkedTo}>`,
            };
        case "skipped":
            return { text: "➖ Won't be linked", button: "Change" };
        case "noAccess":
            return { text: `❌ I need ${row.missing.map((p) => `**${p}**`).join(" and ")} here`, button: "Check again" };
        case "noMember":
            return { text: "⚠️ No member found", button: "Choose member", primary: true };
        case "twice":
            return { text: `⚠️ <@${row.memberId}> is also on <#${status.channelId}>`, button: "Change" };
        case "hasChannel":
            return { text: `⚠️ <@${row.memberId}> already has a macro channel, <#${status.channelId}>`, button: "Move to here" };
        case "noWebhook":
            return { text: `❌ <@${row.memberId}>'s channel has no webhook`, button: "Create webhook", primary: true };
        case "pickWebhook":
            return { text: `⚠️ <@${row.memberId}>'s channel has ${row.webhooks.length} webhooks`, button: "Choose webhook", primary: true };
        case "ready":
            return { text: readyText(s, row), button: "Change" };
    }
}

function toRow(channel: ScannedChannel, order: number): LinkRow {
    return {
        ...channel,
        order,
        memberId: channel.suggestedMemberId,
        skipped: false,
        create: false,
        dm: true,
        move: null,
        moving: false,
        error: null,
    };
}

/** What needs the admin first, then the ready ones, then the linked ones. Only when the list opens or its webhooks option changes, so rows never jump. */
function sortRows(s: LinkCategoryState): void {
    const rank = new Map(s.rows.map((row) => [row, row.linkedTo ? 2 : isReady(s, row) ? 1 : 0]));
    s.rows.sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0) || a.order - b.order);
}

function requestFor(s: LinkCategoryState, row: LinkRow): LinkRequest | null {
    if (!row.memberId) return null;
    const base = { channelId: row.channelId, memberId: row.memberId };
    if (s.current.has(row.memberId)) return row.move && { ...base, webhook: moveWebhook(row.move), move: row.move.old };
    const existing = row.webhooks.find((w) => w.id === row.webhookId);
    const webhook: LinkWebhook | null = makesWebhook(s, row)
        ? { use: "new", dm: row.dm }
        : existing
          ? { use: "existing", id: existing.id, url: existing.url }
          : null;
    return webhook && { ...base, webhook, move: null };
}

const pageCount = (s: LinkCategoryState) => Math.max(1, Math.ceil(s.rows.length / PER_PAGE));
const editingRow = (s: LinkCategoryState) => s.rows.find((row) => row.channelId === s.editing) ?? null;

// --- Screens ---

type Parts = (ContainerBuilder | ReturnType<RenderKit["row"]> | ReturnType<typeof paginationRow>)[];

function categoryScreen(s: LinkCategoryState, kit: RenderKit, botName: string): Parts {
    const container = new ContainerBuilder().setAccentColor(BLURPLE);
    container.addTextDisplayComponents((td) =>
        td.setContent(
            `### Link channels\nComing from another macro bot? Link its channels to ${botName}, and your members keep the channels they have.`,
        ),
    );
    addDivider(container);
    container.addTextDisplayComponents((td) => td.setContent("**Which category are they in?**"));
    container.addActionRowComponents(
        kit.row(
            kit.channelSelect("category", (c) =>
                c.setChannelTypes(ChannelType.GuildCategory).setMinValues(1).setMaxValues(1).setPlaceholder("Choose a category"),
            ),
        ),
    );
    return s.back ? [container, kit.row(kit.button("close", (b) => b.setLabel(s.back as string)))] : [container];
}

function listScreen(s: LinkCategoryState, kit: RenderKit): Parts {
    const container = new ContainerBuilder().setAccentColor(BLURPLE);
    container.addTextDisplayComponents((td) =>
        td.setContent(`### Link channels\n${plural(s.rows.length, "channel")} in <#${s.categoryId}>`),
    );
    addDivider(container);
    container.addSectionComponents((section) =>
        section
            .addTextDisplayComponents((td) =>
                td.setContent(
                    s.keep
                        ? `**Current webhooks**\nNobody changes anything in their macro. ${KEEP_OTHER_BOT}`
                        : "**New webhooks**\nEach member gets one to paste in their macro.",
                ),
            )
            .setButtonAccessory(kit.button("keep", (b) => b.setLabel(s.keep ? "Make new ones" : "Keep the current ones"))),
    );
    s.rows.slice(s.page * PER_PAGE, (s.page + 1) * PER_PAGE).forEach((row, i) => {
        const { text, button, primary } = describeRow(s, row);
        const content = `<#${row.channelId}>${isReady(s, row) ? ` will be linked to <@${row.memberId}>` : ""}\n${text}`;
        addDivider(container);
        if (!button) {
            container.addTextDisplayComponents((td) => td.setContent(content));
            return;
        }
        container.addSectionComponents((section) =>
            section
                .addTextDisplayComponents((td) => td.setContent(content))
                .setButtonAccessory(
                    kit.button(`row:${i}`, (b) => b.setLabel(button).setStyle(primary ? ButtonStyle.Primary : ButtonStyle.Secondary)),
                ),
        );
    });
    const ready = readyRows(s).length;
    const foreign = foreignRows(s).length;
    return [
        container,
        ...(pageCount(s) > 1 ? [paginationRow(kit, s.page, pageCount(s))] : []),
        kit.row(
            kit.button("link", (b) =>
                b
                    .setLabel(`Link ${ready} ready`)
                    .setStyle(ButtonStyle.Success)
                    .setDisabled(ready === 0),
            ),
            ...(foreign > 0 ? [kit.button("replace", (b) => b.setLabel(`Replace ${plural(foreign, "webhook")}`))] : []),
            kit.button("toCategory", (b) => b.setLabel("Back")),
        ),
    ];
}

const mentions = (memberIds: string[]) => memberIds.map((id) => `<@${id}>`).join(" ");

function replaceScreen(s: LinkCategoryState, kit: RenderKit): Parts {
    const rows = foreignRows(s);
    const container = new ContainerBuilder().setAccentColor(YELLOW);
    container.addTextDisplayComponents((td) =>
        td.setContent(
            `### Make ${plural(rows.length, "new webhook")}?\n${mentions(rows.flatMap((r) => r.linkedTo ?? []))} get them by DM. Their finds stop counting until they paste the new one in their macro.`,
        ),
    );
    return [
        container,
        kit.row(
            kit.button("doReplace", (b) => b.setLabel("Make and DM them").setStyle(ButtonStyle.Primary)),
            kit.button("toList", (b) => b.setLabel("Back")),
        ),
    ];
}

function replacedScreen(s: LinkCategoryState, kit: RenderKit): Parts {
    const { results } = s;
    const sent = results.filter((r) => !r.url).map((r) => r.memberId);
    const container = new ContainerBuilder().setAccentColor(results.length > 0 ? GREEN : RED);
    container.addTextDisplayComponents((td) =>
        td.setContent(
            results.length > 0
                ? `### ✅ Made ${plural(results.length, "new webhook")}\n${sent.length > 0 ? `${mentions(sent)} got them by DM. ` : ""}Once every member pastes the new one, the other bot can leave the server.`
                : "### ❌ No webhook was made",
        ),
    );
    addUnsent(container, results, kit);
    const failed = s.rows.filter((row) => row.error).map((row) => `<#${row.channelId}> ${row.error}`);
    if (failed.length > 0) addBlock(container, "Failed", capped(failed));
    return [container, exitRow(s, kit)];
}

function addBlock(container: ContainerBuilder, title: string, lines: string[]): void {
    addDivider(container);
    container.addTextDisplayComponents((td) => td.setContent(`**${title}**\n${lines.join("\n")}`));
}

/** Who didn't get their new webhook by DM, with a way for the admin to see them. */
function addUnsent(container: ContainerBuilder, results: LinkResult[], kit: RenderKit): void {
    const unsent = results.filter((r) => r.url).map((r) => r.memberId);
    if (unsent.length === 0) return;
    addDivider(container);
    container.addSectionComponents((section) =>
        section
            .addTextDisplayComponents((td) => td.setContent(`**New webhook not sent**\n${mentions(unsent)} can get it with \`/webhook\`.`))
            .setButtonAccessory(kit.button("show", (b) => b.setLabel("Show me"))),
    );
}

const exitRow = (s: LinkCategoryState, kit: RenderKit) =>
    kit.row(
        s.back
            ? kit.button("close", (b) => b.setLabel(s.back as string))
            : kit.button("toCategory", (b) => b.setLabel("Link another category")),
    );

function editScreen(s: LinkCategoryState, row: LinkRow, kit: RenderKit): Parts {
    const container = new ContainerBuilder().setAccentColor(BLURPLE);
    container.addTextDisplayComponents((td) =>
        td.setContent(`### <#${row.channelId}>\nWhose channel is this? Every find posted here will count for the member you choose.`),
    );
    container.addActionRowComponents(
        kit.row(
            kit.userSelect("member", (u) => {
                u.setMinValues(1).setMaxValues(1).setPlaceholder("Choose a member");
                return row.memberId ? u.setDefaultUsers(row.memberId) : u;
            }),
        ),
    );
    const hasChannel = row.memberId !== null && s.current.has(row.memberId);
    if (row.memberId && makesWebhook(s, row)) {
        addDivider(container);
        const text = row.dm
            ? `I'll send it to <@${row.memberId}> by DM.`
            : `<@${row.memberId}> can get it with \`/webhook\`, or you can send it to them after linking.`;
        container.addSectionComponents((section) =>
            section
                .addTextDisplayComponents((td) => td.setContent(`**New webhook**\n${text}`))
                .setButtonAccessory(kit.button("dm", (b) => b.setLabel(row.dm ? "Don't DM them" : "DM them"))),
        );
    }
    if (row.memberId && !hasChannel && !makesWebhook(s, row) && row.webhooks.length > 1) {
        addDivider(container);
        container.addTextDisplayComponents((td) => td.setContent("**Which webhook does the macro use?**"));
        container.addActionRowComponents(webhookSelect(kit, "webhook", row.webhooks, row.webhookId));
    }
    return [
        container,
        kit.row(
            kit.button("toList", (b) => b.setLabel("Back")),
            ...(row.skipped
                ? row.memberId
                    ? [kit.button("unskip", (b) => b.setLabel("Link this channel").setStyle(ButtonStyle.Primary))]
                    : []
                : [kit.button("skip", (b) => b.setLabel("Don't link this channel"))]),
        ),
    ];
}

function movingScreen(row: LinkRow, move: MoveChoice, memberId: string, oldChannelId: string, kit: RenderKit): Parts {
    const another = kit.button("toEdit", (b) => b.setLabel("Choose another member"));
    const back = kit.button("toList", (b) => b.setLabel("Back"));
    return [
        moveScreen(kit, { memberId, channelId: row.channelId, oldChannelId, move }),
        row.moving
            ? kit.row(
                  back,
                  another,
                  kit.button("dontMove", (b) => b.setLabel("Don't move them")),
              )
            : kit.row(
                  kit.button("move", (b) => b.setLabel("Move to here").setStyle(moveButtonStyle(move))),
                  another,
                  back,
              ),
    ];
}

function doneText(results: LinkResult[]): string {
    if (results.some((r) => r.foreign)) return KEEP_OTHER_BOT;
    if (results.some((r) => r.webhook !== "same")) return "Their finds count here once they paste the new webhook in their macro.";
    return "Finds in these channels count here from now on.";
}

function doneScreen(s: LinkCategoryState, kit: RenderKit): Parts {
    const { results } = s;
    const linked = new Set(results.map((r) => r.channelId));
    const left = s.rows.filter((row) => !row.linkedTo && !linked.has(row.channelId));
    const failed = left.filter((row) => row.error);
    const container = new ContainerBuilder().setAccentColor(results.length > 0 ? GREEN : RED);
    container.addTextDisplayComponents((td) =>
        td.setContent(
            results.length > 0
                ? `### ✅ Linked ${plural(results.length, "channel")}\n${doneText(results)}`
                : "### ❌ No channel was linked",
        ),
    );
    addUnsent(container, results, kit);
    const noAccess = results.map(accessWarning).filter((w): w is string => w !== null);
    if (noAccess.length > 0) addBlock(container, "No access", capped(noAccess));
    const warnings = results.map(oldChannelWarning).filter((w): w is string => w !== null);
    if (warnings.length > 0) addBlock(container, "Old channels", capped(warnings));
    if (failed.length > 0) addBlock(container, "Failed", capped(failed.map((row) => `<#${row.channelId}> ${row.error}`)));
    const untouched = left.filter((row) => !row.error);
    if (untouched.length > 0) addBlock(container, "Not linked", [untouched.map((row) => `<#${row.channelId}>`).join(" ")]);
    return [container, exitRow(s, kit)];
}

const capped = (lines: string[]) =>
    lines.length > MAX_REASONS ? [...lines.slice(0, MAX_REASONS), `and ${lines.length - MAX_REASONS} more`] : lines;

function parts(s: LinkCategoryState, kit: RenderKit, botName: string): Parts {
    const row = editingRow(s);
    const old = row?.memberId ? s.current.get(row.memberId) : undefined;
    if (s.screen === "done") return doneScreen(s, kit);
    if (s.screen === "replace") return replaceScreen(s, kit);
    if (s.screen === "replaced") return replacedScreen(s, kit);
    if (s.screen === "move" && row?.move && row.memberId && old) return movingScreen(row, row.move, row.memberId, old, kit);
    if (s.screen === "edit" && row) return editScreen(s, row, kit);
    return s.screen === "category" ? categoryScreen(s, kit, botName) : listScreen(s, kit);
}

// --- View ---

/** Links the channels of a category another bot made. Nothing is saved or sent until "Link N ready". */
export function linkCategoryView(deps: LinkCategoryDeps): ViewDefinition<LinkCategoryState, void, LinkCategoryInput> {
    /** Runs `run`, or tells the admin why it failed and stays on the screen. */
    const attempt = async (c: Ctx, run: () => Promise<void>) => {
        try {
            await run();
        } catch (err) {
            await c.notify(failureText(err));
        }
    };
    const goTo = (screen: LinkCategoryState["screen"]) => (c: Ctx) => {
        c.state.screen = screen;
    };
    const onRow = (change: (row: LinkRow, c: Ctx) => void) => (c: Ctx) => {
        const row = editingRow(c.state);
        if (row) change(row, c);
    };

    const openCategory = async (c: Ctx) => {
        const categoryId = c.values[0];
        if (!categoryId) return;
        await attempt(c, async () => {
            const [channels, current] = await Promise.all([deps.scan(categoryId), deps.currentChannels()]);
            if (channels.length === 0) {
                await c.notify("There are no text channels in that category.");
                return;
            }
            Object.assign(c.state, { categoryId, rows: channels.map(toRow), current, page: 0, screen: "list", results: [], editing: null });
            sortRows(c.state);
        });
    };

    /** The admin gave the bot access: only the channels it couldn't read change. */
    const checkAgain = (c: Ctx) =>
        attempt(c, async () => {
            const { categoryId } = c.state;
            if (!categoryId) return;
            const fresh = new Map((await deps.scan(categoryId)).map((channel) => [channel.channelId, channel]));
            c.state.rows = c.state.rows.map((row) => {
                const channel = fresh.get(row.channelId);
                return channel && row.missing.length > 0
                    ? { ...row, ...channel, memberId: row.memberId ?? channel.suggestedMemberId }
                    : row;
            });
        });

    const openRow = (slot: number) => async (c: Ctx) => {
        const row = c.state.rows[c.state.page * PER_PAGE + slot];
        if (!row) return;
        c.state.editing = row.channelId;
        const status = statusOf(c.state, row);
        const { memberId } = row;
        if (status.kind === "noAccess") {
            await checkAgain(c);
            return;
        }
        if (status.kind === "noWebhook") {
            row.create = true;
            return;
        }
        const moves = status.kind === "hasChannel" || (status.kind === "ready" && memberId !== null && c.state.current.has(memberId));
        if (!moves || !memberId) {
            c.state.screen = "edit";
            return;
        }
        await attempt(c, async () => {
            row.move ??= newMove(null, await deps.currentWebhook(memberId));
            c.state.screen = "move";
        });
    };

    const pickMember = async (c: Ctx) => {
        const row = editingRow(c.state);
        const memberId = c.values[0];
        if (!row || !memberId) return;
        await attempt(c, async () => {
            const problem = await deps.memberProblem(memberId);
            if (problem) {
                await c.notify(problem);
                return;
            }
            if (row.memberId !== memberId) Object.assign(row, { memberId, move: null, moving: false });
            row.skipped = false;
            c.state.screen = "list";
        });
    };

    /** One member at a time. A failure is kept on its row and the others go on. */
    const forEach = async (c: Ctx, jobs: Array<{ row: LinkRow; run: () => Promise<LinkResult> }>) => {
        c.state.results = [];
        for (const row of c.state.rows) row.error = null;
        if (jobs.length > SLOW_FROM) await c.notify(`Working on ${plural(jobs.length, "channel")}. This can take a minute.`);
        for (const [i, { row, run }] of jobs.entries()) {
            if (i > 0 && c.state.results.at(-1)?.webhook !== "same") await deps.pause();
            try {
                c.state.results.push(await run());
            } catch (err) {
                row.error = failureText(err);
            }
        }
    };

    const linkReady = async (c: Ctx) => {
        // Fixed before the first link: linking one doesn't change what the others need.
        const jobs = readyRows(c.state).flatMap((row) => {
            const request = requestFor(c.state, row);
            return request ? [{ row, run: () => deps.link(request) }] : [];
        });
        await forEach(c, jobs);
        c.state.screen = "done";
    };

    const replaceAll = async (c: Ctx) => {
        const jobs = foreignRows(c.state).map((row) => ({ row, run: () => deps.replace(row.linkedTo as string, row.channelId) }));
        await forEach(c, jobs);
        c.state.screen = "replaced";
    };

    return defineView<LinkCategoryState, void, LinkCategoryInput>({
        name: "biomehunt.link-category",
        initial: (input) => ({
            ...input,
            screen: "category",
            categoryId: null,
            keep: false,
            rows: [],
            current: new Map(),
            page: 0,
            editing: null,
            results: [],
        }),
        render: (s, kit) => ({
            flags: MessageFlags.IsComponentsV2,
            components: parts(s, kit, deps.botName),
            allowedMentions: NO_PINGS,
        }),
        on: {
            ...paginationHandlers<LinkCategoryState>({ pages: pageCount }),
            ...(moveHandlers<LinkCategoryState>((s) => editingRow(s)?.move ?? null) as Record<string, (c: Ctx) => void>),
            ...Object.fromEntries(Array.from({ length: PER_PAGE }, (_, i) => [`row:${i}`, openRow(i)])),
            category: openCategory,
            keep: (c) => {
                c.state.keep = !c.state.keep;
                // Other channels need the admin now.
                sortRows(c.state);
                c.state.page = 0;
            },
            replace: goTo("replace"),
            doReplace: replaceAll,
            toCategory: goTo("category"),
            toList: goTo("list"),
            toEdit: goTo("edit"),
            member: pickMember,
            dm: onRow((row) => {
                row.dm = !row.dm;
            }),
            webhook: onRow((row, c) => {
                row.webhookId = c.values[0] ?? row.webhookId;
                row.skipped = false;
                c.state.screen = "list";
            }),
            skip: onRow((row, c) => {
                row.skipped = true;
                row.moving = false;
                c.state.screen = "list";
            }),
            unskip: onRow((row, c) => {
                row.skipped = false;
                c.state.screen = "list";
            }),
            move: onRow((row, c) => {
                row.moving = true;
                c.state.screen = "list";
            }),
            dontMove: onRow((row, c) => {
                row.moving = false;
                c.state.screen = "list";
            }),
            link: linkReady,
            show: (c) => showWebhooks(c, c.state.results),
            close: (c) => c.done(),
        },
    });
}
