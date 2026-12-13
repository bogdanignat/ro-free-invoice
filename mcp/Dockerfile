# The MCP server image. The build context is `mcp/`: `docker build -t ro-free-invoice-mcp:local mcp`.
# The same pinned base as the application (../Dockerfile): bump the two together.
ARG NODE_VERSION=24.19.0
ARG NODE_IMAGE_DIGEST=sha256:d32cdf619f63fe0471182d08996dd516c6275bb5fd31ae06e55a570bd9e1ad43

FROM node:${NODE_VERSION}-alpine@${NODE_IMAGE_DIGEST} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:${NODE_VERSION}-alpine@${NODE_IMAGE_DIGEST} AS runtime
ENV NODE_ENV=production \
    MCP_PORT=3110 \
    MCP_STATE_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# For an operator without Node on the host:
#   docker run --rm -it --network none --entrypoint node <image> scripts/gen-oauth-secrets.mjs
COPY scripts/gen-oauth-secrets.mjs scripts/oauth-smoke.mjs ./scripts/
# UID 1000 is the image's `node`, as in the application image. /data must exist and belong to it:
# a new volume mounted on a missing path is created root-owned, and the server would not start.
RUN mkdir -p /data && chown 1000:1000 /data
USER 1000:1000
EXPOSE 3110
VOLUME ["/data"]
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1:3110/health || exit 1
# node directly, not `npm start`: as PID 1 it gets SIGTERM, and a lock left in /data (pid and
# hostname) is recognized as stale after a restart of the same container.
CMD ["node", "dist/index.js"]
