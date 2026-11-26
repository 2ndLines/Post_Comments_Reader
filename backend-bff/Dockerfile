FROM node:24-slim

ENV NODE_ENV=production \
    PCR_ENABLE_OPS_ROUTES=0 \
    PCR_BFF_HOST=0.0.0.0 \
    PCR_BFF_PORT=8787 \
    PCR_BFF_DATA_DIR=/data/bff \
    PCR_ORCHESTRATOR_URL=http://backend-orchestrator:8788 \
    PCR_DEPLOY_REGION=Global-Region

RUN npm install -g pnpm@12.18.0 \
    && mkdir -p /app/backend-bff /data/bff \
    && chown -R node:node /app /data

WORKDIR /app

COPY --chown=node:node package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY --chown=node:node backend-bff/package.json ./backend-bff/
RUN pnpm install --filter @pcr/backend-bff... --frozen-lockfile --prod --ignore-scripts

COPY --chown=node:node contracts /app/contracts
COPY --chown=node:node backend-bff/tsconfig.json backend-bff/run-server.mjs ./backend-bff/
COPY --chown=node:node backend-bff/src ./backend-bff/src

WORKDIR /app/backend-bff

USER node

EXPOSE 8787

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.PCR_BFF_PORT || '8787') + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--experimental-transform-types", "--no-warnings", "run-server.mjs"]
