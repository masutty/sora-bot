export const TEMPVC_SCHEMA = `
CREATE TABLE IF NOT EXISTS tc_guilds (
    guild_id         VARCHAR(20) PRIMARY KEY,
    member_limit     INT DEFAULT 1,
    server_limit     INT DEFAULT 20,
    empty_delay_s    INT NOT NULL DEFAULT 0,
    name_mode        VARCHAR(10) NOT NULL DEFAULT 'members' CHECK (name_mode IN ('members', 'server')),
    name_template    TEXT NOT NULL DEFAULT '{user_display}''s channel',
    alert_channel_id VARCHAR(20),
    flags            JSONB NOT NULL DEFAULT '{}'
);
ALTER TABLE tc_guilds ADD COLUMN IF NOT EXISTS owner_perms TEXT[] NOT NULL DEFAULT '{MoveMembers,SetVoiceChannelStatus}';

CREATE TABLE IF NOT EXISTS tc_generators (
    channel_id VARCHAR(20) PRIMARY KEY,
    guild_id   VARCHAR(20) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

/* Open temporary channels. owner_id can change; creator_id never does (antispam counts the creator). */
CREATE TABLE IF NOT EXISTS tc_channels (
    channel_id VARCHAR(20) PRIMARY KEY,
    guild_id   VARCHAR(20) NOT NULL,
    owner_id   VARCHAR(20) NOT NULL,
    creator_id VARCHAR(20) NOT NULL,
    number     INT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tc_names (
    guild_id   VARCHAR(20) NOT NULL,
    user_id    VARCHAR(20) NOT NULL,
    name       TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, user_id)
);

/* blocked_by NULL = blocked by Antispam; expires_at NULL = permanent. */
CREATE TABLE IF NOT EXISTS tc_blocks (
    guild_id   VARCHAR(20) NOT NULL,
    user_id    VARCHAR(20) NOT NULL,
    reason     TEXT,
    blocked_by VARCHAR(20),
    expires_at TIMESTAMPTZ,
    notified   BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, user_id)
);
`;
