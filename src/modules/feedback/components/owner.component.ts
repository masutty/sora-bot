import { type Client, MessageFlags } from "discord.js";
import { config } from "@/config";
import { defineComponent, ownerGuard, type RunViewOptions, runView } from "@/define";
import { parseId } from "@/utils/text";
import { OWNER_PREFIX } from "../constants";
import { getThread } from "../repository/feedback.repository";
import { type FeedbackService, feedbackService } from "../services/feedback.service";
import { accepted, doneForm, FAILED, privately, readText, refused, replyForm } from "../services/form";
import { closeFeedback, sendReply } from "../services/owner-actions";
import { blockNotice, NOT_FOUND } from "../services/owner-notice";
import { manageView } from "../views/manage.view";

export interface OwnerDeps {
    service(client: Client): FeedbackService;
    getThread: typeof getThread;
    ownerIds: string[];
    viewTransport?: RunViewOptions["transportFactory"];
}

/** `feedback:owner:<reply|done|open|block|unblock|see>:<id>` - the buttons of a card. The channel can have other people. */
export function ownerComponent(overrides: Partial<OwnerDeps> = {}) {
    const deps: OwnerDeps = { service: feedbackService, getThread, ownerIds: config.bot.ownerIds, ...overrides };
    const denied = privately(refused("Only the bot owner can use this."));

    return defineComponent({
        prefix: OWNER_PREFIX,
        handle: async (interaction, [action = "", rawId], client) => {
            const id = parseId(rawId);
            if (!interaction.isButton() || id === null) return;
            if (!deps.ownerIds.includes(interaction.user.id)) {
                await interaction.reply(denied);
                return;
            }
            const service = deps.service(client);
            if (action === "reply" || action === "done") {
                const thread = await deps.getThread(id);
                if (!thread) await interaction.reply(privately(refused(NOT_FOUND)));
                else if (action === "done") await interaction.showModal(doneForm(interaction.customId));
                else await interaction.showModal(replyForm(interaction.customId, `Reply to ${thread.feedback.username}`));
                return;
            }
            if (action === "see") {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                await runView(
                    { ...manageView(client, { service }), allowed: ownerGuard },
                    { id },
                    {
                        respond: (payload) => interaction.editReply(payload as never),
                        invoker: interaction.user,
                        editMessage: (message, payload) => interaction.webhook.editMessage(message, payload as never),
                        transportFactory: deps.viewTransport,
                    },
                );
                return;
            }
            await interaction.deferUpdate();
            if (action === "open") await service.setStatus(id, "open", interaction.user.id);
            if (action === "block" || action === "unblock") {
                const userId = await service.setBlocked(id, action === "block", interaction.user.id);
                const notice = userId ? accepted(blockNotice(userId, action === "block")) : refused(NOT_FOUND);
                await interaction.followUp(privately(notice));
            }
        },
        handleModal: async (submit, [action = "", rawId], client) => {
            const id = parseId(rawId);
            if (id === null || (action !== "reply" && action !== "done")) return;
            if (!deps.ownerIds.includes(submit.user.id)) {
                await submit.reply(denied);
                return;
            }
            const text = readText(submit);
            if (!text && action === "reply") {
                await submit.reply(privately(refused("Write a message first.")));
                return;
            }
            const send = action === "done" ? closeFeedback : sendReply;
            await submit.deferUpdate();
            try {
                const thread = await deps.getThread(id);
                if (!thread) {
                    await submit.followUp(privately(refused(NOT_FOUND, text)));
                    return;
                }
                const problem = await send(deps.service(client), id, thread.feedback.user_id, submit.user.id, text);
                if (problem) await submit.followUp(privately(refused(problem)));
            } catch (err) {
                if (text) await submit.followUp(privately(refused(FAILED, text))).catch(() => {});
                throw err;
            }
        },
    });
}
