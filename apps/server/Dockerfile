FROM node:22-slim AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN npm install -g pnpm@12.18.0 turbo@2.11.13

FROM base AS pruner

ARG TURBO_SCOPE=@pcr/server

WORKDIR /app

COPY . .

RUN turbo prune "${TURBO_SCOPE}" --docker

FROM base AS installer

ENV NODE_ENV=production

WORKDIR /app

COPY --from=pruner /app/out/json/ .

RUN pnpm install --frozen-lockfile --prod --ignore-scripts

COPY --from=pruner /app/out/full/ .
COPY contracts ./contracts
COPY config ./config

FROM node:22-slim AS runtime

ENV NODE_ENV=production \
    PCR_SERVER_ROLE=bff \
    PCR_BFF_HOST=0.0.0.0 \
    PCR_BFF_PORT=8787 \
    PCR_DEPLOY_REGION=Global-Region

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app \
    && chown -R node:node /app

WORKDIR /app

COPY --from=installer --chown=node:node /app /app

WORKDIR /app/apps/server

USER node

EXPOSE 8787

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.PCR_BFF_PORT || '8787') + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--experimental-transform-types", "--no-warnings", "src/entry/bff.ts"]
