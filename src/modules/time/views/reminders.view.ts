import { ButtonStyle, ContainerBuilder, MessageFlags } from "discord.js";
import { addDivider, addItems, defineView, paginationHandlers, paginationRow } from "@/define";
import { cut, NO_PINGS, unix } from "@/utils/format";
import { plainName } from "@/utils/text";
import { cancelReminder, listReminders } from "../repository/reminders.repository";
import { settings } from "../settings";
import type { ReminderRow } from "../types";
import { relative } from "./reminder.messages";

const PER_PAGE = settings.listPerPage;
const pagesOf = (reminders: ReminderRow[]) => Math.max(1, Math.ceil(reminders.length / PER_PAGE));

interface State {
    userId: string;
    reminders: ReminderRow[];
    page: number;
}
export interface RemindersDeps {
    list: typeof listReminders;
    cancel: typeof cancelReminder;
}

/** A person's own reminders. Open it only in a private message: `userId` is whoever asked, never an id from a button. */
export const remindersView = ({ list, cancel }: RemindersDeps = { list: listReminders, cancel: cancelReminder }) =>
    defineView<State, void, { userId: string }>({
        name: "time.reminders",
        timeoutMs: settings.viewTimeoutMs,
        initial: async ({ userId }) => ({ userId, reminders: await list(userId), page: 0 }),
        render: ({ reminders, page }, kit) => {
            const container = new ContainerBuilder()
                .setAccentColor(settings.colors.accent)
                .addTextDisplayComponents((td) => td.setContent("## Your reminders"));
            addDivider(container);
            if (reminders.length === 0) container.addTextDisplayComponents((td) => td.setContent("You have no reminders."));
            addItems(
                container,
                reminders.slice(page * PER_PAGE, (page + 1) * PER_PAGE).map((r, i) => ({
                    text: `**${plainName(cut(r.content, 80)) || "No text"}**\n${relative(r.remind_at)}, <t:${unix(r.remind_at)}:f>`,
                    button: kit.button(`cancel${i}`, (b) => b.setLabel("Cancel").setStyle(ButtonStyle.Danger)),
                })),
            );
            const pages = pagesOf(reminders);
            return {
                components: [
                    container,
                    ...(pages > 1 ? [paginationRow(kit, page, pages)] : []),
                    kit.row(kit.button("close", (b) => b.setLabel("Close"))),
                ],
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: NO_PINGS,
            };
        },
        on: {
            close: (c) => c.done(),
            ...paginationHandlers<State>({ pages: (s) => pagesOf(s.reminders) }),
            ...Object.fromEntries(
                Array.from({ length: PER_PAGE }, (_, i) => [
                    `cancel${i}`,
                    async (c: { state: State }) => {
                        const { state } = c;
                        const reminder = state.reminders[state.page * PER_PAGE + i];
                        if (reminder) await cancel(reminder.id, state.userId);
                        // One that arrived in the meantime leaves the list here too.
                        state.reminders = await list(state.userId);
                        state.page = Math.min(state.page, pagesOf(state.reminders) - 1);
                    },
                ]),
            ),
        },
    });
