# The gateway and the web app in one image (#159, #287), built from the repository root:
#   docker build -f server/Dockerfile -t smartyprompts .
# Run: docker run -p 8787:8787 -v smarty-data:/data -e GATEWAY_TOKEN=<a long random token> smartyprompts
# Published as ghcr.io/michael-muir/smarty-prompts by release.yml. Not the bot computer image (container/): bots
# here get plain folders in /data.

# Stage 1: the web client. Only its workspaces are installed (not the mobile app's Capacitor packages).
FROM node:24.11.1-bookworm-slim AS web
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages ./packages
COPY web ./web
# packages/ import the shared contracts from server/src/types.ts.
COPY server/src ./server/src
# The web build reads the app version from here, and npm wants every listed workspace to exist.
COPY app/package.json ./app/package.json
COPY mobile/package.json ./mobile/package.json
RUN npm ci --no-audit --no-fund --include-workspace-root=false \
    --workspace web --workspace packages/ui --workspace packages/client --workspace packages/contracts \
  && npm run web

# Stage 2: the gateway's production dependencies.
FROM node:24.11.1-bookworm-slim AS deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# Stage 3: what runs.
FROM node:24.11.1-bookworm-slim
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8787 \
    GATEWAY_HOST=0.0.0.0 \
    BOT_COMPUTER=folder \
    SECRET_STORE=file \
    WEB_DIR=/app/web

WORKDIR /app/server
COPY --from=deps /app/server/node_modules ./node_modules
COPY server/package.json ./
COPY server/src ./src
COPY --from=web /src/web/dist /app/web

RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
USER node
EXPOSE 8787
CMD ["node", "src/main.ts"]
