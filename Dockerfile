FROM python:3.11-slim

WORKDIR /app

# Create a non-root runtime user
RUN useradd --create-home --shell /usr/sbin/nologin rampart

# Install runtime dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application code only
COPY app ./app

# Runtime data directory (volume mount recommended for persistence)
RUN mkdir -p /app/data && chown -R rampart:rampart /app

ENV RAMPART_DB_PATH=/app/data/rampart.db
ENV HOST=0.0.0.0
ENV PORT=8000

USER rampart

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.getenv(\"PORT\", \"8000\")}/api/health', timeout=3)" || exit 1

CMD ["sh", "-c", "exec python -m uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
