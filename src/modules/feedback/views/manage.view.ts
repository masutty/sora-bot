import { ButtonStyle, type Client, ContainerBuilder, MessageFlags } from "discord.js";
import { addDivider, addItems, defineView, type HandlerContext, paginationHandlers, paginationRow, type RenderKit } from "@/define";
import { cut, NO_PINGS, userMention } from "@/utils/format";
import { TEXT_FIELD } from "../constants";
import * as repository from "../repository/feedback.repository";
import { type FeedbackService, feedbackService } from "../services/feedback.service";
import { closeFeedback, sendReply } from "../services/owner-actions";
import { blockNotice, NOT_FOUND } from "../services/owner-notice";
import { clip, safe, tidy } from "../services/text";
import { settings } from "../settings";
import { type FeedbackRow, type FeedbackType, isFeedbackType, type ListFilter, type Thread } from "../types";
import { deliveryView } from "./delivery.view";
import { addText, buildOwnerPage, feedbackTitle, ownerPages } from "./thread.view";

const FILTERS: Record<ListFilter, string> = {
    you: "Waiting for you",
    them: "Waiting for them",
    done: "Done",
    all: "Everything",
};
const TYPES: Record<FeedbackType | "all", string> = { all: "All types", Bug: "Bugs", Idea: "Ideas", Other: "Other" };

interface State {
    filter: ListFilter;
    type: FeedbackType | null;
    counts: Record<ListFilter, number>;
    rows: FeedbackRow[];
    /** Of the open feedback when there is one, otherwise of the list. */
    page: number;
    listPage: number;
    open: { thread: Thread; pages: string[][]; images: string[] } | null;
}

export interface ManageDeps {
    repo: Pick<typeof repository, "countFeedback" | "listFeedback" | "getThread">;
    service: FeedbackService;
}

const listPages = (s: State) => Math.max(1, Math.ceil(s.counts[s.filter] / settings.listPerPage));
const pagesIn = (s: State) => s.open?.pages.length ?? listPages(s);

