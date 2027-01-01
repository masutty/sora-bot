# Operations

How to run the bot day to day: the `/bot` command, logs and hot reload.

## The `/bot` command

Only for users in `OWNER_IDS`. Hidden from `/help`.

| Subcommand | What it does | Prefix? |
|---|---|:---:|
| `/bot status` | Overview panel: version, memory, DB pool, event loop | ✅ |
| `/bot version` | The version and commit that are running | ✅ |
| `/bot workers` | The background workers and how their last run went | ✅ |
| `/bot trace id:<Error ID>` | The log lines of one invocation | ✅ |
| `/bot reload` | Hot reloads all code without restarting the process | ✅ |
| `/bot sync` | Re-registers slash commands with Discord, globally and in every server | ✅ |
| `/bot shutdown` | Shuts the bot down cleanly | ✅ |
| `/bot mod unload name:<cog>` | Unloads a cog at runtime | ✅ |
| `/bot log set level:<level> [target]` | Changes the console or file log level, no restart | ✅ |
| `/bot log show` | Shows the current levels | ✅ |
| `/bot log live` | Streams the log into a message, see [below](#live-log-feed) | ✅ |
| `/bot ban` / `unban` | Stops a person from using the bot, in every server | ✅ |
| `/bot info` | Their account and bot punishments | ✅ |
| `/bot note` / `notes` / `unnote` | Private notes about a person | ✅ |
| `/bot feedback` | What members sent with `/feedback`: read, reply, close or block. **Settings** picks the channel it goes to. Without one it goes to the DMs of the first `OWNER_IDS`, and it can be turned off | slash |
| `/bot ping` | WebSocket and database latency | slash |
| `/bot memory` | Process memory and CPU | slash |
| `/bot db` | Connection pool detail | slash |
| `/bot event-loop` | Event-loop lag (p50/p95/p99) | slash |
| `/bot commands` | Registered commands, by cog | slash |
| `/bot servers` | Servers the bot is in | slash |
| `/bot uptime` | Process uptime | slash |
| `/bot invite` | Invite link | slash |

> [!NOTE]
> Subcommands marked **slash** show internals (servers, database target, memory). That's why they only exist as an ephemeral slash reply and are never posted to a channel via prefix.

## Modules per server

Administrators switch modules on and off with `/modules`. A new server starts with the cogs whose `toggle.default` is `true`; the others are opt-in.

- Commands of always-on cogs are registered globally. The commands of a module are registered in each server that has it on. Owner commands of a module that is off still work by prefix.
- On boot, only the servers whose commands changed are sent to Discord. If a server's `/` list looks wrong, run `/bot sync`.
- Switching a module off deletes nothing. Workers keep running, so temporary punishments still end.

## Hot reload

`/bot reload` (or `!bot reload`) unloads every cog, clears the module cache for `src/` and loads everything again. Workers stop and restart, and changed migrations run.

> [!IMPORTANT]
> Reload does **not** reload `config`, the database connection, the logger or the metrics: they hold live state. Changed `.env` or one of those files? Restart the process.

If a cog fails during reload, the others still load and the command replies with an error listing what was left out.

## Logs

| Destination | Controlled by | Default |
|---|---|---|
| Terminal | `CONSOLE_LOG_LEVEL` | `info` |
| `logs/combined-*.log` | `LOG_LEVEL` | `debug` |
| `logs/error-*.log` | fixed | `error` only |

Files rotate daily, and earlier when one passes `LOG_MAX_SIZE` (default `20m`). They are kept for `LOG_RETENTION_DAYS` days (default 14), and the oldest go first when the folder passes 500 MiB. Long texts are cut: a message at 2,000 characters, a whole line at 4,000. Under Docker they live in `./data/<INSTANCE_NAME>/logs`.

### Tracing an invocation by its `ref`

Every entry point (command, click, worker tick, cog event) gets an 8-character `ref`. Every log made "below" it, in services, repositories and views, carries that `ref`:

```
info  [core.commands] (ref=xv6qvdt2 !bh leaderboard u=someone(1234…) g=1289…): invoked
info  [core.commands] (ref=xv6qvdt2 …): replied in 812ms
info  [core.view.run] (ref=xv6qvdt2.2:next …): click next
info  [core.commands] (ref=xv6qvdt2 …): ok in 96230ms
```

When a user gets an internal error, the message ends with `Error ID: xv6qvdt2`. `/bot trace id:xv6qvdt2` shows that invocation's log lines. To see everything that invocation did:

```bash
grep "ref=xv6qvdt2" logs/combined-*.log
```

> [!TIP]
> A high total time on a command that opened a View isn't slowness: the total includes the time the View stayed open. The View's `closed: done|expired|failed` line explains it. The latency the user feels is the `replied in` one.

Format details, and how workers, events and components are traced: [`src/core/README.md` §8](../src/core/README.md#8-logging--traceability).

### Live log feed

`/bot log live [destination] [filter] [level]` (owner only) streams the bot's logs into a message that updates itself. It runs for 60 seconds, and each **+30s** click extends it, up to 14 minutes in total. **Stop** ends it early. Only one feed exists at a time: starting a new one closes the previous one. A reload, a shutdown or a SIGTERM also closes it.

- **destination**: `ephemeral` (slash default), `dm` (prefix default) or `channel` (posts in the current channel). `ephemeral` does not work with the prefix command.
- **filter**: namespaces separated by commas, matched by segment prefix. `biomehunt,core` shows only those. `-core.view` hides one. Empty means everything.
- **level**: minimum level to show, default `info`. The feed reads from a buffer of the last 1000 entries, so it also shows what happened just before the command.

The arguments can be given in any order, for example `!bot log live biomehunt debug`.

> [!IMPORTANT]
> In `channel` mode, secrets, user and server IDs, and IP addresses are masked with `█` because other people can read the message. `ephemeral` and `dm` show the raw text.

## Before deploying

```bash
bun run lint          # Biome
bun test              # tests
bun run build         # validates commands + assets + types (the same thing Docker runs)
```

> [!WARNING]
> A command name repeated across two cogs, or two cogs with the same `name`, **fail the build**, even if one of them is in `DISABLED_COG_DIRS`. The build doesn't know which `.env` will run.
