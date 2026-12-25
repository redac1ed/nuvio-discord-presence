FROM node:22-alpine

WORKDIR /app

COPY package.json ./
COPY src ./src

RUN mkdir -p /data

ENV NODE_ENV=production \
    DATA_DIR=/data \
    HEADLESS=true

CMD ["node", "src/index.mjs"]