/** `/bot feedback`: everything ever sent. With an `id` it starts on that feedback. */
export function manageView(client: Client, deps: Partial<ManageDeps> = {}) {
    const { repo = repository, service = feedbackService(client) } = deps;

    async function loadList(s: State): Promise<void> {
        s.open = null;
        s.counts = await repo.countFeedback(s.type);
        s.page = Math.min(s.listPage, listPages(s) - 1);
        s.listPage = s.page;
        s.rows = await repo.listFeedback(s.filter, s.type, s.page);
    }

    /** False when it doesn't exist. */
    async function loadThread(s: State, id: number): Promise<boolean> {
        const thread = await repo.getThread(id);
        if (!thread) return false;
        const pages = ownerPages(thread);
        s.open = { thread, pages, images: await service.imageUrls(thread.feedback) };
        s.page = pages.length - 1;
        return true;
    }

    type Ctx = HandlerContext<State, void>;
    /** Runs on the feedback that is open and shows how it is now. `false`: nothing was done. */
    const onOpen = (work: (c: Ctx, f: FeedbackRow) => Promise<unknown>) => async (c: Ctx) => {
        const f = c.state.open?.thread.feedback;
        if (!f) return;
        if ((await work(c, f)) === false) return;
        if (!(await loadThread(c.state, f.id))) await loadList(c.state);
    };
    const ask = async (c: Ctx, title: string, required: boolean): Promise<string | null> => {
        const values = await c.modal({
            title: clip(title, 45),
            timeoutMs: settings.replyFormMs,
            fields: [{ key: TEXT_FIELD, label: "Message", style: "paragraph", required, maxLength: settings.maxText }],
        });
        return values && tidy(values[TEXT_FIELD] ?? "");
    };
    const setBlocked = (blocked: boolean) =>
        onOpen(async (c, f) => {
            const userId = await service.setBlocked(f.id, blocked, c.user.id);
            await c.notify(userId ? blockNotice(userId, blocked) : NOT_FOUND);
        });
    const paging = paginationHandlers<State>({ pages: pagesIn });
    const turnPage = (turn: (typeof paging)["first"]) => async (c: Ctx) => {
        const { page } = c.state;
        await turn(c);
        if (c.state.open || c.state.page === page) return;
        c.state.listPage = c.state.page;
        await loadList(c.state);
    };

    return defineView<State, void, { id?: number }>({
        name: "feedback.manage",
        timeoutMs: settings.viewTimeoutMs,
        initial: async ({ id }) => {
            const s: State = {
                filter: "you",
                type: null,
                counts: { you: 0, them: 0, done: 0, all: 0 },
                rows: [],
                page: 0,
                listPage: 0,
                open: null,
            };
            if (id === undefined || !(await loadThread(s, id))) await loadList(s);
            return s;
        },
        render: (s, kit) => ({
            flags: MessageFlags.IsComponentsV2,
            components: [
                s.open ? buildOwnerPage(s.open.thread, s.open.pages[s.page] ?? [], s.open.images) : renderList(s, kit),
                ...(pagesIn(s) > 1 ? [paginationRow(kit, s.page, pagesIn(s))] : []),
                s.open
                    ? threadButtons(s.open.thread.feedback, kit)
                    : kit.row(
                          kit.button("settings", (b) => b.setLabel("Settings")),
                          kit.button("close", (b) => b.setLabel("Close")),
                      ),
            ],
            allowedMentions: NO_PINGS,
        }),
        on: {
            first: turnPage(paging.first),
            prev: turnPage(paging.prev),
            jump: turnPage(paging.jump),
            next: turnPage(paging.next),
            last: turnPage(paging.last),
            filter: async (c) => {
                const [value = ""] = c.values;
                if (!Object.hasOwn(FILTERS, value)) return;
                Object.assign(c.state, { filter: value, listPage: 0 });
                await loadList(c.state);
            },
            type: async (c) => {
                Object.assign(c.state, { type: isFeedbackType(c.values[0]) ? c.values[0] : null, listPage: 0 });
                await loadList(c.state);
            },
            ...Object.fromEntries(
                Array.from({ length: settings.listPerPage }, (_, i) => [
                    `show${i}`,
                    async (c: Ctx) => {
                        const row = c.state.rows[i];
                        if (!row || (await loadThread(c.state, row.id))) return;
                        await c.notify(NOT_FOUND);
                        await loadList(c.state);
                    },
                ]),
            ),
            back: (c) => loadList(c.state),
            settings: async (c) => {
                await c.open(deliveryView(client), undefined);
                await loadList(c.state);
            },
            close: (c) => c.done(),
            reply: onOpen(async (c, f) => {
                const text = await ask(c, `Reply to ${f.username}`, true);
                if (!text) return false;
                const problem = await sendReply(service, f.id, f.user_id, c.user.id, text);
                if (problem) await c.notify(problem);
            }),
            done: onOpen(async (c, f) => {
                const text = await ask(c, "Set to done", false);
                if (text === null) return false;
                const problem = await closeFeedback(service, f.id, f.user_id, c.user.id, text);
                if (problem) await c.notify(problem);
            }),
            reopen: onOpen((c, f) => service.setStatus(f.id, "open", c.user.id)),
            block: setBlocked(true),
            unblock: setBlocked(false),
        },
    });
}

function renderList(s: State, kit: RenderKit): ContainerBuilder {
    const container = addText(new ContainerBuilder().setAccentColor(settings.colors.waiting), "### Feedback");
    const filters = Object.keys(FILTERS) as ListFilter[];
    container.addActionRowComponents(
        kit.row(
            kit.stringSelect("filter", (select) =>
                select.addOptions(
                    filters.map((value) => ({ label: `${FILTERS[value]} (${s.counts[value]})`, value, default: value === s.filter })),
                ),
            ),
        ) as never,
        kit.row(
            kit.stringSelect("type", (select) =>
                select.addOptions(Object.entries(TYPES).map(([value, label]) => ({ label, value, default: value === (s.type ?? "all") }))),
            ),
        ) as never,
    );
    addDivider(container);
    if (s.rows.length === 0) return addText(container, "Nothing here.");
    return addItems(
        container,
        s.rows.map((f, i) => ({
            text: `**${feedbackTitle(f)}** ${userMention(f.user_id)}\n${safe(cut(f.content, 70))}`,
            button: kit.button(`show${i}`, (b) => b.setLabel("Open")),
        })),
    );
}

const threadButtons = (f: FeedbackRow, kit: RenderKit) =>
    kit.row(
        ...(f.status === "done"
            ? [kit.button("reopen", (b) => b.setLabel("Reopen"))]
            : [
                  kit.button("reply", (b) => b.setLabel("Reply").setStyle(ButtonStyle.Primary)),
                  kit.button("done", (b) => b.setLabel("Done").setStyle(ButtonStyle.Success)),
              ]),
        f.blocked
            ? kit.button("unblock", (b) => b.setLabel("Unblock"))
            : kit.button("block", (b) => b.setLabel("Block").setStyle(ButtonStyle.Danger)),
        kit.button("back", (b) => b.setLabel("Back")),
    );
