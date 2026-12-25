import { type Client, type Message, RESTJSONErrorCodes, type SendableChannels } from "discord.js";
import { Logger } from "@/utils/logging";
import * as repository from "../repository/feedback.repository";
import { settings } from "../settings";
import type { FeedbackImage, FeedbackRow, NewFeedback, Status, Thread } from "../types";
import { buildCard, buildDm } from "../views/thread.view";
import { currentTarget, type Target } from "./delivery";
import { downloadImages, type Upload } from "./images";

const logger = new Logger("feedback");

const codeOf = (err: unknown) => (err as { code?: unknown } | null)?.code;
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The card, its channel or the access to it is gone. */
const GONE: unknown[] = [RESTJSONErrorCodes.UnknownMessage, RESTJSONErrorCodes.UnknownChannel, RESTJSONErrorCodes.MissingAccess];
/** Closed DMs, or no server in common with the bot anymore (50278). */
const DMS_CLOSED: unknown[] = [RESTJSONErrorCodes.CannotSendMessagesToThisUser, 50278];

/** HTTP statuses of a message Discord won't take, however often it is sent. */
const REFUSED: unknown[] = [400, 413];

export type OwnerReplyResult = "sent" | "gone" | "done" | "dms-closed";

/** What a gallery holds. Discord lists the files of a Components V2 message only there. */
export function galleryOf(message: Pick<Message, "components">): string[] {
    const found: string[] = [];
    const visit = (list: unknown[]) => {
        for (const component of list as { items?: unknown[]; components?: unknown[] }[]) {
            for (const item of (component.items ?? []) as { media?: { url?: string } }[]) {
                if (item.media?.url) found.push(item.media.url);
            }
            visit(component.components ?? []);
        }
    };
    visit(message.components.map((c) => c.toJSON()));
    return found;
}

const fileName = (url: string) => new URL(url).pathname.split("/").pop() ?? "";

/** One pass at a time: the worker and a change of settings can ask together. */
let retrying = false;

/** Changes to one feedback run one after the other, so its card is never sent twice. */
const queues = new Map<number, Promise<unknown>>();
export function inOrder<T>(id: number, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(id) ?? Promise.resolve()).then(work, work);
    const settled = run.catch(() => {});
    queues.set(id, settled);
    void settled.then(() => {
        if (queues.get(id) === settled) queues.delete(id);
    });
    return run;
}

export interface FeedbackDeps {
    repo: typeof repository;
    /** Where cards go now. Null: they wait in the database. */
    target(): Target | null;
    download: typeof downloadImages;
}

export type FeedbackService = ReturnType<typeof feedbackService>;

