import { type Client, MessageFlags } from "discord.js";
import { isOnBotWide } from "@/core/modules/module-state";
import { defineComponent, type RunViewOptions, runView } from "@/define";
import { MEMBER_PREFIX } from "../constants";
import { getThread, type ReplyRefusal, sendRefusal } from "../repository/feedback.repository";
import { type FeedbackService, feedbackService } from "../services/feedback.service";
import {
    accepted,
    BLOCKED,
    FAILED,
    feedbackForm,
    OFF,
    privately,
    readForm,
    readText,
    refusalText,
    refused,
    replyForm,
} from "../services/form";
import { NOT_FOUND } from "../services/owner-notice";
import { parseId } from "../services/text";
import { settings } from "../settings";
import { conversationView } from "../views/conversation.view";

const EMPTY = "Write a message first.";

const REPLY_REFUSALS: Record<ReplyRefusal, string> = {
    gone: NOT_FOUND,
    blocked: BLOCKED,
    done: "This conversation is closed. Use `/feedback` to send something new.",
    limit: `You sent ${settings.maxRepliesInARow} messages in a row. Wait for a reply first.`,
    wait: "You just sent a message. Wait a few seconds and try again.",
};

export interface MemberDeps {
    service(client: Client): FeedbackService;
    repo: { getThread: typeof getThread; sendRefusal: typeof sendRefusal };
    /** Off stops new feedback. Conversations that already started go on. */
    isOn(): boolean;
    viewTransport?: RunViewOptions["transportFactory"];
}

const isErrorId = (value: string | undefined): value is string => /^[0-9a-z]{8}$/.test(value ?? "");

/**
 * `feedback:member:<new|report:<error id>:<user id>|answer:<id>|conv:<id>>` - what members use.
 * The id in a button or a form is only a claim: whose feedback it is gets checked on every use.
 */
export function memberComponent(overrides: Partial<MemberDeps> = {}) {
    const deps: MemberDeps = {
        service: feedbackService,
        repo: { getThread, sendRefusal },
        isOn: () => isOnBotWide("feedback"),
        ...overrides,
    };

    return defineComponent({
        prefix: MEMBER_PREFIX,
        handle: async (interaction, [action = "", arg, userId], client) => {
            if (!interaction.isButton()) return;
            const refuse = (text: string) => interaction.reply(privately(refused(text)));
            if (action === "new" || action === "report") {
                if (!deps.isOn()) {
                    await refuse(OFF);
                    return;
                }
                if (action === "report" && userId !== interaction.user.id) {
                    await refuse("Only who got this error can report it.");
                    return;
                }
                const refusal = await deps.repo.sendRefusal(interaction.user.id);
                if (refusal) await refuse(refusalText(refusal));
                else await interaction.showModal(feedbackForm(action === "report" && isErrorId(arg) ? arg : undefined));
                return;
            }

            const id = parseId(arg);
            const thread = id === null ? null : await deps.repo.getThread(id);
            if (thread?.feedback.user_id !== interaction.user.id) {
                await refuse(NOT_FOUND);
                return;
            }
            const f = thread.feedback;
            if (action === "answer") {
                if (f.blocked) await refuse(BLOCKED);
                else if (f.status === "done") await refuse(REPLY_REFUSALS.done);
                else await interaction.showModal(replyForm(`${MEMBER_PREFIX}:answer:${f.id}`, "Reply"));
                return;
            }
            if (action !== "conv") return;
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            await runView(
                conversationView(),
                { thread, images: await deps.service(client).imageUrls(f) },
                {
                    respond: (payload) => interaction.editReply(payload as never),
                    invoker: interaction.user,
                    editMessage: (message, payload) => interaction.webhook.editMessage(message, payload as never),
                    transportFactory: deps.viewTransport,
                },
            );
        },
        handleModal: async (submit, [action = "", arg], client) => {
            await submit.deferReply({ flags: MessageFlags.Ephemeral });
            const text = readText(submit);
            const isOff = action !== "answer" && !deps.isOn();
            if (isOff || !text) {
                await submit.editReply(refused(isOff ? OFF : EMPTY, text));
                return;
            }

            try {
                if (action === "answer") {
                    const id = parseId(arg);
                    const refusal = id === null ? "gone" : await deps.service(client).memberReply(id, submit.user.id, text);
                    await submit.editReply(refusal ? refused(REPLY_REFUSALS[refusal], text) : accepted("Your reply was sent."));
                    return;
                }

                const errorId = action === "report" && isErrorId(arg) ? arg : null;
                const { uploads, ...feedback } = readForm(submit, client, errorId);
                const sent = await deps.service(client).submit(feedback, uploads);
                if (!sent) {
                    await submit.editReply(refused(refusalText(await deps.repo.sendRefusal(submit.user.id)), text));
                    return;
                }
                const lost = sent.lostImages
                    ? "\nSome screenshots couldn't be added. Use PNG, JPG, GIF or WebP, up to 10 MB in total."
                    : "";
                await submit.editReply(accepted(`Sent! If we reply, you'll get a DM.${lost}`));
            } catch (err) {
                await submit.editReply(refused(FAILED, text)).catch(() => {});
                throw err;
            }
        },
    });
}
