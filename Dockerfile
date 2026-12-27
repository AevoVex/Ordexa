FROM node:24-bookworm-slim

ENV COREPACK_HOME=/opt/corepack

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl python3-reportlab fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/
RUN pnpm install --frozen-lockfile

COPY turbo.json ./
COPY apps apps
COPY packages packages
RUN pnpm build

USER node
CMD ["node", "apps/api/dist/main.js"]
