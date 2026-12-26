/** Messages whose buttons must work after a restart. Only the person's own DM and private list show a reminder's text. */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags } from "discord.js";
import { addDivider } from "@/define";
import { formatTime, NO_PINGS, unix } from "@/utils/format";
import { clip, safe } from "@/utils/text";
import { SNOOZES } from "../constants/formats.constants";
import { TIME_PREFIX } from "../constants/ids.constants";
import { settings } from "../settings";
import type { Format, ReminderRow } from "../types";
import { timeText } from "./time.view";

const button = (id: string, label: string, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(`${TIME_PREFIX}:${id}`).setLabel(label).setStyle(style);
const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
const box = (text: string, color: number = settings.colors.accent) =>
    new ContainerBuilder().setAccentColor(color).addTextDisplayComponents((td) => td.setContent(text));
const message = (...components: (ContainerBuilder | ActionRowBuilder<ButtonBuilder>)[]) => ({
    components,
    flags: MessageFlags.IsComponentsV2 as const,
    allowedMentions: NO_PINGS,
});

export const relative = (at: Date) => `<t:${unix(at)}:R>`;

/** The channel can see this one, so the text stays out of it. */
export const confirmation = (id: number, at: Date) =>
    message(
        box(`Got it, I'll remind you ${relative(at)} (<t:${unix(at)}:F>).`, settings.colors.done),
        row(button(`cancel:${id}`, "Cancel reminder"), button("list", "My reminders")),
    );

export const cancelled = () => message(box("Reminder cancelled."), row(button("list", "My reminders")));

/** `!time`: its button opens the preferences of whoever clicks. */
export const timeMessage = (ms: number, formats: Format[]) => message(box(timeText(ms, formats)), row(button("prefs", "Preferences")));

/** On prefix nothing is private, so these open a private message for whoever clicks: always their own things. */
export const listDoor = () => message(box("Your reminders open in a message only you can see."), row(button("list", "My reminders")));
export const preferencesDoor = () =>
    message(box("Your preferences open in a message only you can see."), row(button("prefs", "Preferences")));
export const zoneDoor = () =>
    message(box("I need your time zone to read that."), row(button("zone", "Set time zone", ButtonStyle.Primary)));

/** `/channels/<server>/<channel>/<message>`, or just the channel for a slash command, which has no message to go to. */
const linkText = (link: string) => `[Go to the ${link.split("/").length > 6 ? "message" : "channel"}](${link})`;

function body(reminder: ReminderRow, now: Date): ContainerBuilder {
    const late = Math.floor((now.getTime() - reminder.remind_at.getTime()) / 1000);
    const isLate = late >= settings.lateSeconds;
    const container = box(
        `### ⏰ Reminder${reminder.content ? `\n${clip(safe(reminder.content), 3000)}` : ""}`,
        isLate ? settings.colors.late : settings.colors.accent,
    );
    addDivider(container);
    const asked = `You asked ${relative(reminder.created_at)}.${reminder.link ? ` ${linkText(reminder.link)}` : ""}`;
    // Hours are enough: nobody needs the seconds of a delay.
    const delay = formatTime(late < 3600 ? late - (late % 60) : late - (late % 3600));
    return container.addTextDisplayComponents((td) => td.setContent(isLate ? `${asked}\nSorry, this is **${delay} late**.` : asked));
}

export const reminderCard = (reminder: ReminderRow, now: Date) =>
    message(body(reminder, now), row(...Object.entries(SNOOZES).map(([key, [label]]) => button(`again:${reminder.id}:${key}`, label))));

/** Replaces the card, buttons included. `reminder` already has its new time. */
export const snoozed = (reminder: ReminderRow) =>
    message(
        body(reminder, reminder.remind_at),
        box(`Got it, I'll remind you again ${relative(reminder.remind_at)}.`, settings.colors.done),
        row(button(`cancel:${reminder.id}`, "Cancel reminder"), button("list", "My reminders")),
    );
