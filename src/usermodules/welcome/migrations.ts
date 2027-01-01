export const WELCOME_SCHEMA = `
CREATE TABLE IF NOT EXISTS wg_messages (
    guild_id      VARCHAR(20) NOT NULL,
    kind          TEXT        NOT NULL CHECK (kind IN ('welcome', 'goodbye')),
    enabled       BOOLEAN     NOT NULL DEFAULT FALSE,
    channel_id    VARCHAR(20),
    style         TEXT        NOT NULL DEFAULT 'container' CHECK (style IN ('plain', 'container')),
    template      TEXT,
    accent_color  INT,
    show_avatar   BOOLEAN     NOT NULL DEFAULT TRUE,
    image_url     TEXT,
    PRIMARY KEY (guild_id, kind)
);
`;