export function feedbackService(client: Client, deps: Partial<FeedbackDeps> = {}) {
    const { repo = repository, target = currentTarget, download = downloadImages } = deps;

    async function fetchCard(f: FeedbackRow): Promise<Message | null> {
        if (!f.card_channel_id || !f.card_message_id) return null;
        try {
            const channel = await client.channels.fetch(f.card_channel_id);
            if (!channel?.isTextBased()) return null;
            return await channel.messages.fetch({ message: f.card_message_id, force: true });
        } catch (err) {
            if (GONE.includes(codeOf(err))) return null;
            throw err;
        }
    }

    /** The images of a card, downloaded so a new card can have them: they go away with the old one. */
    async function imagesOf(card: Message): Promise<FeedbackImage[]> {
        return Promise.all(
            galleryOf(card).map(async (url) => {
                // One at a time: a gallery doesn't say the sizes, so each may take the whole limit.
                const [image] = await download([{ url, size: settings.maxImageBytes }]);
                if (!image) throw new Error("The card's images could not be copied");
                return { ...image, name: fileName(url) };
            }),
        );
    }

    /** A DM is a channel too, once it is open. */
    async function targetChannel(): Promise<string | null> {
        const to = target();
        return to?.kind === "dm" ? (await client.users.createDM(to.userId)).id : (to?.channelId ?? null);
    }

    /** False when there is nowhere to post it. */
    async function writeCard(thread: Thread): Promise<boolean> {
        const { feedback: f } = thread;
        const channelId = await targetChannel();
        const old = await fetchCard(f);
        // With nowhere to go, a card that exists is still kept up to date where it is.
        if (old && f.card_pending === "edit" && (channelId === null || f.card_channel_id === channelId)) {
            const names = galleryOf(old).map(fileName);
            await old.edit(buildCard(thread, names));
            await repo.setCard(f.id, old.channelId, old.id, f.card_revision);
            return true;
        }
        if (channelId === null) return false;
        const images = old ? await imagesOf(old) : thread.images;
        const channel = (await client.channels.fetch(channelId)) as SendableChannels | null;
        if (!channel?.isSendable()) throw new Error("The feedback channel is gone or I can't post in it");
        const post = (files: FeedbackImage[]): Promise<Message> =>
            channel.send({
                ...buildCard(
                    thread,
                    files.map((file) => file.name),
                ),
                files: files.map(({ name, data }) => ({ name, attachment: data })),
            });
        const sent = await post(images).catch((err) => {
            if (images.length === 0 || !REFUSED.includes((err as { status?: unknown } | null)?.status)) throw err;
            logger.warn(`Discord refused the images of feedback #${f.id}, so its card has none: ${messageOf(err)}`);
            return post([]);
        });
        try {
            await repo.setCard(f.id, channelId, sent.id, f.card_revision);
        } catch (err) {
            // Not saved, so the next try sends it again.
            await sent.delete().catch(() => {});
            throw err;
        }
        await old?.delete().catch(() => {});
        return true;
    }

    /** Brings the card up to date. False when it failed: the worker tries again. */
    async function syncNow(id: number): Promise<boolean> {
        try {
            const thread = await repo.getThread(id);
            return thread?.feedback.card_pending ? await writeCard(thread) : true;
        } catch (err) {
            logger.warn(`Could not update the card of feedback #${id}: ${messageOf(err)}`);
            await repo.postponeCard(id).catch(() => {});
            return false;
        }
    }

    /** Shows or removes the buttons of the newest DM, after its state changed. */
    async function refreshDm(thread: Thread | null, isNewest: boolean): Promise<void> {
        const f = thread?.feedback;
        if (!thread || !f?.dm_message_id) return;
        try {
            const dm = await client.users.createDM(f.user_id);
            await dm.messages.edit(f.dm_message_id, buildDm(thread, isNewest));
        } catch (err) {
            // The member can delete it or block the bot; the buttons check the state on click anyway.
            logger.debug(`Could not edit the DM of feedback #${f.id}: ${messageOf(err)}`);
        }
    }

    return {
        /** Saves it first, then posts the card. `lostImages`: some could not be used. */
        async submit(input: NewFeedback, uploads: Upload[]): Promise<{ lostImages: boolean } | null> {
            const id = await repo.createFeedback(input);
            if (id === null) return null;
            return inOrder(id, async () => {
                const images = await download(uploads);
                let saved = true;
                await repo.saveImages(id, images).catch((err) => {
                    saved = false;
                    logger.warn(`Could not save the images of feedback #${id}: ${messageOf(err)}`);
                });
                await syncNow(id);
                return { lostImages: !saved || images.length < uploads.length };
            });
        },

        memberReply: (id: number, userId: string, text: string) =>
            inOrder(id, async () => {
                const refusal = await repo.addMemberReply(id, userId, text);
                if (!refusal) await syncNow(id);
                return refusal;
            }),

        /** `close`: the reply is the last word, so it arrives with the conversation already closed. */
        ownerReply: (id: number, authorId: string, text: string, close = false): Promise<OwnerReplyResult> =>
            inOrder(id, async () => {
                const thread = await repo.getThread(id);
                if (!thread) return "gone";
                if (thread.feedback.status === "done") return "done";
                const reply = { id: 0, kind: "owner" as const, author_id: authorId, content: text, created_at: new Date() };
                let dmId: string;
                try {
                    const feedback = close ? { ...thread.feedback, status: "done" as const } : thread.feedback;
                    const next = { ...thread, feedback, messages: [...thread.messages, reply] };
                    dmId = (await client.users.send(thread.feedback.user_id, buildDm(next, true))).id;
                } catch (err) {
                    if (DMS_CLOSED.includes(codeOf(err))) return "dms-closed";
                    throw err;
                }
                await repo.addOwnerReply(id, authorId, text, dmId);
                if (close) await repo.setStatus(id, "done", authorId);
                await refreshDm(thread, false);
                await syncNow(id);
                return "sent";
            }),

        setStatus: (id: number, status: Status, authorId: string) =>
            inOrder(id, async () => {
                if (await repo.setStatus(id, status, authorId)) await refreshDm(await repo.getThread(id), true);
                await syncNow(id);
            }),

        /** Null when the feedback is gone, otherwise who it was about. */
        setBlocked: (id: number, blocked: boolean, byUserId: string) =>
            inOrder(id, async () => {
                const thread = await repo.getThread(id);
                if (!thread) return null;
                await repo.setBlocked(thread.feedback.user_id, blocked, byUserId);
                await repo.markCard(id);
                await syncNow(id);
                return thread.feedback.user_id;
            }),

        /** Links to the images of the card, which holds them. */
        async imageUrls(f: FeedbackRow): Promise<string[]> {
            const card = await fetchCard(f).catch(() => null);
            return card ? galleryOf(card) : [];
        },

        /** Posts everything that waits, oldest first. */
        async retryCards(): Promise<void> {
            if (retrying || !target()) return;
            retrying = true;
            try {
                for (;;) {
                    const ids = await repo.pendingCards(settings.retryBatch);
                    if (ids.length === 0) return;
                    // One failure is usually the channel: don't repeat it for every card.
                    for (const id of ids) if (!(await inOrder(id, () => syncNow(id)))) return;
                }
            } finally {
                retrying = false;
            }
        },
    };
}
