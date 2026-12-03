import { defineView, paginationHandlers, paginationRow, type ViewDefinition } from "@/define";
import { settings } from "../settings";
import type { CaseRow } from "../types";
import { caseLine, plainReply } from "./case.render";

export interface CasesViewState {
    page: number;
    total: number;
    rows: CaseRow[];
}

export interface CasesViewDeps {
    /** `null` lists the whole server, with the member on each line. */
    userId: string | null;
    /** Defaults to `Cases of <@user>` or `Recent cases`. */
    title?: string;
    count(): Promise<number>;
    list(limit: number, offset: number): Promise<CaseRow[]>;
}

const pagesOf = (total: number) => Math.max(1, Math.ceil(total / settings.pageSize));

/** `cases [user]`: every Case of the member, or of the server, newest first, one page at a time. */
export function casesView(deps: CasesViewDeps): ViewDefinition<CasesViewState, void, void> {
    const load = async (s: CasesViewState) => {
        s.rows = await deps.list(settings.pageSize, s.page * settings.pageSize);
    };
    const title = deps.title ?? (deps.userId ? `Cases of <@${deps.userId}>` : "Recent cases");
    const paging = paginationHandlers<CasesViewState>({ pages: (s) => pagesOf(s.total) });
    const on = Object.fromEntries(
        Object.entries(paging).map(([key, handler]) => [
            key,
            async (c: Parameters<typeof handler>[0]) => {
                await handler(c);
                await load(c.state);
            },
        ]),
    );
    return defineView<CasesViewState, void, void>({
        name: "moderation.cases",
        initial: async () => {
            const state = { page: 0, total: await deps.count(), rows: [] };
            await load(state);
            return state;
        },
        render: (s, kit) => {
            const lines = s.rows.map((row, i) => caseLine(row, s.page * settings.pageSize + i + 1, deps.userId === null));
            const body = lines.length === 0 ? "No cases." : lines.join("\n");
            const payload = plainReply(`**${title}**\n-# ${s.total} ${s.total === 1 ? "case" : "cases"}\n\n${body}`);
            const pages = pagesOf(s.total);
            return pages > 1 ? { ...payload, components: [...payload.components, paginationRow(kit, s.page, pages)] } : payload;
        },
        on,
    });
}
