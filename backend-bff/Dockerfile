FROM node:24-slim

ENV NODE_ENV=production \
    PCR_ENABLE_OPS_ROUTES=0 \
    PCR_BFF_HOST=0.0.0.0 \
    PCR_BFF_PORT=8787 \
    PCR_BFF_DATA_DIR=/data/bff \
    PCR_ORCHESTRATOR_URL=http://backend-orchestrator:8788 \
    PCR_DEPLOY_REGION=Global-Region

RUN npm install -g pnpm@12 \
    && mkdir -p /app/backend-bff /data/bff \
    && chown -R node:node /app /data

WORKDIR /app/backend-bff

COPY --chown=node:node backend-bff/package.json backend-bff/pnpm-lock.yaml backend-bff/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

COPY --chown=node:node contracts /app/contracts
COPY --chown=node:node backend-bff/tsconfig.json backend-bff/run-server.mjs ./
COPY --chown=node:node backend-bff/src ./src

USER node

EXPOSE 8787

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.PCR_BFF_PORT || '8787') + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--experimental-transform-types", "--no-warnings", "run-server.mjs"]
