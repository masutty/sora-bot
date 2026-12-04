export const VANITY_SCHEMA = `
CREATE TABLE IF NOT EXISTS vanity_roles (
    guild_id VARCHAR(20) NOT NULL,
    role_id  VARCHAR(20) NOT NULL,
    added_by VARCHAR(20) NOT NULL,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, role_id)
);

CREATE TABLE IF NOT EXISTS vanity_grants (
    guild_id   VARCHAR(20) NOT NULL,
    user_id    VARCHAR(20) NOT NULL,
    role_id    VARCHAR(20) NOT NULL,
    granted_by VARCHAR(20) NOT NULL,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (guild_id, user_id, role_id)
);

CREATE INDEX IF NOT EXISTS vanity_grants_role_idx ON vanity_grants (guild_id, role_id);

CREATE TABLE IF NOT EXISTS vanity_posts (
    guild_id   VARCHAR(20) PRIMARY KEY,
    channel_id VARCHAR(20) NOT NULL,
    message_id VARCHAR(20) NOT NULL
);

-- Grants made before vanity_roles existed: their roles become vanity roles.
INSERT INTO vanity_roles (guild_id, role_id, added_by)
SELECT DISTINCT ON (guild_id, role_id) guild_id, role_id, granted_by FROM vanity_grants
ON CONFLICT DO NOTHING;
`;
