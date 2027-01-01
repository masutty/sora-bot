# Security

## Reporting a vulnerability

Report it in private: open the repository's **Security** tab and choose **Report a vulnerability**. Please don't open a public issue or pull request for it.

Tell us:

- what someone could do with it, and what access they need first
- the steps to reproduce it
- the version, from `/bot version`, or the commit

Test only on a bot and a server of your own. Leave out real tokens, webhook URLs and other people's data. If you found a leaked secret, say where it is instead of pasting it.

## Supported versions

Only the latest release gets security fixes.

## What counts

Reports we want to see, for example:

- using a command, button or form without the permission it needs
- reading or changing data of another server or another member
- making the bot ping, post or delete where the user couldn't
- getting a token, a webhook URL or other secrets out of the bot
- one user stopping the bot for everyone else

Not vulnerabilities in this project:

- what a server administrator can already do in Discord
- what someone in `OWNER_IDS` can do: they control the bot
- problems of Discord itself, which go to [Discord](https://discord.com/security)

## Running your own bot

| Do | Why |
|---|---|
| Set `ENCRYPTION_KEY` to a random value (`openssl rand -hex 32`) before the first start | The value in `.env.example` is public. Changing the key later makes what is already encrypted unreadable |
| Change `POSTGRES_PASSWORD` | The defaults in `.env.example` and `docker-compose.yml` are public |
| Keep the database off the internet | The compose file doesn't publish its port. Leave it that way |
| Invite the bot with the link from `/bot invite` | It asks only for what the modules use, never Administrator |
| Put only people you trust in `OWNER_IDS` | They can read logs, reload the code and shut the bot down |
| Protect the logs and database backups | They hold Discord names and ids, and what people sent to the bot |

### What is protected, and what isn't

- The webhook URLs of macro channels are encrypted in the database with `ENCRYPTION_KEY`. Everything else is stored as plain text.
- A menu checks who clicks, and what they may still change, on every click. Each person can only run so many commands and clicks at a time: the limits are in [docs/configuration.md](docs/configuration.md#limits-for-each-user).
- `/bot log live` hides secrets and ids when it posts in a channel. The log files, and the feed in private, are not masked.

### If something leaks

- **Bot token:** reset it in the [Developer Portal](https://discord.com/developers/applications), update the `.env` and restart. The old token stops working at once.
- **Webhook URL:** delete the webhook in the channel's settings and create a new one.
- **`ENCRYPTION_KEY` together with the database:** treat every stored webhook URL as leaked and replace those webhooks.
