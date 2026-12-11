# Runner image for agent workspaces: Node + the toolchain generated code is tested with.
# Dependencies live in /deps and are linked into each workspace, so containers can run
# with --network none and never install anything at run time.
FROM node:22-alpine

RUN addgroup -S runner && adduser -S runner -G runner

WORKDIR /deps
COPY package.json ./
RUN npm install --omit=optional --no-audit --no-fund && npm cache clean --force

WORKDIR /work
USER runner
