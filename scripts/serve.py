#!/usr/bin/env python3
"""Local dev server: serves web/ as the document root, while mounting the
data folder at /realdata/ and the generated JSON folder at /data/.

    python3 scripts/serve.py [PORT] [--host HOST] [--data-dir DIR] [--generated-dir DIR]

Defaults keep the old behaviour (data/ and web/data/), except that the server
now listens on 127.0.0.1 only, so other devices on the network can't open it.
Pass --host 0.0.0.0 to share it on purpose.

Mock mode (fictional data from scripts/generate-mock-data.mjs):

    python3 scripts/serve.py 8000 --data-dir mock-data --generated-dir mock-data/web-data
"""
import argparse
import http.server
import os
import posixpath
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(ROOT, 'web')
DEFAULT_DATA_DIR = os.path.join(ROOT, 'data')
DEFAULT_GENERATED_DIR = os.path.join(WEB_DIR, 'data')


def make_handler(data_dir, generated_dir, mock):
    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=WEB_DIR, **kwargs)

        def end_headers(self):
            if mock:
                self.send_header('X-AdvancedPF-Data', 'mock')
            super().end_headers()

        def translate_path(self, path):
            parsed = path.split('?', 1)[0].split('#', 1)[0]
            parsed = urllib.parse.unquote(parsed)
            normalized = posixpath.normpath(parsed)
            parts = [p for p in normalized.split('/') if p and p not in (os.curdir, os.pardir)]

            if parts[:1] == ['realdata']:
                base = data_dir
                parts = parts[1:]
            elif parts[:1] == ['data']:
                base = generated_dir
                parts = parts[1:]
            else:
                base = WEB_DIR

            result = base
            for part in parts:
                result = os.path.join(result, part)
            if parsed.endswith('/'):
                result += '/'
            return result

    return Handler


def make_server(host, port, data_dir, generated_dir):
    data_dir = os.path.abspath(data_dir)
    generated_dir = os.path.abspath(generated_dir)
    mock = os.path.exists(os.path.join(data_dir, 'MOCK_DATA'))
    server = http.server.ThreadingHTTPServer((host, port), make_handler(data_dir, generated_dir, mock))
    return server, mock


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('port', nargs='?', type=int, default=8000)
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--data-dir', default=DEFAULT_DATA_DIR)
    parser.add_argument('--generated-dir', default=DEFAULT_GENERATED_DIR)
    args = parser.parse_args(argv)

    server, mock = make_server(args.host, args.port, args.data_dir, args.generated_dir)
    label = 'MOCK data' if mock else 'data'
    print(f"Serving web/ at http://{args.host}:{args.port}/  ({label} from {os.path.abspath(args.data_dir)} at /realdata/)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
