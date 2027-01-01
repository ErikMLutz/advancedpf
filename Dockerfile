# AdvancedPF web app: the dashboard and its server. Holds no data; the databases are mounted at /db and /inbox.
# The same image runs the web server (serve) and the write-only MCP (mcp).
FROM python:3.15-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/app/server
WORKDIR /app

COPY server/requirements.txt server/
RUN pip install --no-cache-dir --root-user-action=ignore -r server/requirements.txt

COPY server/advancedpf_server server/advancedpf_server
COPY scripts/fetch-prices.py scripts/fetch-position-info.py scripts/fetch-position-holdings.py scripts/
COPY web web

RUN useradd --uid 1000 --no-create-home --shell /usr/sbin/nologin app \
    && install -d -o app -g app -m 700 /db /inbox
USER app

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=4)"]

ENTRYPOINT ["python", "-m", "advancedpf_server"]
# Won't start like this on purpose: add --require-group GROUP (behind the sign-in gate) or --no-sign-in (mock data).
CMD ["serve", "--db", "/db/private.db", "--host", "0.0.0.0"]
