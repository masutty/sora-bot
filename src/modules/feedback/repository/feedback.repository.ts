import type { PoolClient } from "pg";
import { query, transaction } from "@/database/connection";
import { settings } from "../settings";
import type { FeedbackImage, FeedbackRow, FeedbackType, ListFilter, MessageRow, NewFeedback, Status, Thread } from "../types";

const COLUMNS = `f.id, f.user_id, f.username, f.guild_name, f.type, f.content, f.error_id, f.version, f.status, f.awaiting,
    f.dm_message_id, f.card_channel_id, f.card_message_id, f.card_pending, f.card_revision, f.created_at,
    EXISTS (SELECT 1 FROM fb_users u WHERE u.user_id = f.user_id AND u.blocked_at IS NOT NULL) AS blocked`;

/** Keeps a "post" that is still due. */
const CARD_CHANGED = `card_pending = COALESCE(card_pending, 'edit'), pending_since = NOW(), card_revision = card_revision + 1`;

/** Why a member can't send now, or null. */
export type SendRefusal = { kind: "blocked" } | { kind: "wait"; until: Date };

export async function sendRefusal(userId: string): Promise<SendRefusal | null> {
    const { rows } = await query<{ blocked: boolean; until: Date | null }>(
        `SELECT blocked_at IS NOT NULL AS blocked,
                NULLIF(GREATEST(
                    CASE WHEN last_sent_at > NOW() - make_interval(mins => $2) THEN last_sent_at + make_interval(mins => $2) END,
                    CASE WHEN day_count >= $3 AND day_start > NOW() - INTERVAL '1 day' THEN day_start + INTERVAL '1 day' END
                ), NULL) AS until
         FROM fb_users WHERE user_id = $1`,
        [userId, settings.cooldownMinutes, settings.maxPerDay],
    );
    const row = rows[0];
    if (!row) return null;
    if (row.blocked) return { kind: "blocked" };
    return row.until ? { kind: "wait", until: row.until } : null;
}

