# Runner image for agent workspaces: Node + the toolchain generated code is tested with.
# Dependencies live in /deps and are linked into each workspace, so containers can run
# with --network none and never install anything at run time.
# Containers run as the host user (--user uid:gid), so /deps must stay world-readable.
FROM node:22-alpine

WORKDIR /deps
COPY package.json ./
# Optional deps must stay: vitest needs rollup's native binary for this platform (musl).
RUN npm install --no-audit --no-fund \
 && npm cache clean --force \
 && chmod -R a+rX /deps

WORKDIR /work
