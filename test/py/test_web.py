"""The web server and market data refresh, on mock data."""
import json
import sys
import threading
import urllib.error
import urllib.request

import pytest

from advancedpf_server import __main__ as cli
from advancedpf_server import db, exporter, importer, market, refresh, web
from advancedpf_server.files import CSV_FILES

SIGNED_IN = {'Remote-User': 'test', 'Remote-Groups': 'family, private'}


@pytest.fixture(scope='module')
def db_path(mock_dir, tmp_path_factory):
    path = str(tmp_path_factory.mktemp('db') / 'apf.db')
    conn = db.connect(path)
    importer.import_folder(conn, str(mock_dir))
    conn.close()
    conn = market.connect(web.market_path_for(path))
    importer.import_market_data(conn, str(mock_dir / 'web-data'))
    conn.close()
    return path


def start(path, **kwargs):
    store = web.Store(path)
    httpd = web.make_server('127.0.0.1', 0, store, **kwargs)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    def get(url, headers=None, method='GET'):
        req = urllib.request.Request(f'http://127.0.0.1:{httpd.server_address[1]}{url}', headers=headers or {}, method=method)
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def stop():
        httpd.shutdown()
        httpd.server_close()
        store.close()
    get.stop = stop
    return get


@pytest.fixture(scope='module')
def get(db_path):
    g = start(db_path)
    yield g
    g.stop()


def test_serves_every_file_the_dashboard_reads(get, db_path, mock_dir):
    conn = db.connect(db_path)
    for name in CSV_FILES:
        status, headers, body = get(f'/realdata/{name}?t=123')
        assert status == 200 and body.decode() == exporter.export_csv(conn, name), name
        assert headers['Cache-Control'] == 'no-store'
        assert headers['X-AdvancedPF-Data'] == 'mock'
    for name in ('manifest.yaml', 'budget.yaml'):
        assert get(f'/realdata/{name}')[0] == 200
    for name in [*market.DOCUMENTS, 'prices/MOCKCO.json']:
        assert json.loads(get(f'/data/{name}')[2]) == json.loads((mock_dir / 'web-data' / name).read_text())


def test_the_log_names_no_tickers(get, capfd):
    for path in ('/data/prices/MOCKCO.json', '/data//prices/MOCKCO.json', '/js/config.js'):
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
    '/realdata/', '/realdata/apf.db', '/realdata/headers:cash.csv', '/realdata/../cash.csv', '/data/mock', '/data/', '/data/market.db', '/data/prices/', '/data/prices/NOPE.json', '/data/prices/MOCKCO',
    '/js', '/js/', '/../scripts/serve.py', '/%2e%2e/scripts/serve.py', '//etc/passwd', '/js/../../README.md', '/%00',
    '/web/data/position_info.json', '/js/../data/position_info.json',
])
def test_nothing_else_is_served(get, path):
    assert get(path)[0] == 404


@pytest.mark.parametrize('method', ['POST', 'PUT', 'DELETE'])
def test_read_only(get, method):
    assert get('/realdata/cash.csv', method=method)[0] == 501


def test_database_connection_refuses_writes(db_path):
    store = web.Store(db_path)
    with pytest.raises(Exception, match='readonly'):
        store._conn.execute('DELETE FROM balances')
    store.close()


def test_sign_in_headers_are_checked(db_path):
    get = start(db_path, require_group='private')
    try:
        for headers in ({}, {'Remote-User': 'test'}, {'Remote-Groups': 'private'},
                        {'Remote-User': 'test', 'Remote-Groups': 'privateer'}, {**SIGNED_IN, 'Remote-User': ''}):
            for path in ('/', '/realdata/cash.csv', '/data/position_info.json'):
                assert get(path, headers)[0] == 403, (path, headers)
        assert get('/realdata/cash.csv', SIGNED_IN)[0] == 200
        assert get('/healthz')[2] == b'ok\n'
    finally:
        get.stop()


def test_empty_database_serves_no_data(tmp_path):
    get = start(str(tmp_path / 'new.db'))
    try:
        assert get('/healthz')[0] == 200
        for path in ('/realdata/cash.csv', '/realdata/manifest.yaml', '/realdata/budget.yaml', '/data/position_info.json'):
            assert get(path)[0] == 404
    finally:
        get.stop()


def test_serve_needs_a_sign_in_choice(tmp_path):
    with pytest.raises(SystemExit):
        cli.main(['serve', '--db', str(tmp_path / 'x.db')])


