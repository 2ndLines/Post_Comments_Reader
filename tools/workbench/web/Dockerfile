# Development-only Workbench Web container (NEVER deploy to production).
FROM node:24-slim

ENV PCR_WORKBENCH_HOST=0.0.0.0 \
    PCR_BFF_PROXY_TARGET=http://backend-bff:8787

RUN npm install -g pnpm@12 \
    && mkdir -p /app/tools/workbench/web \
    && chown -R node:node /app

WORKDIR /app/tools/workbench/web

COPY --chown=node:node tools/workbench/web/package.json tools/workbench/web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts

COPY --chown=node:node tools/workbench/web/index.html \
    tools/workbench/web/tsconfig.json \
    tools/workbench/web/tsconfig.app.json \
    tools/workbench/web/tsconfig.node.json \
    tools/workbench/web/vite.config.ts ./
COPY --chown=node:node tools/workbench/web/src ./src

USER node

EXPOSE 5179

HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=5 \
    CMD node -e "fetch('http://127.0.0.1:5179/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["pnpm", "exec", "vite", "--host", "0.0.0.0", "--port", "5179", "--strictPort"]
