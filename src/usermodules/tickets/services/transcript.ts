import type { TicketRow } from "../types";

export interface TranscriptAttachment {
    id: string;
    name: string;
    url: string;
    size: number;
}

export interface TranscriptEmbed {
    title: string | null;
    description: string | null;
}

export interface TranscriptMessage {
    id: string;
    authorId: string;
    authorName: string;
    avatarUrl: string | null;
    createdAt: Date;
    content: string;
    attachments: TranscriptAttachment[];
    embeds: TranscriptEmbed[];
}

/** An attachment re-uploaded with the close log; the transcript names its file and says it is in the log message. */
export interface SavedAttachment {
    id: string;
    fileName: string;
}

export interface TranscriptInput {
    ticket: Pick<TicketRow, "number" | "type_name" | "author_id" | "opened_at" | "closed_at">;
    serverName: string;
    authorName: string;
    messages: readonly TranscriptMessage[];
    /** Older messages exist that are not in `messages`. */
    cut?: boolean;
    /** The messages' share of the page: past it, the oldest are left out. */
    maxBytes?: number;
    saved: readonly SavedAttachment[];
    /** The page is read without the log message (a DM): attachments link their original URL and are not marked "not saved". */
    linkOriginals?: boolean;
}

export function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** A name safe inside an `attachment://` URL: letters, digits, dot, dash and underscore only. */
export function safeFileName(name: string): string {
    const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "");
    return cleaned.slice(-80) || "file";
}

/**
 * Picks the attachments to re-upload, in message order. One that would push the total past `maxBytes` is skipped
 * (a later, smaller one may still fit); at most `maxFiles` are picked.
 */
export function planAttachments(
    messages: readonly TranscriptMessage[],
    limits: { maxBytes: number; maxFiles: number },
): TranscriptAttachment[] {
    const picked: TranscriptAttachment[] = [];
    let total = 0;
    for (const attachment of messages.flatMap((m) => m.attachments)) {
        if (picked.length >= limits.maxFiles) break;
        if (total + attachment.size > limits.maxBytes) continue;
        picked.push(attachment);
        total += attachment.size;
    }
    return picked;
}

const readableDate = (date: Date) => `${date.toISOString().slice(0, 19).replace("T", " ")} UTC`;

const time = (date: Date) => `<time datetime="${date.toISOString()}">${readableDate(date)}</time>`;

const isHttps = (url: string) => /^https:\/\//i.test(url);

const multiline = (text: string) => escapeHtml(text).replace(/\r?\n/g, "<br>");

const STYLE = `body{font-family:system-ui,sans-serif;background:#313338;color:#dbdee1;margin:0;padding:24px}
header{border-bottom:1px solid #4e5058;margin-bottom:16px;padding-bottom:12px}h1{font-size:20px;margin:0 0 8px}
.meta{color:#949ba4;font-size:14px;margin:2px 0}.msg{display:flex;gap:12px;padding:6px 0}
.avatar{width:40px;height:40px;border-radius:50%;background:#4e5058;flex:none}.name{font-weight:600;color:#fff}
.id,.when{color:#949ba4;font-size:12px;margin-left:6px}.body{margin-top:2px;line-height:1.4;word-break:break-word}
.embed{border-left:4px solid #4e5058;padding:4px 8px;margin-top:4px}.att{margin-top:4px;font-size:14px}a{color:#00a8fc}`;

function renderAttachment(attachment: TranscriptAttachment, saved: ReadonlyMap<string, string>, linkOriginals: boolean): string {
    const name = escapeHtml(attachment.name);
    const fileName = saved.get(attachment.id);
    if (fileName) return `<div class="att">${name} (saved in the log message as ${escapeHtml(fileName)})</div>`;
    const link = isHttps(attachment.url) ? `<a href="${escapeHtml(attachment.url)}">${name}</a>` : name;
    return `<div class="att">${link}${linkOriginals ? "" : " (not saved)"}</div>`;
}

function renderMessage(message: TranscriptMessage, saved: ReadonlyMap<string, string>, linkOriginals: boolean): string {
    const avatar =
        message.avatarUrl && isHttps(message.avatarUrl)
            ? `<img class="avatar" src="${escapeHtml(message.avatarUrl)}" alt="">`
            : `<div class="avatar"></div>`;
    const parts = [
        `<div class="head"><span class="name">${escapeHtml(message.authorName)}</span><span class="id">${escapeHtml(message.authorId)}</span><span class="when">${time(message.createdAt)}</span></div>`,
    ];
    if (message.content) parts.push(`<div class="body">${multiline(message.content)}</div>`);
    for (const attachment of message.attachments) parts.push(renderAttachment(attachment, saved, linkOriginals));
    for (const embed of message.embeds) {
        if (!embed.title && !embed.description) continue;
        const title = embed.title ? `<strong>${escapeHtml(embed.title)}</strong>` : "";
        const description = embed.description ? `<div>${multiline(embed.description)}</div>` : "";
        parts.push(`<div class="embed">${title}${description}</div>`);
    }
    return `<div class="msg">${avatar}<div>${parts.join("")}</div></div>`;
}

/** The self-contained HTML transcript of a ticket. Every user text is escaped. Pure. */
export function buildTranscriptHtml(input: TranscriptInput): string {
    const { ticket } = input;
    const saved = new Map(input.saved.map((s) => [s.id, s.fileName]));
    const meta = [
        ["Server", escapeHtml(input.serverName)],
        ["Type", escapeHtml(ticket.type_name)],
        ["Author", `${escapeHtml(input.authorName)} (${escapeHtml(ticket.author_id)})`],
        ["Opened", time(ticket.opened_at)],
        ...(ticket.closed_at ? [["Closed", time(ticket.closed_at)]] : []),
    ];
    // From the newest back, so what doesn't fit is the oldest.
    const rows: string[] = [];
    let bytes = 0;
    for (const message of [...input.messages].reverse()) {
        const row = renderMessage(message, saved, input.linkOriginals ?? false);
        bytes += Buffer.byteLength(row) + 1;
        if (bytes > (input.maxBytes ?? Number.POSITIVE_INFINITY)) break;
        rows.push(row);
    }
    const kept = rows.length;
    const body = rows.reverse().join("\n");
    const cutLine =
        input.cut || kept < input.messages.length
            ? `<div class="meta">This ticket was too long to save whole. Only its newest messages are here: ${kept.toLocaleString("en-US")}.</div>`
            : "";
    const header = meta.map(([label, value]) => `<div class="meta">${label}: ${value}</div>`).join("") + cutLine;
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Ticket #${ticket.number}</title><style>${STYLE}</style></head>
<body><header><h1>Ticket #${ticket.number}</h1>${header}</header>
${body}
</body></html>
`;
}

/** Text of every text display in a Components V2 message, so the ticket control message shows in the transcript. */
export function extractComponentText(components: readonly unknown[]): string {
    const out: string[] = [];
    const walk = (node: unknown): void => {
        if (!node || typeof node !== "object") return;
        const item = node as { type?: number; content?: unknown; components?: unknown; accessory?: unknown };
        if (item.type === 10 && typeof item.content === "string") out.push(item.content);
        if (Array.isArray(item.components)) item.components.forEach(walk);
        if (item.accessory) walk(item.accessory);
    };
    components.forEach(walk);
    return out.join("\n");
}
