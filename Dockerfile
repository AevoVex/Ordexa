ARG NODE_VERSION=24.24.0
FROM node:${NODE_VERSION}-bookworm-slim AS base

ENV COREPACK_HOME=/opt/corepack

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates fonts-dejavu-core openssl python3-reportlab \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable

WORKDIR /app

FROM base AS workspace
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/

FROM workspace AS development-dependencies
RUN pnpm install --frozen-lockfile

FROM development-dependencies AS build
COPY turbo.json ./
COPY apps apps
COPY packages packages
RUN pnpm build

FROM workspace AS production-dependencies
RUN pnpm install --prod --frozen-lockfile

FROM development-dependencies AS migrate
COPY packages/database/prisma.config.ts packages/database/
COPY packages/database/prisma packages/database/prisma
WORKDIR /app/packages/database
USER node
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]

FROM build AS test
USER node
CMD ["node", "--test", "apps/api/test/*.test.cjs"]

FROM production-dependencies AS runtime
ENV NODE_ENV=production \
    ORDEXA_LOG_DIR=""
COPY --from=build /app/apps/api/dist/ apps/api/dist/
COPY --from=build /app/packages/contracts/dist/ packages/contracts/dist/
COPY --from=build /app/packages/database/dist/ packages/database/dist/
COPY apps/api/scripts/report_pdf.py apps/api/scripts/

USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
