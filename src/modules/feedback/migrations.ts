export const FEEDBACK_SCHEMA = `
-- One row: the owner's choices in /bot feedback.
CREATE TABLE IF NOT EXISTS fb_settings (
    id         BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    enabled    BOOLEAN NOT NULL,
    dm_owner   BOOLEAN NOT NULL,
    channel_id VARCHAR(20)
);

CREATE TABLE IF NOT EXISTS fb_users (
    user_id      VARCHAR(20) PRIMARY KEY,
    last_sent_at TIMESTAMPTZ,
    day_start    TIMESTAMPTZ,
    day_count    INT NOT NULL DEFAULT 0,
    blocked_at   TIMESTAMPTZ,
    blocked_by   VARCHAR(20)
);

CREATE TABLE IF NOT EXISTS fb_feedback (
    id              SERIAL PRIMARY KEY,
    user_id         VARCHAR(20) NOT NULL,
    username        VARCHAR(40) NOT NULL,
    guild_id        VARCHAR(20),
    guild_name      VARCHAR(100),
    type            VARCHAR(10) NOT NULL,
    content         TEXT NOT NULL,
    error_id        VARCHAR(8),
    version         VARCHAR(60) NOT NULL,
    status          VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    awaiting        VARCHAR(10) NOT NULL DEFAULT 'owner' CHECK (awaiting IN ('owner', 'member')),
    dm_message_id   VARCHAR(20),
    card_channel_id VARCHAR(20),
    card_message_id VARCHAR(20),
    card_pending    VARCHAR(10) DEFAULT 'post' CHECK (card_pending IN ('post', 'edit')),
    pending_since   TIMESTAMPTZ DEFAULT NOW(),
    card_revision   INT NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS fb_feedback_list_idx ON fb_feedback (status, awaiting, id DESC);
CREATE INDEX IF NOT EXISTS fb_feedback_pending_idx ON fb_feedback (pending_since) WHERE card_pending IS NOT NULL;

CREATE TABLE IF NOT EXISTS fb_messages (
    id          SERIAL PRIMARY KEY,
    feedback_id INT NOT NULL REFERENCES fb_feedback(id) ON DELETE CASCADE,
    kind        VARCHAR(10) NOT NULL CHECK (kind IN ('owner', 'member', 'done', 'open')),
    author_id   VARCHAR(20) NOT NULL,
    content     TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS fb_messages_feedback_idx ON fb_messages (feedback_id, id);

-- Only until the card is posted: from then on the card holds them.
CREATE TABLE IF NOT EXISTS fb_images (
    feedback_id INT NOT NULL REFERENCES fb_feedback(id) ON DELETE CASCADE,
    position    SMALLINT NOT NULL,
    name        VARCHAR(20) NOT NULL,
    data        BYTEA NOT NULL,
    PRIMARY KEY (feedback_id, position)
);
`;
