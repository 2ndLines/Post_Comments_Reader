FROM python:3.13-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PCR_ORCHESTRATOR_HOST=0.0.0.0 \
    PCR_ORCHESTRATOR_PORT=8788 \
    PCR_ORCHESTRATOR_DATA_DIR=/data/orchestrator \
    PCR_LEGACY_SECRETS_PATH=""

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --shell /usr/sbin/nologin pcr \
    && mkdir -p /app/backend-orchestrator /data/orchestrator \
    && chown -R pcr:pcr /app /data

COPY --from=ghcr.io/astral-sh/uv:0.7.6 /uv /usr/local/bin/uv

WORKDIR /app/backend-orchestrator

COPY --chown=pcr:pcr contracts /app/contracts
COPY --chown=pcr:pcr backend-orchestrator/pyproject.toml backend-orchestrator/uv.lock ./
COPY --chown=pcr:pcr backend-orchestrator/src ./src

RUN uv sync --frozen --no-dev \
    && chown -R pcr:pcr /app/backend-orchestrator/.venv

USER pcr

EXPOSE 8788

HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=5 \
    CMD python -c "import os, urllib.request; port = os.environ.get('PCR_ORCHESTRATOR_PORT', '8788'); urllib.request.urlopen(f'http://127.0.0.1:{port}/healthz', timeout=2)"

CMD [".venv/bin/python", "-m", "orchestrator.server"]
