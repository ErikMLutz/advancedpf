"""The web server and market data refresh, on mock data."""
import json
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

import pytest

from advancedpf_server import __main__ as cli
from advancedpf_server import market, refresh, web
from test_private import make_vault, sealed

SIGNED_IN = {'Remote-User': 'test', 'Remote-Groups': 'family, private'}
SAVE = {'X-AdvancedPF': '1'}


def start(folder, store_options=None, **kwargs):
    store = web.Store(str(folder / 'private.db'), str(folder / 'market.db'), **(store_options or {}))
    httpd = web.make_server('127.0.0.1', 0, store, **kwargs)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    def ask(url, headers=None, method='GET', body=None):
        data = body if body is None or isinstance(body, bytes) else json.dumps(body).encode()
        req = urllib.request.Request(f'http://127.0.0.1:{httpd.server_address[1]}{url}', data=data, headers=headers or {}, method=method)
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def stop():
        httpd.shutdown()
        httpd.server_close()
        store.close()
    ask.stop = stop
    ask.post = lambda url, body, headers=SAVE: ask(url, headers, 'POST', body)[0]
    return ask


@pytest.fixture(scope='module')
def get(mock_dir, tmp_path_factory):
    folder = tmp_path_factory.mktemp('db')
    assert cli.main(['market-data', '--market-db', str(folder / 'market.db'), '--from', str(mock_dir / 'web-data')]) == 0
    g = start(folder, {'mock': True})
    yield g
    g.stop()


@pytest.fixture
def empty(tmp_path):
    g = start(tmp_path)
    yield g
    g.stop()


def test_serves_the_market_data(get, mock_dir):
    for name in [*market.DOCUMENTS, 'prices/MOCKCO.json']:
        status, headers, body = get(f'/data/{name}?t=123')
        assert json.loads(body) == json.loads((mock_dir / 'web-data' / name).read_text())
        assert headers['Cache-Control'] == 'no-store' and headers['X-AdvancedPF-Data'] == 'mock'


def test_keeps_what_the_browser_encrypted(empty):
    status, headers, body = empty('/vault')
    assert json.loads(body) == {'version': 0, 'vault': None} and headers['X-AdvancedPF-Data'] is None
    vault, doc = make_vault(), sealed(name='cash.csv', version=1)
    assert empty.post('/vault', {'version': 1, 'vault': vault}) == 200
    assert empty.post('/documents', {'documents': [doc]}) == 200
    assert json.loads(empty('/vault')[2]) == {'version': 1, 'vault': vault}
    assert json.loads(empty('/documents')[2]) == {'cash.csv': {k: doc[k] for k in ('version', 'nonce', 'data')}}
    assert empty.post('/documents', {'documents': [doc]}) == 409


def test_bad_saves_are_refused(empty, capfd):
    doc = {'documents': [sealed(name='cash.csv', version=1)]}
    assert empty.post('/documents', doc, {}) == 403  # another site can't add the header
    readable = {'documents': [{**doc['documents'][0], 'data': 'date,account,value\n2026-01-01,/mock/secret,1'}]}
    for path, body, status in [('/documents', readable, 400), ('/documents', b'{not json', 400), ('/documents', b'[' * 100000, 400), ('/documents', [], 400),
                               ('/documents', b'', 413), ('/vault', {'version': 1}, 400), ('/tickers', {}, 400), ('/other', doc, 404), ('/realdata/cash.csv', doc, 404)]:
        assert empty.post(path, body) == status, path
    assert json.loads(empty('/documents')[2]) == {}
    assert 'secret' not in capfd.readouterr().err


def test_new_tickers_start_a_lookup_once(tmp_path):
    woken = []
    ask = start(tmp_path, {'on_new_tickers': lambda: woken.append(1)})
    try:
        for tickers in (['VTI', 'AAA', 'my savings'], ['AAA', 'VTI'], ['AAA', 'VTI', 'BBB']):
            assert ask.post('/tickers', {'tickers': tickers}) == 200
        assert woken == [1, 1]
        assert market.get_tickers(market.connect(str(tmp_path / 'market.db'))) == ['AAA', 'BBB', 'VTI']
    finally:
        ask.stop()


def test_the_log_names_no_tickers(get, capfd):
    for path in ('/data/prices/MOCKCO.json', '/data//prices/MOCKCO.json', '/data/%70rices/MOCKCO.json', '/js/config.js'):
        get(path)
    err = capfd.readouterr().err
    assert 'MOCKCO' not in err and '"GET /data/prices/..." 200' in err and '"GET /js/config.js" 200' in err


def test_serves_the_dashboard(get):
    assert b'dashboard' in get('/')[2]
    status, headers, _ = get('/js/config.js')
    assert status == 200 and 'javascript' in headers['Content-Type']
    status, headers, body = get('/', method='HEAD')
    assert status == 200 and int(headers['Content-Length']) > 0 and body == b''


@pytest.mark.parametrize('path', [
    '/realdata/cash.csv', '/private.db', '/data/', '/data/market.db', '/data/prices/', '/data/prices/NOPE.json', '/data/prices/MOCKCO', '/tickers',
    '/js', '/js/', '/../scripts/serve.py', '/%2e%2e/scripts/serve.py', '//etc/passwd', '/js/../../README.md', '/%00',
    '/web/data/position_info.json', '/js/../data/position_info.json',
])
def test_nothing_else_is_served(get, path):
    assert get(path)[0] == 404


