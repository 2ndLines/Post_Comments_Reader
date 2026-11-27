FROM node:22-slim AS builder

ENV NODE_ENV=production

RUN npm install -g pnpm@12.18.0

WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/tooling/package.json ./packages/tooling/
COPY packages/canonical-spec/package.json ./packages/canonical-spec/
COPY packages/config-schema/package.json ./packages/config-schema/
COPY packages/contracts/package.json ./packages/contracts/
COPY apps/server/package.json ./apps/server/

RUN pnpm install --filter @pcr/server... --frozen-lockfile --prod --ignore-scripts

COPY contracts ./contracts
COPY packages/canonical-spec ./packages/canonical-spec
COPY packages/config-schema ./packages/config-schema
COPY packages/contracts ./packages/contracts
COPY apps/server/tsconfig.json ./apps/server/
COPY apps/server/src ./apps/server/src

FROM node:22-slim AS runtime

ENV NODE_ENV=production \
    PCR_SERVER_ROLE=bff \
    PCR_BFF_HOST=0.0.0.0 \
    PCR_BFF_PORT=8787 \
    PCR_DEPLOY_REGION=Global-Region

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pnpm@12.18.0 \
    && mkdir -p /app \
    && chown -R node:node /app

WORKDIR /app

COPY --from=builder --chown=node:node /app /app

WORKDIR /app/apps/server

USER node

EXPOSE 8787

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.PCR_BFF_PORT || '8787') + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--experimental-transform-types", "--no-warnings", "src/entry/bff.ts"]
