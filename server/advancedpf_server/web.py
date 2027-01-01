"""The web server: the dashboard, with its data read from the database.

Read-only: it answers GET and HEAD, and its database connection refuses writes.
Only the names listed here are served as data, so nothing else in the database
can be reached by guessing a path.

  /              the dashboard (web/)
  /realdata/*    the CSV and YAML files the dashboard reads, made from the database
  /data/*.json   market data, and prices/TICKER.json, from the market database
  /healthz       200 when the database can be read; needs no sign-in, returns no data
"""
import http.server
import json
import mimetypes
import os
import sys
import threading
import urllib.parse

from . import db, exporter, market
from .files import CSV_FILES

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
WEB_DIR = os.path.join(ROOT, 'web')


def market_path_for(path):
    """The market database sits next to the private one unless told otherwise."""
    return os.path.join(os.path.dirname(os.path.abspath(path)), 'market.db')


class Store:
    """One read-only connection to each database, shared by the request threads.

    Shared because opening an encrypted database is slow on purpose (key derivation).
    """

    def __init__(self, path, key=None, market_path=None):
        self._lock = threading.Lock()
        self._conn = db.connect(path, key=key, check_same_thread=False)
        self._market = market.connect(market_path or market_path_for(path), check_same_thread=False)
        for conn in (self._conn, self._market):
            conn.execute('PRAGMA query_only = ON')

    def _read(self, fn, *args):
        with self._lock:
            return fn(self._conn, *args)

    def check(self):
        self._read(lambda c: c.execute('SELECT 1 FROM accounts LIMIT 1').fetchone())

    def is_mock(self):
        return self._read(db.is_mock)

    def realdata(self, name):
        """The file's text, or None if it's unknown or was never imported."""
        if name in CSV_FILES:
            return self._read(lambda c: exporter.export_csv(c, name) if exporter.has_csv(c, name) else None)
        if name == 'manifest.yaml':
            return self._read(lambda c: None if db.is_empty(c) else exporter.export_manifest(c))
        if name == 'budget.yaml':
            return self._read(exporter.export_budget)
        return None

    def generated(self, name):
        folder, _, file = name.rpartition('/')
        with self._lock:
            if folder == 'prices' and file.endswith('.json'):
                prices = market.get_prices(self._market, file.removesuffix('.json'))
                return json.dumps(prices) if prices else None
            return market.get_document(self._market, name)

    def close(self):
        with self._lock:
            self._conn.close()
            self._market.close()


def _static_file(web_dir, path):
    """The file under web_dir for a URL path, or None. Never leaves web_dir or serves web/data."""
    base = os.path.realpath(web_dir)
    try:
        full = os.path.realpath(os.path.join(base, path.lstrip('/') or 'index.html'))
    except ValueError:  # NUL byte in the path
        return None
    rel = os.path.relpath(full, base)
    top = rel.split(os.sep)[0]
    if top in (os.pardir, 'data') or top.startswith('.') or not os.path.isfile(full):
        return None
    return full


def make_handler(store, web_dir, require_group):
    class Handler(http.server.BaseHTTPRequestHandler):
        server_version = 'advancedpf'
        sys_version = ''
        timeout = 30

        def do_GET(self):
            path = urllib.parse.unquote(self.path.split('?', 1)[0].split('#', 1)[0])
            try:
                if path == '/healthz':
                    store.check()
                    return self._send(200, b'ok\n', 'text/plain')
                if not self._signed_in():
                    return self._send(403, b'sign-in required\n', 'text/plain')
                self._route(path)
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as exc:
                # The type only: messages could quote data.
                print(f'error: {type(exc).__name__} while serving a request', file=sys.stderr)
                self._send(500, b'server error\n', 'text/plain')

        do_HEAD = do_GET

        def _route(self, path):
            _, _, rest = path.partition('/')
            folder, _, name = rest.partition('/')
            if folder in ('realdata', 'data'):
                text = store.realdata(name) if folder == 'realdata' else store.generated(name)
                if text is None:
                    return self._send(404, b'not found\n', 'text/plain')
                kind = {'.csv': 'text/csv', '.json': 'application/json'}.get(os.path.splitext(name)[1], 'text/yaml')
                headers = {'X-AdvancedPF-Data': 'mock'} if store.is_mock() else {}
                return self._send(200, text.encode(), kind + '; charset=utf-8', headers)
            full = _static_file(web_dir, path)
            if full is None:
                return self._send(404, b'not found\n', 'text/plain')
            with open(full, 'rb') as f:
                body = f.read()
            kind = mimetypes.guess_type(full)[0] or 'application/octet-stream'
            self._send(200, body, kind, {'Cache-Control': 'no-cache'})

        def _signed_in(self):
            """Second check behind the sign-in gate, so a proxy mistake doesn't open the app."""
            if require_group is None:
                return True
            users = self.headers.get_all('Remote-User') or []
            groups = self.headers.get_all('Remote-Groups') or []
            if len(users) != 1 or not users[0].strip() or len(groups) != 1:
                return False
            return require_group in [g.strip() for g in groups[0].split(',')]

        def _send(self, status, body, content_type, headers=None):
            self.send_response(status)
            for key, value in {
                'Content-Type': content_type,
                'Content-Length': str(len(body)),
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
                'X-Frame-Options': 'DENY',
                'Referrer-Policy': 'no-referrer',
                **(headers or {}),
            }.items():
                self.send_header(key, value)
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(body)

        def log_request(self, code='-', size='-'):
            if self.path == '/healthz':
                return
            # The log names no tickers
            path = '/data/prices/...' if 'prices' in self.path else self.path
            self.log_message('"%s %s" %s', self.command, path, int(code))

    return Handler


def make_server(host, port, store, web_dir=WEB_DIR, require_group=None):
    return http.server.ThreadingHTTPServer((host, port), make_handler(store, web_dir, require_group))
