"""The web server: the dashboard, and the two databases behind it.

  /                 the dashboard (web/)
  /vault            the locked keys. GET, and POST to save a new version
  /documents        the encrypted data files. GET, and POST to save new versions
  /documents/NAME   GET the list of its saved versions, and /documents/NAME/VERSION for one of them
  /inbox            GET the encrypted entries from the write-only MCP
  /tickers          POST the ticker symbols to look up
  /data/*.json      market data, and prices/TICKER.json
  /healthz          200 when the databases can be read; needs no sign-in, returns no data

The server can't read the private data: see private.py.
"""
import http.server
import json
import mimetypes
import os
import sys
import threading
import urllib.parse

from . import inbox, market, private

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
WEB_DIR = os.path.join(ROOT, 'web')
LARGEST_SAVE = 50 * 1024 * 1024


class Store:
    """Both databases, shared by the request threads.

    mock: the data is fictional. Responses say so, and its tickers are never looked up.
    on_new_tickers: called when the list of tickers changed.
    inbox_path: the database the write-only MCP adds to.
    """

    def __init__(self, path, market_path, mock=False, on_new_tickers=None, inbox_path=None):
        self.private = private.PrivateStore(path)
        self._inbox = inbox.Inbox(inbox_path) if inbox_path else None
        self._share_inbox_key()
        self.mock = mock
        self._on_new_tickers = on_new_tickers
        self._market_lock = threading.Lock()
        self._market = market.connect(market_path, check_same_thread=False)

    def check(self):
        self.private.check()
        if self._inbox:
            self._inbox.check()
        with self._market_lock:
            self._market.execute('SELECT 1 FROM tickers LIMIT 1').fetchone()

    def save_vault(self, version, vault):
        self.private.save_vault(version, vault, json.dumps(vault))
        self._share_inbox_key()

    def _share_inbox_key(self):
        """Give the MCP the public key it encrypts with. Also at every start, which repairs a wrong one."""
        _, content = self.private.vault()
        if self._inbox and content:
            self._inbox.set_public_key(json.loads(content)['inbox']['publicKey'])

    def inbox_entries(self):
        return self._inbox.entries() if self._inbox else []

    def market_data(self, name):
        """The file's text, or None."""
        folder, _, file = name.rpartition('/')
        with self._market_lock:
            if folder == 'prices' and file.endswith('.json'):
                prices = market.get_prices(self._market, file.removesuffix('.json'))
                return json.dumps(prices) if prices else None
            return market.get_document(self._market, name)

    def set_tickers(self, tickers):
        if not isinstance(tickers, list) or len(tickers) > 1000:
            raise private.Refused
        tickers = sorted({t for t in tickers if market.is_ticker(t)})
        with self._market_lock:
            if tickers == market.get_tickers(self._market):
                return
            market.set_tickers(self._market, tickers)
        if self._on_new_tickers:
            self._on_new_tickers()

    def close(self):
        self.private.close()
        if self._inbox:
            self._inbox.close()
        with self._market_lock:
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
            self._answer(self._get)

        do_HEAD = do_GET

        def do_POST(self):
            self._answer(self._post)

        def _answer(self, route):
            path = urllib.parse.unquote(self.path.split('?', 1)[0].split('#', 1)[0])
            try:
                if path == '/healthz' and route == self._get:
                    store.check()
                    return self._send(200, b'ok\n', 'text/plain')
                if not self._signed_in():
                    return self._refuse(403, 'sign-in required')
                route(path)
            except (BrokenPipeError, ConnectionResetError, TimeoutError):
                self.close_connection = True
            except private.Conflict:
                self._refuse(409, 'a newer version was saved already')
            except (private.Refused, ValueError, RecursionError):
                self._refuse(400, 'not a valid request')
            except Exception as exc:
                # The type only: messages could quote data.
                print(f'error: {type(exc).__name__} while serving a request', file=sys.stderr)
                self._refuse(500, 'server error')

        def _get(self, path):
            if path == '/vault':
                version, content = store.private.vault()
                return self._json(f'{{"version": {version}, "vault": {content or "null"}}}')
            if path == '/documents':
                return self._json(json.dumps(store.private.documents()))
            if path.startswith('/documents/'):
                name, _, version = path.removeprefix('/documents/').partition('/')
                found = store.private.version(name, int(version)) if version else store.private.versions(name)
                return self._json(json.dumps(found)) if found else self._refuse(404, 'not found')
            if path == '/inbox':
                return self._json(json.dumps(store.inbox_entries()))
            if path.startswith('/data/'):
                text = store.market_data(path.removeprefix('/data/'))
                return self._json(text) if text is not None else self._refuse(404, 'not found')
            full = _static_file(web_dir, path)
            if full is None:
                return self._refuse(404, 'not found')
            with open(full, 'rb') as f:
                body = f.read()
            self._send(200, body, mimetypes.guess_type(full)[0] or 'application/octet-stream', {'Cache-Control': 'no-cache'})

        def _post(self, path):
            # A page on another site can make the browser send a request here with the sign-in cookie,
            # but it can't add this header.
            if self.headers.get('X-AdvancedPF') != '1':
                return self._refuse(403, 'only the dashboard can save')
            if path not in ('/vault', '/documents', '/tickers'):
                return self._refuse(404, 'not found')
            size = int(self.headers.get('Content-Length') or -1)
            if not 0 < size <= LARGEST_SAVE:
                return self._refuse(413, 'too large, or no size given')
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                raise private.Refused
            if path == '/vault':
                store.save_vault(body.get('version'), body.get('vault'))
            elif path == '/documents':
                store.private.save_documents(body.get('documents'))
            else:
                store.set_tickers(body.get('tickers'))
            self._json('{"ok": true}')

        def _signed_in(self):
            """Second check behind the sign-in gate, so a proxy mistake doesn't open the app."""
            if require_group is None:
                return True
            users = self.headers.get_all('Remote-User') or []
            groups = self.headers.get_all('Remote-Groups') or []
            if len(users) != 1 or not users[0].strip() or len(groups) != 1:
                return False
            return require_group in [g.strip() for g in groups[0].split(',')]

        def _json(self, text):
            self._send(200, text.encode(), 'application/json', {'X-AdvancedPF-Data': 'mock'} if store.mock else None)

        def _refuse(self, status, reason):
            self._send(status, f'{reason}\n'.encode(), 'text/plain')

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
            path = '/data/prices/...' if 'prices' in urllib.parse.unquote(self.path) else self.path
            self.log_message('"%s %s" %s', self.command, path, int(code))

    return Handler


def make_server(host, port, store, web_dir=WEB_DIR, require_group=None):
    return http.server.ThreadingHTTPServer((host, port), make_handler(store, web_dir, require_group))
