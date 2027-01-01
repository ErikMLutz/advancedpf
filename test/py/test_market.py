"""The readable market database, with a stand-in for Yahoo."""
import os
import sqlite3
import subprocess
import sys

import pytest

from advancedpf_server import db, importer, market, refresh
from conftest import REPO_ROOT


@pytest.fixture
def conn(tmp_path):
    c = market.connect(str(tmp_path / 'market.db'))
    yield c
    c.close()


def test_only_tickers_are_stored(conn):
    assert market.set_tickers(conn, ['VTI', 'BRK-B', '^GSPC', 'FXAIX', '/mock/checking', 'my savings', 'vti', '12345.67/x', '', None, '../x']) == 7
    assert market.get_tickers(conn) == ['BRK-B', 'FXAIX', 'VTI', '^GSPC']
    for ticker, prices in (('/mock/checking', {'2025-01-02': 1}), ('VTI', {'note': 1})):
        with pytest.raises(ValueError):
            market.set_prices(conn, ticker, prices)
    with pytest.raises(ValueError):
        market.set_document(conn, 'budget.json', {})


def test_only_the_days_since_the_last_update_are_fetched(conn):
    market.set_tickers(conn, ['AAA', 'GONE'])
    asked = []

    def yahoo(rows):
        def fetch(ticker, first_day):
            asked.append((ticker, first_day))
            if ticker == 'GONE':
                raise RuntimeError('delisted')
            return [r for r in rows if r[0] >= first_day]
        return fetch

    day1 = [('2025-12-30', 10.0, 0), ('2025-12-31', 11.0, 0)]
    assert market.update_prices(conn, yahoo(day1)) == (4, 1)
    assert set(asked) == {(t, market.FIRST_DAY) for t in (market.INDEX, 'AAA', 'GONE')}

    # The last day is asked for again and corrected: the market was still open.
    asked.clear()
    day2 = [('2025-12-30', 99.0, 0), ('2025-12-31', 12.0, 0), ('2026-01-02', 13.0, 0)]
    market.update_prices(conn, yahoo(day2))
    assert ('AAA', '2025-12-31') in asked and ('GONE', market.FIRST_DAY) in asked
    assert market.get_prices(conn, 'AAA') == {'2025-12-30': 10.0, '2025-12-31': 12.0, '2026-01-02': 13.0}


def test_prices_are_as_traded_whenever_they_were_fetched(conn):
    """A 2-for-1 split on Jan 6: 100 before, 50 after. Yahoo then shows 50 for the days before too."""
    market.set_tickers(conn, ['AAA'])
    market.update_prices(conn, lambda t, d: [('2026-01-02', 100.0, 0), ('2026-01-05', 100.0, 0)])
    market.update_prices(conn, lambda t, d: [('2026-01-05', 50.0, 0), ('2026-01-06', 51.0, 2.0), ('2026-01-07', float('nan'), 0)])
    in_steps = market.get_prices(conn, 'AAA')
    at_once = market.as_traded([('2026-01-02', 50.0, 0), ('2026-01-05', 50.0, 0), ('2026-01-06', 51.0, 2.0)])
    assert in_steps == at_once == {'2026-01-02': 100.0, '2026-01-05': 100.0, '2026-01-06': 51.0}


def test_index_returns(conn):
    market.set_prices(conn, market.INDEX, {'2019-12-31': 100, '2020-06-30': 50, '2020-12-30': 1, '2020-12-31': 110, '2021-12-31': 99, '2022-05-02': 5})
    assert market.index_returns(conn) == {'2020': 10.0, '2021': -10.0}


def test_nothing_private_reaches_the_market_database(tmp_path, mock_dir):
    """Fill it the way the server does, from a full private database, and look through every byte."""
    private = db.connect(str(tmp_path / 'p.db'))
    importer.import_folder(private, str(mock_dir))
    private.execute("DELETE FROM documents WHERE name = 'mock'")
    private.commit()
    path = str(tmp_path / 'market.db')
    scripts = tmp_path / 'scripts'
    scripts.mkdir()
    # Each script keeps a copy of everything it was given.
    for name in refresh.SCRIPTS:
        (scripts / name).write_text('import os, pathlib\nd = pathlib.Path(os.environ["ADVANCEDPF_DATA_DIR"])\n'
                                    f'open({str(tmp_path / "given.txt")!r}, "a").write("".join(p.name + p.read_text() for p in d.iterdir()))\n')
    worked, failed = refresh.refresh(private, path, str(scripts))
    assert len(worked) == len(refresh.SCRIPTS) and not failed
    assert 'MOCKCO' in market.get_tickers(market.connect(path)) and 'VTI' in market.get_tickers(market.connect(path))

    seen = (tmp_path / 'given.txt').read_text() + '\n'.join(sqlite3.connect(path).iterdump())
    accounts = [r[0] for r in private.execute('SELECT name FROM accounts')]
    amounts = [str(r[0]).removesuffix('.0') for r in private.execute('SELECT value FROM balances WHERE abs(value) > 1000')]
    assert len(accounts) > 5 and len(amounts) > 100
    assert not [x for x in accounts + amounts if x in seen]
    private.close()


FAKE_YAHOO = '''
import datetime as dt
class Ticker:
    def __init__(self, symbol): pass
    def history(self, start, end, auto_adjust, actions):
        assert auto_adjust is False and actions is True
        class Frame(dict):
            index = [dt.datetime(2024, 12, 31), dt.datetime(2025, 12, 31)]
        return Frame({'Close': [100.0, 120.0], 'Stock Splits': [0.0, 0.0]})
'''


def test_script_writes_the_files_the_local_dashboard_reads(tmp_path, mock_dir):
    (tmp_path / 'yfinance.py').write_text(FAKE_YAHOO)
    out = tmp_path / 'out'
    run = subprocess.run([sys.executable, os.path.join(REPO_ROOT, 'scripts', 'fetch-prices.py')], capture_output=True, text=True,
                         env={**os.environ, 'PYTHONPATH': str(tmp_path), 'ADVANCEDPF_DATA_DIR': str(mock_dir), 'ADVANCEDPF_GENERATED_DIR': str(out)})
    assert run.returncode == 0, run.stderr
    assert (out / 'prices' / 'MOCKCO.json').read_text() == '{"2024-12-31": 100.0, "2025-12-31": 120.0}'
    assert (out / 'sp500_returns.json').read_text() == '{"2025": 20.0}'
