export const TIME_SCHEMA = `
CREATE TABLE IF NOT EXISTS tm_preferences (
    user_id    VARCHAR(20) PRIMARY KEY,
    zone       VARCHAR(60),
    date_order VARCHAR(2) NOT NULL,
    formats    VARCHAR(7) NOT NULL
);

CREATE TABLE IF NOT EXISTS tm_reminders (
    id          SERIAL PRIMARY KEY,
    user_id     VARCHAR(20) NOT NULL,
    content     TEXT NOT NULL,
    link        VARCHAR(120),
    remind_at   TIMESTAMPTZ NOT NULL,
    next_try_at TIMESTAMPTZ NOT NULL,
    attempts    INT NOT NULL DEFAULT 0,
    sent_at     TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS tm_reminders_due_idx ON tm_reminders (next_try_at) WHERE sent_at IS NULL;
CREATE INDEX IF NOT EXISTS tm_reminders_user_idx ON tm_reminders (user_id, remind_at) WHERE sent_at IS NULL;
`;
