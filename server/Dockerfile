# The gateway on its own (#159). Build: docker build -t smarty-gateway server
# Run: docker run -p 8787:8787 -v smarty-data:/data -e GATEWAY_TOKEN=<a long random token> smarty-gateway
# Not the bot computer image (container/): bots here get plain folders in /data.
FROM node:24.11.1-bookworm-slim

ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8787 \
    GATEWAY_HOST=0.0.0.0 \
    BOT_COMPUTER=folder \
    SECRET_STORE=file

WORKDIR /app/server
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY src ./src

RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
USER node
EXPOSE 8787
CMD ["node", "src/main.ts"]
