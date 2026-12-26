/**
 * Reminders are private: everything a person can trigger takes their user id and filters by it here,
 * in the SQL. An id alone, which comes from a button, never reads or changes a reminder.
 */
import type { PoolClient } from "pg";
import { query, transaction } from "@/database/connection";
import { settings } from "../settings";
import type { ReminderRow } from "../types";

const COLUMNS = "id, user_id, content, link, remind_at, created_at, attempts";

/** One change at a time per person, so two at once can't pass the limit together. */
const locked = <T>(userId: string, fn: (db: PoolClient) => Promise<T>) =>
    transaction(async (db) => {
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended('tm_reminders:' || $1, 0))", [userId]);
        return fn(db);
    });

async function isFull(db: PoolClient, userId: string): Promise<boolean> {
    const { rows } = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM tm_reminders WHERE user_id = $1 AND sent_at IS NULL", [
        userId,
    ]);
    return (rows[0]?.n ?? 0) >= settings.maxReminders;
}

export interface NewReminder {
    userId: string;
    content: string;
    link: string | null;
    at: Date;
}

/** Null when the person is at the limit. */
export const addReminder = ({ userId, content, link, at }: NewReminder): Promise<number | null> =>
    locked(userId, async (db) => {
        if (await isFull(db, userId)) return null;
        const { rows } = await db.query<{ id: number }>(
            `INSERT INTO tm_reminders (user_id, content, link, remind_at, next_try_at) VALUES ($1, $2, $3, $4, $4) RETURNING id`,
            [userId, content, link, at],
        );
        return rows[0]?.id ?? null;
    });

/** The ones still to come, next one first. */
export async function listReminders(userId: string): Promise<ReminderRow[]> {
    const { rows } = await query<ReminderRow>(
        `SELECT ${COLUMNS} FROM tm_reminders WHERE user_id = $1 AND sent_at IS NULL ORDER BY remind_at, id`,
        [userId],
    );
    return rows;
}

export async function cancelReminder(id: number, userId: string): Promise<boolean> {
    const { rowCount } = await query("DELETE FROM tm_reminders WHERE id = $1 AND user_id = $2 AND sent_at IS NULL", [id, userId]);
    return rowCount === 1;
}

/**
 * Sets a reminder that already arrived again. `attempts` counts as arrived too: the click can come
 * before `markSent`. A second click finds neither, so it works once.
 */
export const snoozeReminder = (id: number, userId: string, seconds: number): Promise<ReminderRow | "gone" | "full"> =>
    locked(userId, async (db) => {
        if (await isFull(db, userId)) return "full";
        const { rows } = await db.query<ReminderRow>(
            `UPDATE tm_reminders
             SET remind_at = NOW() + make_interval(secs => $3), next_try_at = NOW() + make_interval(secs => $3), attempts = 0, sent_at = NULL
             WHERE id = $1 AND user_id = $2 AND (sent_at IS NOT NULL OR attempts > 0)
             RETURNING ${COLUMNS}`,
            [id, userId, seconds],
        );
        return rows[0] ?? "gone";
    });

// ─── Delivery: only the worker uses these ─────────────────────────────────────

/**
 * Takes the due ones and books their next try, 1 minute later and then longer. If the bot stops before
 * `markSent`, that try sends them, so a reminder can come twice but is never lost.
 */
export async function claimDue(limit: number): Promise<ReminderRow[]> {
    const { rows } = await query<ReminderRow>(
        `UPDATE tm_reminders
         SET attempts = attempts + 1, next_try_at = NOW() + make_interval(mins => LEAST(POWER(2, LEAST(attempts, 6))::int, 60))
         WHERE id IN (
             SELECT id FROM tm_reminders WHERE sent_at IS NULL AND next_try_at <= NOW()
             ORDER BY next_try_at LIMIT $1 FOR UPDATE SKIP LOCKED
         )
         RETURNING ${COLUMNS}`,
        [limit],
    );
    return rows;
}

/** Not if the person already set it again: then its time is ahead. */
export async function markSent(id: number): Promise<void> {
    await query("UPDATE tm_reminders SET sent_at = NOW() WHERE id = $1 AND remind_at <= NOW()", [id]);
}

/** Sent ones that are old, and the ones nobody could be reached for. */
export async function purgeReminders(): Promise<void> {
    await query(
        `DELETE FROM tm_reminders
         WHERE sent_at < NOW() - make_interval(days => $1) OR (sent_at IS NULL AND attempts > 0 AND remind_at < NOW() - make_interval(hours => $2))`,
        [settings.keepSentDays, settings.giveUpHours],
    );
}