@pytest.mark.parametrize('method', ['PUT', 'DELETE', 'PATCH', 'OPTIONS'])
def test_other_methods_are_refused(get, method):
    assert get('/documents', method=method)[0] == 501


def test_sign_in_headers_are_checked(tmp_path):
    ask = start(tmp_path, require_group='private')
    try:
        for headers in ({}, {'Remote-User': 'test'}, {'Remote-Groups': 'private'},
                        {'Remote-User': 'test', 'Remote-Groups': 'privateer'}, {**SIGNED_IN, 'Remote-User': ''}):
            for path in ('/', '/vault', '/documents', '/data/position_info.json'):
                assert ask(path, headers)[0] == 403, (path, headers)
            for path in ('/vault', '/documents', '/tickers', '/healthz'):
                assert ask.post(path, {'tickers': []}, {**headers, **SAVE}) == 403, (path, headers)
        assert ask('/vault', SIGNED_IN)[0] == 200
        assert ask.post('/tickers', {'tickers': []}, {**SIGNED_IN, **SAVE}) == 200
        assert ask('/healthz')[2] == b'ok\n'
    finally:
        ask.stop()


def test_serve_needs_a_sign_in_choice(tmp_path):
    with pytest.raises(SystemExit):
        cli.main(['serve', '--db', str(tmp_path / 'x.db')])


def test_stats_makes_no_database(tmp_path, capsys):
    assert cli.main(['stats', '--db', str(tmp_path / 'x.db')]) == 1
    assert not (tmp_path / 'x.db').exists()


# --- market data ---

def fake_scripts(folder, **bodies):
    folder.mkdir(exist_ok=True)
    for name in refresh.SCRIPTS:
        body = bodies.get(name.removesuffix('.py').replace('-', '_'), '')
        (folder / name).write_text(
            'import json, os\nfrom pathlib import Path\n'
            "data = Path(os.environ['ADVANCEDPF_DATA_DIR']); out = Path(os.environ['ADVANCEDPF_GENERATED_DIR'])\n" + body)
    return str(folder)


def test_refresh_stores_results_and_survives_failures(tmp_path, capfd):
    path = str(tmp_path / 'market.db')
    market.set_tickers(market.connect(path), ['VTI'])

    def stored(name):
        return json.loads(market.get_document(market.connect(path), name) or 'null')

    scripts = fake_scripts(
        tmp_path / 's',
        fetch_prices="assert os.path.exists(os.environ['ADVANCEDPF_MARKET_DB'])",
        fetch_position_info="assert 'VTI' in (data / 'positions.csv').read_text(); (out / 'position_info.json').write_text('{\"VTI\": {\"name\": \"x\"}}')",
        fetch_position_holdings="print((data / 'positions.csv').read_text()); raise SystemExit(1)")
    worked, failed = refresh.refresh(path, scripts)
    assert worked == ['fetch-prices.py', 'fetch-position-info.py'] and failed == ['fetch-position-holdings.py']
    assert stored('position_info.json') == {'VTI': {'name': 'x'}}
    assert capfd.readouterr() == ('', '')  # tickers never reach the log

    scripts = fake_scripts(tmp_path / 's', fetch_position_info="(out / 'position_info.json').write_text('{}')")
    refresh.refresh(path, scripts)
    assert stored('position_info.json') == {'VTI': {'name': 'x'}}


def test_a_script_gets_what_is_known_so_far(tmp_path):
    path = str(tmp_path / 'market.db')
    conn = market.connect(path)
    market.set_tickers(conn, ['VTI'])
    market.set_document(conn, 'position_holdings.json', {'VTI': {'AAA': 0.9}})
    scripts = fake_scripts(tmp_path / 's', fetch_position_holdings="""
import json
f = out / 'position_holdings.json'
f.write_text(json.dumps({'VTI': {**json.loads(f.read_text())['VTI'], 'BBB': 0.1}}))
""")
    refresh.refresh(path, scripts)
    assert json.loads(market.get_document(conn, 'position_holdings.json')) == {'VTI': {'AAA': 0.9, 'BBB': 0.1}}


def test_the_daily_refresh_waits_for_tickers(tmp_path, monkeypatch):
    path, runs = str(tmp_path / 'market.db'), []
    monkeypatch.setattr(refresh, 'refresh', lambda p: runs.append(p) or ([], []))
    monkeypatch.setattr(refresh, 'SHORTEST_WAIT', 0.05)
    conn = market.connect(path)
    wake = refresh.start_daily(path, 24)
    time.sleep(0.3)
    assert runs == []
    market.set_tickers(conn, ['VTI'])
    wake()
    time.sleep(0.3)
    assert runs == [path]


def test_real_fetch_scripts_read_and_write_the_folders_given(tmp_path):
    """With no inputs, the ones that need them do nothing and don't touch the repo's own folders."""
    env = {**os.environ, 'ADVANCEDPF_DATA_DIR': str(tmp_path), 'ADVANCEDPF_GENERATED_DIR': str(tmp_path / 'out')}
    for name in ('fetch-position-info.py',):
        out = subprocess.run([sys.executable, os.path.join(refresh.SCRIPTS_DIR, name)], env=env,
                             capture_output=True, text=True)
        assert out.returncode == 0 and 'skipping' in out.stdout, name
    assert not (tmp_path / 'out').exists()
