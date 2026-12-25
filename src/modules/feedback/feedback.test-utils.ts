/** TEST-ONLY: rows and a Discord client that keeps its messages in memory. */
import type { BotClient } from "@/core/bot-client";
import type * as repository from "./repository/feedback.repository";
import type { FeedbackDeps } from "./services/feedback.service";
import type { FeedbackRow, MessageRow, Thread } from "./types";

export const CHANNEL = "100000000000000001";

export const row = (over: Partial<FeedbackRow> = {}): FeedbackRow => ({
    id: 12,
    user_id: "u1",
    username: "joao",
    guild_name: "Server",
    type: "Bug",
    content: "it broke",
    error_id: null,
    version: "v1",
    status: "open",
    awaiting: "owner",
    dm_message_id: null,
    card_channel_id: null,
    card_message_id: null,
    card_pending: "post",
    card_revision: 1,
    created_at: new Date(0),
    blocked: false,
    ...over,
});

export const message = (kind: MessageRow["kind"], content: string | null = null): MessageRow => ({
    id: 1,
    kind,
    author_id: kind === "member" ? "u1" : "owner",
    content,
    created_at: new Date(0),
});

export const thread = (over: Partial<FeedbackRow> = {}, messages: MessageRow[] = []): Thread => ({
    feedback: row(over),
    messages,
    images: [],
});

type Json = {
    type?: number;
    content?: string;
    custom_id?: string;
    label?: string;
    disabled?: boolean;
    items?: { media: { url: string } }[];
};

/** Every component of a payload, depth-first. */
export function flatten(payload: unknown): Json[] {
    const visit = (node: unknown): Json[] => {
        const json = (
            typeof (node as { toJSON?: unknown }).toJSON === "function" ? (node as { toJSON(): unknown }).toJSON() : node
        ) as Json & {
            components?: unknown[];
            accessory?: unknown;
        };
        return [json, ...(json.components ?? []).flatMap(visit), ...(json.accessory ? visit(json.accessory) : [])];
    };
    return (payload as { components: unknown[] }).components.flatMap(visit);
}
export const textOf = (payload: unknown) =>
    flatten(payload)
        .map((c) => c.content ?? "")
        .filter(Boolean)
        .join("\n");
export const labels = (payload: unknown) =>
    flatten(payload)
        .filter((c) => c.custom_id && c.label)
        .map((c) => (c.disabled ? `(${c.label})` : c.label));

export const apiError = (code: number) => Object.assign(new Error(`discord ${code}`), { code });

/** `fail`: thrown by that call, e.g. `{ dm: apiError(50007) }`. */
export function fakeDiscord(fail: { dm?: Error; send?: Error; edit?: Error; files?: Error } = {}) {
    const log: string[] = [];
    const messages = new Map<string, unknown>();
    const dms: unknown[] = [];
    let next = 0;
    const sent = (id: string) => ({
        id,
        channelId: CHANNEL,
        get components() {
            const { components } = messages.get(id) as { components: { toJSON(): unknown }[] };
            const cdn = (json: string) => JSON.parse(json.replaceAll("attachment://", "https://cdn.test/a/"));
            return components.map((c) => ({ toJSON: () => cdn(JSON.stringify(c)) }));
        },
        edit: async (payload: unknown) => {
            if (fail.edit) throw fail.edit;
            log.push(`edit ${id}`);
            messages.set(id, payload);
        },
        delete: async () => {
            log.push(`delete ${id}`);
            messages.delete(id);
        },
    });
    const channel = {
        isTextBased: () => true,
        isSendable: () => true,
        send: async (payload: unknown) => {
            if (fail.send) throw fail.send;
            if (fail.files && (payload as { files: unknown[] }).files.length > 0) throw fail.files;
            const id = `m${++next}`;
            log.push(`send ${id}`);
            messages.set(id, payload);
            return sent(id);
        },
        messages: {
            fetch: async ({ message: id }: { message: string }) => {
                if (!messages.has(id)) throw apiError(10008);
                return sent(id);
            },
        },
    };
    const client = {
        channels: { fetch: async () => channel },
        guilds: { cache: new Map() },
        users: {
            send: async (_id: string, payload: unknown) => {
                if (fail.dm) throw fail.dm;
                dms.push(payload);
                return { id: `d${dms.length}` };
            },
            createDM: async (id: string) => ({
                id: `dm-${id}`,
                messages: {
                    edit: async (id: string, payload: unknown) => {
                        log.push(`edit-dm ${id} [${labels(payload)}]`);
                    },
                },
            }),
        },
    } as unknown as BotClient;
    return { client, log, messages, dms, fail };
}

/** A repository with one feedback in memory. */
export function fakeRepo(start: Thread) {
    const state = start;
    const f = state.feedback;
    const changed = (pending: "post" | "edit") => {
        f.card_pending = f.card_pending === "post" ? "post" : pending;
        f.card_revision++;
    };
    const repo = {
        createFeedback: async () => f.id,
        saveImages: async (_id: number, images: Thread["images"]) => void Object.assign(state, { images }),
        getThread: async (id: number) => (id === f.id ? { ...structuredClone(state), images: state.images } : null),
        addMemberReply: async (_id: number, _user: string, text: string) => {
            state.messages.push(message("member", text));
            f.awaiting = "owner";
            changed("post");
            return null;
        },
        addOwnerReply: async (_id: number, _by: string, text: string, dm: string) => {
            state.messages.push(message("owner", text));
            Object.assign(f, { awaiting: "member", dm_message_id: dm });
            changed("edit");
        },
        setStatus: async (_id: number, status: "open" | "done") => {
            if (f.status === status) return false;
            f.status = status;
            state.messages.push(message(status));
            changed("edit");
            return true;
        },
        setBlocked: async (_user: string, blocked: boolean) => void Object.assign(f, { blocked }),
        markCard: async () => changed("edit"),
        setCard: async (_id: number, channelId: string, messageId: string, revision: number) => {
            Object.assign(f, { card_channel_id: channelId, card_message_id: messageId });
            if (revision === f.card_revision) f.card_pending = null;
            state.images = [];
        },
        postponeCard: async () => {},
        pendingCards: async () => (f.card_pending ? [f.id] : []),
        sendRefusal: async () => null,
    };
    const deps: Partial<FeedbackDeps> = {
        repo: repo as unknown as typeof repository,
        target: () => ({ kind: "channel", channelId: CHANNEL }),
        download: async (uploads) => uploads.map((_, i) => ({ name: `screenshot${i + 1}.png`, data: Buffer.from("x") })),
    };
    return { state, repo, deps };
}
