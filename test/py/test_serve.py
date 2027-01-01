"""The dev server in mock mode serves mock files and nothing outside its folders."""
import os
import threading
import urllib.error
import urllib.request

import pytest

import serve


@pytest.fixture
def server(mock_dir):
    httpd, mock = serve.make_server('127.0.0.1', 0, str(mock_dir), str(mock_dir / 'web-data'))
    assert mock is True
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    yield f'http://127.0.0.1:{httpd.server_address[1]}'
    httpd.shutdown()


def get(url):
    with urllib.request.urlopen(url) as r:
        return r.status, dict(r.headers), r.read()


def test_serves_mock_data_and_generated_json(server, mock_dir):
    status, headers, body = get(server + '/realdata/cash.csv')
    assert status == 200
    assert headers.get('X-AdvancedPF-Data') == 'mock'
    assert body == (mock_dir / 'cash.csv').read_bytes()
    _, _, body = get(server + '/data/prices/MOCKCO.json')
    assert body == (mock_dir / 'web-data' / 'prices' / 'MOCKCO.json').read_bytes()
    status, _, body = get(server + '/index.html')
    assert status == 200 and b'dashboard' in body


@pytest.mark.parametrize('path', ['/realdata/../../etc/passwd', '/realdata/%2e%2e/%2e%2e/etc/passwd',
                                  '/../scripts/serve.py'])
def test_no_path_escapes(server, path):
    try:
        status, _, body = get(server + path)
    except urllib.error.HTTPError as e:
        status, body = e.code, b''
    assert b'root:' not in body and b'def make_handler' not in body


def test_listens_on_localhost_by_default():
    import inspect
    assert "default='127.0.0.1'" in inspect.getsource(serve.main)