def test_empty_key_is_refused(tmp_path, capsys):
    key = tmp_path / 'key'
    key.write_text('\n')
    assert cli.main(['stats', '--db', str(tmp_path / 'x.db'), '--key-file', str(key)]) == 1
    assert 'empty' in capsys.readouterr().err
    with pytest.raises(RuntimeError):
        db.connect(str(tmp_path / 'x.db'), key='')


def test_encrypted_database(tmp_path, mock_dir):
    pytest.importorskip('sqlcipher3')
    path = tmp_path / 'enc.db'
    conn = db.connect(str(path), key="k'ey")
    importer.import_folder(conn, str(mock_dir))
    conn.close()
    assert not path.read_bytes().startswith(b'SQLite format 3')
    for key in ('wrong', None):
        with pytest.raises(RuntimeError, match='cannot be opened'):
            db.connect(str(path), key=key)
    store = web.Store(str(path), key="k'ey")
    assert store.realdata('cash.csv').startswith('date,')
    store.close()


# --- market data ---

@pytest.fixture
def real_like(tmp_path, mock_dir):
    """A database with mock contents but without the mock mark, as real data would be."""
    conn = db.connect(str(tmp_path / 'r.db'))
    importer.import_folder(conn, str(mock_dir))
    conn.execute("DELETE FROM documents WHERE name = 'mock'")
    conn.commit()
    yield conn
    conn.close()


def fake_scripts(folder, **bodies):
    folder.mkdir(exist_ok=True)
    for name in refresh.SCRIPTS:
        body = bodies.get(name.removesuffix('.py').replace('-', '_'), '')
        (folder / name).write_text(
            'import json, os\nfrom pathlib import Path\n'
            "data = Path(os.environ['ADVANCEDPF_DATA_DIR']); out = Path(os.environ['ADVANCEDPF_GENERATED_DIR'])\n" + body)
    return str(folder)


def test_refresh_stores_results_and_survives_failures(real_like, tmp_path, capfd):
    path = str(tmp_path / 'market.db')

    def stored(name):
        return json.loads(market.get_document(market.connect(path), name) or 'null')

    scripts = fake_scripts(
        tmp_path / 's',
        fetch_prices="assert os.path.exists(os.environ['ADVANCEDPF_MARKET_DB'])",
        fetch_position_info="assert 'VTI' in (data / 'positions.csv').read_text(); (out / 'position_info.json').write_text('{\"VTI\": {\"name\": \"x\"}}')",
        fetch_position_holdings="print((data / 'positions.csv').read_text()); raise SystemExit(1)")
    worked, failed = refresh.refresh(real_like, path, scripts)
    assert worked == ['fetch-prices.py', 'fetch-position-info.py'] and failed == ['fetch-position-holdings.py']
    assert stored('position_info.json') == {'VTI': {'name': 'x'}}
    assert capfd.readouterr() == ('', '')  # tickers never reach the log

    scripts = fake_scripts(tmp_path / 's', fetch_position_info="(out / 'position_info.json').write_text('{}')")
    refresh.refresh(real_like, path, scripts)
    assert stored('position_info.json') == {'VTI': {'name': 'x'}}


def test_refresh_needs_real_data(tmp_path, db_path):
    empty = db.connect(str(tmp_path / 'e.db'))
    mock = db.connect(db_path)
    for conn in (empty, mock):
        assert not refresh.due(conn, str(tmp_path / 'm.db'), None, 0, 60)
        with pytest.raises(RuntimeError):
            refresh.refresh(conn, str(tmp_path / 'm.db'))
    assert db.is_empty(empty)


def test_when_a_refresh_is_due(real_like, tmp_path):
    day, path = 86400, str(tmp_path / 'm.db')
    assert refresh.due(real_like, path, None, 0, day)
    assert not refresh.due(real_like, path, 0, 60, day)
    assert refresh.due(real_like, path, 0, 3600, day)  # nothing stored yet: try again after an hour
    market.set_document(market.connect(path), 'sp500_returns.json', {})
    assert not refresh.due(real_like, path, 0, 3600, day)
    assert refresh.due(real_like, path, 0, day, day)


def test_real_fetch_scripts_read_and_write_the_folders_given(tmp_path):
    """With no inputs, the ones that need them do nothing and don't touch the repo's own folders."""
    import os
    import subprocess
    env = {**os.environ, 'ADVANCEDPF_DATA_DIR': str(tmp_path), 'ADVANCEDPF_GENERATED_DIR': str(tmp_path / 'out')}
    for name in ('fetch-position-info.py',):
        out = subprocess.run([sys.executable, os.path.join(refresh.SCRIPTS_DIR, name)], env=env,
                             capture_output=True, text=True)
        assert out.returncode == 0 and 'skipping' in out.stdout, name
    assert not (tmp_path / 'out').exists()
