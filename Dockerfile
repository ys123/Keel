# Multi-stage build for the router (NanoPi R5S, arm64): the final image holds only the Next.js standalone server,
# its static files and the ops scripts, runs as the unprivileged `node` user, and has no dev dependencies.

# --- deps: exactly what package-lock.json pins -----------------------------------------------------------------
FROM node:22-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund

# --- build -------------------------------------------------------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The build needs no secrets or database: pass every variable at runtime (FINNHUB_API_KEY, not NEXT_PUBLIC_*,
# which Next.js freezes at build time and would record in the image layers).
# The one setting the browser needs at build time, and not a secret: "cached" (hourly quotes, the default) or
# "realtime" (every 15 seconds). docker compose passes it from .env.
ARG NEXT_PUBLIC_OPENSTOCK_DATA_MODE=cached
ENV NEXT_PUBLIC_OPENSTOCK_DATA_MODE=$NEXT_PUBLIC_OPENSTOCK_DATA_MODE
ENV NEXT_TELEMETRY_DISABLED=1
# R53: the build's commit, shown on /guide next to the version. .git is not in the build context, so CI passes it
# (docker-image.yml: GIT_SHA=${{ github.sha }}); a local build without it shows "dev".
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA
RUN npm run build

# --- runner ------------------------------------------------------------------------------------------------------
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
# The standalone server (server.js + the node_modules it traced), then the files it serves as they are
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
# R53: /guide reads the user guide from this file on every request (one source, docs/USER_GUIDE.md)
COPY --from=build --chown=node:node /app/docs/USER_GUIDE.md ./docs/USER_GUIDE.md
# Ops scripts run with `docker exec openstock node scripts/<name>` (README). Plain .mjs, no build step: they import
# only node: built-ins, lib/market/tiingo-check.mjs and packages the standalone server already traced (mongodb).
COPY --from=build --chown=node:node /app/scripts/check-tiingo.mjs ./scripts/
COPY --from=build --chown=node:node /app/lib/market/tiingo-check.mjs ./lib/market/tiingo-check.mjs
COPY --from=build --chown=node:node /app/scripts/check-total-return.mjs ./scripts/
COPY --from=build --chown=node:node /app/lib/market/total-return-check.mjs ./lib/market/total-return-check.mjs
COPY --from=build --chown=node:node /app/scripts/markup-window-check.mjs ./scripts/
COPY --from=build --chown=node:node /app/lib/review/markup-window-check.mjs ./lib/review/markup-window-check.mjs
COPY --from=build --chown=node:node /app/lib/session-price.mjs ./lib/
COPY --from=build --chown=node:node /app/scripts/backfill-volume.mjs ./scripts/
COPY --from=build --chown=node:node /app/lib/market/backfill-volume-loop.mjs ./lib/market/backfill-volume-loop.mjs
USER node
EXPOSE 3000
# /api/health answers 200 without touching the database, so a slow MongoDB start doesn't mark the app unhealthy
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
    CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "server.js"]
