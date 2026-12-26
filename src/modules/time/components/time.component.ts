import { type MessageComponentInteraction, MessageFlags, type ModalSubmitInteraction } from "discord.js";
import { defineComponent, type RunViewOptions, runView, UserFacingError, type ViewDefinition } from "@/define";
import { EmbedFormatter, NO_PINGS } from "@/utils/format";
import { parseId } from "@/utils/text";
import { isSnooze, SNOOZES } from "../constants/formats.constants";
import { TIME_PREFIX } from "../constants/ids.constants";
import { getPreferences, savePreferences } from "../repository/preferences.repository";
import { cancelReminder, listReminders, snoozeReminder } from "../repository/reminders.repository";
import { readRequest, takeRequest } from "../services/requests";
import { cityOf, readZone } from "../services/zone";
import { settings } from "../settings";
import { cancelled, confirmation, snoozed, zoneDoor } from "../views/reminder.messages";
import { remindersView } from "../views/reminders.view";
import { timeView } from "../views/time.view";
import { UNKNOWN_ZONE, ZONE_FIELD, zoneModal } from "../views/zone.form";

/** The same answer for someone else's reminder, so it says nothing about it. */
const NOT_YOURS = "This isn't one of your reminders, or it isn't waiting anymore.";

export interface ComponentDeps {
    getPreferences: typeof getPreferences;
    savePreferences: typeof savePreferences;
    list: typeof listReminders;
    cancel: typeof cancelReminder;
    snooze: typeof snoozeReminder;
    readRequest: typeof readRequest;
    viewTransport?: RunViewOptions["transportFactory"];
}

/**
 * `time:ui:<prefs|list|zone|cancel:<id>|again:<id>:<10m|1h|1d>>`. An id in a button is only a claim, so
 * every action is on the things of whoever clicked: `prefs` and `list` open their own, and the SQL of
 * `cancel` and `again` matches the owner too.
 */
export function timeComponent(overrides: Partial<ComponentDeps> = {}) {
    const deps: ComponentDeps = {
        getPreferences,
        savePreferences,
        list: listReminders,
        cancel: cancelReminder,
        snooze: snoozeReminder,
        readRequest,
        ...overrides,
    };

    /** In a new message only this person sees. The interaction is deferred as private already. */
    const open = <S, I>(interaction: MessageComponentInteraction | ModalSubmitInteraction, view: ViewDefinition<S, void, I>, input: I) =>
        runView(view, input, {
            respond: (payload) => interaction.editReply(payload as never),
            invoker: interaction.user,
            editMessage: (message, payload) => interaction.webhook.editMessage(message, payload as never),
            transportFactory: deps.viewTransport,
        });

    return defineComponent({
        prefix: TIME_PREFIX,
        handle: async (interaction, [action, arg, key]) => {
            const userId = interaction.user.id;
            if (action === "zone") {
                await interaction.showModal(zoneModal());
                return;
            }
            if (action === "prefs" || action === "list") {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                if (action === "list") await open(interaction, remindersView({ list: deps.list, cancel: deps.cancel }), { userId });
                else await open(interaction, timeView(deps.savePreferences), { ms: null, prefs: await deps.getPreferences(userId) });
                return;
            }

            const id = parseId(arg);
            if (id === null) throw new UserFacingError(NOT_YOURS);
            if (action === "cancel") {
                if (!(await deps.cancel(id, userId))) throw new UserFacingError(NOT_YOURS);
                await interaction.update(cancelled());
                return;
            }
            if (action === "again" && isSnooze(key)) {
                const reminder = await deps.snooze(id, userId, SNOOZES[key][1]);
                if (reminder === "gone") throw new UserFacingError("I don't have this reminder anymore, or it is already set again.");
                if (reminder === "full")
                    throw new UserFacingError(`You already have ${settings.maxReminders} reminders. Cancel one first.`);
                await interaction.update(snoozed(reminder));
            }
        },
        handleModal: async (submit, [action], client) => {
            if (action !== "zone") return;
            const userId = submit.user.id;
            await submit.deferReply({ flags: MessageFlags.Ephemeral });
            const zone = readZone(submit.fields.getTextInputValue(ZONE_FIELD));
            if (!zone) {
                const refusal = EmbedFormatter.error(UNKNOWN_ZONE);
                await submit.editReply({ ...refusal, components: [...refusal.components, ...zoneDoor().components.slice(1)] } as never);
                return;
            }
            await deps.savePreferences(userId, { ...(await deps.getPreferences(userId)), zone });

            const request = takeRequest(userId);
            const read = request && (await deps.readRequest(request, userId));
            if (!read || read === "zone") {
                const saved = EmbedFormatter.success(`Your time zone is ${cityOf(zone)}.`);
                await submit.editReply({ ...saved, allowedMentions: NO_PINGS });
                return;
            }
            const answer = await read(client);
            if (answer.kind === "remind") await submit.editReply(confirmation(answer.id, answer.at) as never);
            else await open(submit, timeView(deps.savePreferences), { ms: answer.ms, prefs: answer.prefs });
        },
    });
}
