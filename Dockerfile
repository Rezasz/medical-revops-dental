# Medical RevOps: one image, two services (docker-compose.prod.yml, docker-compose.yml).
# - app:   node server/dist/main.js        (this image's CMD) — the server, with the web served from it.
# - mocks: node server/dist/mocks/main.js  (compose's command) — the second process that plays Dentrix and every
#          other outside system; the server build already compiles server/src/mocks.
# Node is pinned to the version every suite and gate ran on (PM consult 53), not just to the engines floor.

# Build: install the workspace, compile server and web, then pack the server with prod deps only.
FROM node:24.22.0-bookworm-slim AS build
# better-sqlite3 compiles from source when no prebuilt binary matches.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json server/
COPY web/package.json web/
COPY tests/package.json tests/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter server build && pnpm --filter web build
RUN pnpm --filter server deploy --prod --legacy /out/server

FROM node:24.22.0-bookworm-slim
LABEL org.opencontainers.image.title="medical-revops"
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    WEB_DIST=/app/web/dist
WORKDIR /app
COPY --from=build /out/server ./server
COPY --from=build /app/web/dist ./web/dist
# Both data folders belong to node: a new named volume copies its mount point's ownership from the image, so the
# app's /data and the mocks' /mocks-data are writable without root. No VOLUME line: compose mounts a named volume on
# each, and a VOLUME /data would give the mocks container a stray anonymous volume at every fresh start.
RUN mkdir -p /data /mocks-data && chown node:node /data /mocks-data
USER node
EXPOSE 3000
# The app's check; compose gives the mocks their own on :4100/health.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/main.js"]
