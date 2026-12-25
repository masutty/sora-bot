# CLAUDE.md

A Discord bot on Bun, TypeScript, discord.js 14 and PostgreSQL: a small framework in `src/core`, and features ("cogs") built on it.

## Commands

```bash
bun test <path>          # one file or folder; no path runs everything
bunx tsc --noEmit        # types
bun run lint:fix         # Biome: format, imports, lint
bun run check:commands   # command names and builders, without starting the bot
bun run build            # check:commands + assets + types, the same thing Docker runs
```

`check:commands` and `build` import the config, so they need `BOT_TOKEN`, `BOT_CLIENT_ID`, `POSTGRES_DB` and `POSTGRES_PASSWORD`. Any value works.

Before you call a change done, run the tests, types and lint. If a command changed, also run `check:commands`. CI only runs Biome, so nothing else catches a broken test.

## Where things are

| Path | What |
|---|---|
| `src/define.ts` | The framework's public API |
| `src/core/` | The framework: commands, Views, components, workers, cog loader |
| `src/modules/` | Native cogs, loaded first |
| `src/usermodules/` | Feature cogs. `biomehunt` is the largest |
| `src/database/` | `query()`, `transaction()`, base migrations |

Read before you write:

- [src/core/README.md](src/core/README.md): the reference for every framework API.
- [docs/creating-a-cog.md](docs/creating-a-cog.md): a complete cog, step by step.
- [DESIGN.md](DESIGN.md): how messages look and read. Read it before you change anything a user sees.
- [SECURITY.md](SECURITY.md): what the bot protects.

## Rules

**Modules**
- Import the framework from `@/define`. The usual exception is the `BotClient` type, from `@/core/bot-client`. The core never imports a module.
- Only `index.ts`, `types.ts`, `settings.ts` and `migrations.ts` sit at a module's root. Other files go in a folder and carry its suffix: `views/panel.view.ts`.
- Repositories return rows and know nothing about discord.js. Services do the work. Views only render.
- Limits and timings go in `settings.ts`, facts of the domain in `constants/`, defaults for every module in `config.ui`.

**Database**
- A migration block runs again whenever its text changes. Every statement must be safe to repeat (`IF NOT EXISTS`).
- Migrations run on boot. Prefix tables with a short tag of the cog (`bh_`, `fb_`).
- Pass values as `$1`, never inside the SQL string.
- Put a limit or a one-time claim in the SQL itself. Two clicks can arrive together, so reading first and writing after is a race.

**Discord**
- Use a View (`defineView`) for a menu. It lives in memory and expires. Use `defineComponent` for a button that must work after a restart, and keep its state in the database.
- A customId comes from the client. On every click and form submit, check again who the user is and what they may change.
- Answer an interaction within 3 seconds, or defer it first. A modal must be the first answer.
- Views send no pings by default. On any other message with user text, pass `allowedMentions: NO_PINGS`, on edits too.
- Throw `UserFacingError` for something the user can fix: its message is shown as it is. Anything else is logged and answered with an Error ID.
- On a Components V2 message, `message.attachments` is empty. The files are in its gallery items.

**Code**
- Comments say why, not what.
- Tests sit next to the file (`x.view.test.ts`). Views run on `createFakeViewTransport`, without Discord. Mocked queries don't prove SQL: check a new constraint or race against a real Postgres.
- Code, comments, docs and bot messages are in English.

## Git

- Work goes to `dev`. A release is a `dev` → `main` pull request, then a `vX.Y.Z` tag on `main`.
- Commit titles follow Conventional Commits: `feat(tickets): add a transcript button`.
- Never commit `.env*` files, tokens, webhook URLs or data from a real server. Tests use made-up ids.