/** Saves the feedback, or returns null when the member is blocked or over a limit: two forms sent together count once. */
export async function createFeedback(f: NewFeedback): Promise<number | null> {
    return transaction(async (db) => {
        const claim = await db.query(
            `INSERT INTO fb_users AS u (user_id, last_sent_at, day_start, day_count) VALUES ($1, NOW(), NOW(), 1)
             ON CONFLICT (user_id) DO UPDATE SET
                 last_sent_at = NOW(),
                 day_start = CASE WHEN u.day_start > NOW() - INTERVAL '1 day' THEN u.day_start ELSE NOW() END,
                 day_count = CASE WHEN u.day_start > NOW() - INTERVAL '1 day' THEN u.day_count + 1 ELSE 1 END
             WHERE u.blocked_at IS NULL
               AND (u.last_sent_at IS NULL OR u.last_sent_at <= NOW() - make_interval(mins => $2))
               AND (u.day_start IS NULL OR u.day_start <= NOW() - INTERVAL '1 day' OR u.day_count < $3)
             RETURNING u.user_id`,
            [f.userId, settings.cooldownMinutes, settings.maxPerDay],
        );
        if (claim.rows.length === 0) return null;
        const { rows } = await db.query<{ id: number }>(
            `INSERT INTO fb_feedback (user_id, username, guild_id, guild_name, type, content, error_id, version)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
            [f.userId, f.username, f.guildId, f.guildName, f.type, f.content, f.errorId, f.version],
        );
        return (rows[0] as { id: number }).id;
    });
}

export async function saveImages(id: number, images: FeedbackImage[]): Promise<void> {
    for (const [position, { name, data }] of images.entries()) {
        await query(`INSERT INTO fb_images (feedback_id, position, name, data) VALUES ($1, $2, $3, $4)`, [id, position, name, data]);
    }
}

export async function getThread(id: number): Promise<Thread | null> {
    const [feedback, messages, images] = await Promise.all([
        query<FeedbackRow>(`SELECT ${COLUMNS} FROM fb_feedback f WHERE f.id = $1`, [id]),
        query<MessageRow>(`SELECT id, kind, author_id, content, created_at FROM fb_messages WHERE feedback_id = $1 ORDER BY id`, [id]),
        query<FeedbackImage & { [column: string]: unknown }>(`SELECT name, data FROM fb_images WHERE feedback_id = $1 ORDER BY position`, [
            id,
        ]),
    ]);
    const row = feedback.rows[0];
    return row ? { feedback: row, messages: messages.rows, images: images.rows } : null;
}

const addMessage = (db: PoolClient, id: number, kind: MessageRow["kind"], authorId: string, content: string | null) =>
    db.query(`INSERT INTO fb_messages (feedback_id, kind, author_id, content) VALUES ($1, $2, $3, $4)`, [id, kind, authorId, content]);

export type ReplyRefusal = "gone" | "blocked" | "done" | "limit" | "wait";

/** Adds a member's reply, or says why not. The lock makes replies sent together count one by one. */
export async function addMemberReply(id: number, userId: string, text: string): Promise<ReplyRefusal | null> {
    return transaction(async (db) => {
        const { rows } = await db.query<FeedbackRow>(`SELECT ${COLUMNS} FROM fb_feedback f WHERE f.id = $1 FOR UPDATE OF f`, [id]);
        const feedback = rows[0];
        if (feedback?.user_id !== userId) return "gone";
        if (feedback.blocked) return "blocked";
        if (feedback.status === "done") return "done";
        const recent = await db.query<{ in_a_row: number; too_soon: boolean | null }>(
            `SELECT COUNT(*)::int AS in_a_row, MAX(created_at) > clock_timestamp() - make_interval(secs => $2) AS too_soon
             FROM fb_messages
             WHERE feedback_id = $1 AND kind = 'member'
               AND id > COALESCE((SELECT MAX(id) FROM fb_messages WHERE feedback_id = $1 AND kind = 'owner'), 0)`,
            [id, settings.replyCooldownSeconds],
        );
        if ((recent.rows[0]?.in_a_row ?? 0) >= settings.maxRepliesInARow) return "limit";
        if (recent.rows[0]?.too_soon) return "wait";
        await addMessage(db, id, "member", userId, text);
        await db.query(
            `UPDATE fb_feedback SET awaiting = 'owner', card_pending = 'post', pending_since = NOW(), card_revision = card_revision + 1 WHERE id = $1`,
            [id],
        );
        return null;
    });
}

export async function addOwnerReply(id: number, authorId: string, text: string, dmMessageId: string): Promise<void> {
    await transaction(async (db) => {
        await addMessage(db, id, "owner", authorId, text);
        await db.query(`UPDATE fb_feedback SET awaiting = 'member', dm_message_id = $2, ${CARD_CHANGED} WHERE id = $1`, [id, dmMessageId]);
    });
}

/** False when it already had that status, so a double click adds one event. */
export async function setStatus(id: number, status: Status, authorId: string): Promise<boolean> {
    return transaction(async (db) => {
        const { rowCount } = await db.query(`UPDATE fb_feedback SET status = $2, ${CARD_CHANGED} WHERE id = $1 AND status <> $2`, [
            id,
            status,
        ]);
        if (!rowCount) return false;
        await addMessage(db, id, status, authorId, null);
        return true;
    });
}

export async function setBlocked(userId: string, blocked: boolean, byUserId: string): Promise<void> {
    await query(
        `INSERT INTO fb_users (user_id, blocked_at, blocked_by) VALUES ($1, CASE WHEN $2 THEN NOW() END, $3)
         ON CONFLICT (user_id) DO UPDATE SET blocked_at = EXCLUDED.blocked_at, blocked_by = EXCLUDED.blocked_by`,
        [userId, blocked, byUserId],
    );
}

/** Asks for an edit of the card. */
export async function markCard(id: number): Promise<void> {
    await query(`UPDATE fb_feedback SET ${CARD_CHANGED} WHERE id = $1`, [id]);
}

/** The card is up to date, unless something changed after `revision` was read. */
export async function setCard(id: number, channelId: string, messageId: string, revision: number): Promise<void> {
    await query(
        `WITH card AS (
             UPDATE fb_feedback SET card_channel_id = $2, card_message_id = $3,
                 card_pending = CASE WHEN card_revision = $4 THEN NULL ELSE card_pending END
             WHERE id = $1
         )
         DELETE FROM fb_images WHERE feedback_id = $1`,
        [id, channelId, messageId, revision],
    );
}

/** Puts a card that failed again behind the others. */
export async function postponeCard(id: number): Promise<void> {
    await query(`UPDATE fb_feedback SET pending_since = NOW() WHERE id = $1`, [id]);
}

/** Cards that failed a while ago. The delay leaves a feedback that is still being saved alone. */
export async function pendingCards(limit: number): Promise<number[]> {
    const { rows } = await query<{ id: number }>(
        `SELECT id FROM fb_feedback WHERE card_pending IS NOT NULL AND pending_since < NOW() - INTERVAL '1 minute' ORDER BY pending_since LIMIT $1`,
        [limit],
    );
    return rows.map((row) => row.id);
}

const FILTERS: Record<ListFilter, string> = {
    you: "f.status = 'open' AND f.awaiting = 'owner'",
    them: "f.status = 'open' AND f.awaiting = 'member'",
    done: "f.status = 'done'",
    all: "TRUE",
};

export async function countFeedback(type: FeedbackType | null): Promise<Record<ListFilter, number>> {
    const { rows } = await query<Record<ListFilter, number>>(
        `SELECT ${Object.entries(FILTERS)
            .map(([key, where]) => `COUNT(*) FILTER (WHERE ${where})::int AS "${key}"`)
            .join(", ")}
         FROM fb_feedback f WHERE $1::text IS NULL OR f.type = $1`,
        [type],
    );
    return rows[0] as Record<ListFilter, number>;
}

export async function listFeedback(filter: ListFilter, type: FeedbackType | null, page: number): Promise<FeedbackRow[]> {
    const { rows } = await query<FeedbackRow>(
        `SELECT ${COLUMNS} FROM fb_feedback f WHERE ${FILTERS[filter]} AND ($1::text IS NULL OR f.type = $1)
         ORDER BY f.id DESC LIMIT $2 OFFSET $3`,
        [type, settings.listPerPage, page * settings.listPerPage],
    );
    return rows;
}
