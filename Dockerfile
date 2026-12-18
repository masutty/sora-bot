# syntax=docker/dockerfile:1

FROM oven/bun:1-alpine AS base
WORKDIR /app

# ---- all deps, needed to validate the command tree before shipping ----
FROM base AS deps
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache,id=bun-install-cache \
	bun install --frozen-lockfile

# ---- validate the command tree + type-check (no compiled output - bun runs .ts directly) ----
FROM base AS check
COPY --from=deps /app/node_modules ./node_modules
COPY package.json bun.lock tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
# check:commands (part of `bun run build`) imports @/config, which requires these env vars just to
# be imported - fake build-time values so validating the command tree doesn't need real secrets.
ENV BOT_TOKEN=build BOT_CLIENT_ID=build POSTGRES_DB=build POSTGRES_PASSWORD=build
RUN bun run build

# ---- which commit this image is - `!bot status` shows it ----
# The context is bind-mounted, not copied: a build without .git (some deploy tools strip it) still
# works - it falls back to the GIT_SHA and GIT_TAG build args, or an unknown commit. .git never reaches the image.
FROM base AS version
ARG GIT_SHA=""
ARG GIT_TAG=""
RUN apk add --no-cache git
RUN --mount=type=bind,target=/ctx \
	{ git -c safe.directory='*' -C /ctx log -1 --format='%h%n%cI' \
	&& git -c safe.directory='*' -C /ctx describe --tags --long --always \
	&& git -c safe.directory='*' -C /ctx log -1 --format='%s'; } > /version.txt 2>/dev/null \
	|| if [ -n "$GIT_TAG" ]; then printf '%s\n\n%s-0-g%s\n' "$GIT_SHA" "$GIT_TAG" "$GIT_SHA" > /version.txt; else echo "$GIT_SHA" > /version.txt; fi

# ---- production-only deps for the final image ----
FROM base AS prod-deps
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache,id=bun-install-cache \
	bun install --frozen-lockfile --production

# ---- runtime ----
FROM base
ENV NODE_ENV=production

# su-exec: lets the entrypoint start as root (needed to fix /app/logs ownership if it's a
# bind-mounted host directory), then drop to the unprivileged "bun" user to actually run the app.
RUN apk add --no-cache su-exec

COPY --from=prod-deps --chown=bun:bun /app/node_modules ./node_modules
COPY --chown=bun:bun src ./src
COPY --chown=bun:bun package.json tsconfig.json ./
COPY --from=version --chown=bun:bun /version.txt ./version.txt
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Deliberately no USER here - the container starts as root so the entrypoint can chown
# /app/logs, then it execs the app as "bun" itself. Don't run application code as root.
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["bun", "run", "src/index.ts"]
