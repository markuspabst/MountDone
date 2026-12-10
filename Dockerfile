# MountDone server: one Python process serving the web app and the MCP endpoint.
FROM python:3.14-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/app/.venv \
    PATH="/app/.venv/bin:$PATH" \
    PORT=8787 \
    DATABASE_PATH=/data/mountdone.db

WORKDIR /app
RUN pip install --no-cache-dir uv==0.13.13

# Dependencies first (cached layer), then the app itself.
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project
COPY mountdone ./mountdone
RUN uv sync --frozen --no-dev

RUN useradd --system --uid 1000 --create-home mountdone && mkdir /data && chown mountdone /data
USER mountdone
VOLUME /data
EXPOSE 8787
CMD ["python", "-m", "mountdone"]
