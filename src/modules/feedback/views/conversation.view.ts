import { MessageFlags } from "discord.js";
import { defineView, paginationHandlers, paginationRow } from "@/define";
import { NO_PINGS } from "@/utils/format";
import { settings } from "../settings";
import type { Thread } from "../types";
import { buildMemberPage, memberPages } from "./thread.view";

interface State {
    pages: string[][];
    images: string[];
    page: number;
}

/** The whole conversation for the member, opened on its newest page. */
export const conversationView = () =>
    defineView<State, void, { thread: Thread; images: string[] }>({
        name: "feedback.conversation",
        timeoutMs: settings.viewTimeoutMs,
        initial: ({ thread, images }) => {
            const pages = memberPages(thread);
            return { pages, images, page: pages.length - 1 };
        },
        render: ({ pages, images, page }, kit) => ({
            flags: MessageFlags.IsComponentsV2,
            components: [buildMemberPage(pages, page, images), ...(pages.length > 1 ? [paginationRow(kit, page, pages.length)] : [])],
            allowedMentions: NO_PINGS,
        }),
        on: paginationHandlers({ pages: (s) => s.pages.length }),
    });
