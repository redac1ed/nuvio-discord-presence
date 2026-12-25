FROM node:22-alpine

WORKDIR /app

# Zero runtime dependencies — only copy the manifest and script
COPY package.json index.mjs ./

# Persistent volume mount point for tokens.json and trakt-tokens.json
RUN mkdir -p /data

ENV NODE_ENV=production \
    DATA_DIR=/data \
    HEADLESS=true

CMD ["node", "index.mjs"]
