export const TICKETS_SCHEMA = `
CREATE TABLE IF NOT EXISTS tk_guilds (
    guild_id            VARCHAR(20) PRIMARY KEY,
    default_category_id VARCHAR(20),
    log_channel_id      VARCHAR(20),
    admin_role_ids      TEXT[] NOT NULL DEFAULT '{}',
    staff_role_ids      TEXT[] NOT NULL DEFAULT '{}',
    max_open_per_user   INT NOT NULL DEFAULT 1,
    author_can_close    BOOLEAN NOT NULL DEFAULT TRUE,
    author_perms        JSONB NOT NULL DEFAULT '{}',
    log_events          TEXT[] NOT NULL DEFAULT '{open,claim,unclaim,takeover,members,transfer,close}',
    dm_transcript       BOOLEAN NOT NULL DEFAULT FALSE,
    next_number         INT NOT NULL DEFAULT 1,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tk_types (
    id               SERIAL PRIMARY KEY,
    guild_id         VARCHAR(20) NOT NULL,
    position         INT NOT NULL,
    name             VARCHAR(80) NOT NULL,
    emoji            VARCHAR(64),
    description      VARCHAR(100),
    color            INT,
    enabled          BOOLEAN NOT NULL DEFAULT TRUE,
    staff_role_ids   TEXT[] NOT NULL DEFAULT '{}',
    category_id      VARCHAR(20),
    author_perms     JSONB,
    questions        JSONB NOT NULL DEFAULT '[]',
    welcome_message  TEXT,
    mention_mode     VARCHAR(10) NOT NULL DEFAULT 'staff' CHECK (mention_mode IN ('staff', 'none', 'roles')),
    mention_role_ids TEXT[] NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS tk_types_guild_idx ON tk_types (guild_id, position);

CREATE TABLE IF NOT EXISTS tk_panels (
    id            SERIAL PRIMARY KEY,
    guild_id      VARCHAR(20) NOT NULL,
    name          VARCHAR(100) NOT NULL,
    layout        VARCHAR(12) NOT NULL DEFAULT 'classic' CHECK (layout IN ('classic', 'inline', 'select', 'single', 'grouped', 'compact')),
    title         VARCHAR(256),
    body          TEXT,
    banner_url    VARCHAR(512),
    thumbnail_url VARCHAR(512),
    color         INT,
    footer        VARCHAR(256),
    dividers      BOOLEAN NOT NULL DEFAULT FALSE,
    groups        JSONB NOT NULL DEFAULT '[]',
    channel_id    VARCHAR(20),
    message_id    VARCHAR(20),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS tk_panels_guild_idx ON tk_panels (guild_id);

CREATE TABLE IF NOT EXISTS tk_panel_entries (
    panel_id  INT NOT NULL REFERENCES tk_panels(id) ON DELETE CASCADE,
    type_id   INT NOT NULL REFERENCES tk_types(id) ON DELETE CASCADE,
    position  INT NOT NULL,
    label     VARCHAR(80),
    emoji     VARCHAR(64),
    style     VARCHAR(10) CHECK (style IN ('primary', 'secondary', 'success', 'danger')),
    group_key VARCHAR(40),
    PRIMARY KEY (panel_id, type_id)
);

CREATE TABLE IF NOT EXISTS tk_tickets (
    id                 SERIAL PRIMARY KEY,
    guild_id           VARCHAR(20) NOT NULL,
    number             INT NOT NULL,
    channel_id         VARCHAR(20) UNIQUE,
    type_id            INT REFERENCES tk_types(id) ON DELETE SET NULL,
    type_name          VARCHAR(80) NOT NULL,
    author_id          VARCHAR(20) NOT NULL,
    status             VARCHAR(8) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    claimed_by         VARCHAR(20),
    priority           VARCHAR(8) NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
    answers            JSONB NOT NULL DEFAULT '[]',
    control_message_id VARCHAR(20),
    opened_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at          TIMESTAMPTZ,
    closed_by          VARCHAR(20),
    close_reason       TEXT,
    UNIQUE (guild_id, number)
);

CREATE INDEX IF NOT EXISTS tk_tickets_author_idx ON tk_tickets (guild_id, author_id, status);

CREATE TABLE IF NOT EXISTS tk_ticket_events (
    id        SERIAL PRIMARY KEY,
    ticket_id INT NOT NULL REFERENCES tk_tickets(id) ON DELETE CASCADE,
    kind      VARCHAR(12) NOT NULL CHECK (kind IN ('open', 'claim', 'unclaim', 'takeover', 'add', 'remove', 'transfer', 'priority', 'close')),
    actor_id  VARCHAR(20),
    target_id VARCHAR(20),
    data      JSONB,
    at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS tk_ticket_events_ticket_idx ON tk_ticket_events (ticket_id);
`;

/** When somebody started closing the ticket, see `beginClose`. */
export const TICKETS_CLOSING = `
ALTER TABLE tk_tickets ADD COLUMN IF NOT EXISTS closing_at TIMESTAMPTZ;
`;

/** The components of the panel's message as JSON, as they were last posted. TEXT, so it compares as it was written. */
export const PANELS_POSTED = `
ALTER TABLE tk_panels ADD COLUMN IF NOT EXISTS posted_message TEXT;
`;

/** Whether members confirm before a ticket of the type opens. On for the types that exist already, too. */
export const TYPES_CONFIRM = `
ALTER TABLE tk_types ADD COLUMN IF NOT EXISTS confirm_open BOOLEAN NOT NULL DEFAULT TRUE;
`;
