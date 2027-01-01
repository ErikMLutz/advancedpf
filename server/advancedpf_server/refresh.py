"""Market data: run the fetch-* scripts and keep what they find in the market database.

The scripts get a list of ticker symbols and nothing else from the private database: no accounts,
amounts or dates. Their output names tickers, so it's dropped: only script names and success or
failure are reported.
"""
import csv
import json
import os
import subprocess
import sys
import tempfile
import threading
import time

from . import db, exporter, market
from .web import ROOT

SCRIPTS_DIR = os.path.join(ROOT, 'scripts')
SCRIPTS = {
    'fetch-prices.py': [],  # updates the market database itself
    'fetch-position-info.py': ['position_info.json'],
    'fetch-position-holdings.py': ['position_holdings.json', 'position_sectors.json'],
}
SCRIPT_TIMEOUT = 30 * 60


def _keep_known(new, old):
    """A fetch that comes back empty must not wipe out what an earlier one found."""
    if not new:
        return old
    return {k: old[k] if v in (None, {}) and old.get(k) else v for k, v in new.items()}


def sync_tickers(conn, market_conn):
    """Tell the market database which symbols to look up. Returns those held as positions."""
    held = {row[0] for row in conn.execute('SELECT DISTINCT position FROM positions')}
    market.set_tickers(market_conn, held | market.stock_income_tickers(exporter.budget_dict(conn)))
    return sorted(t for t in held if market.is_ticker(t))


def refresh(conn, market_path, scripts_dir=SCRIPTS_DIR):
    """Run every script. Returns (names of those that worked, names of those that failed)."""
    if db.is_empty(conn):
        raise RuntimeError('the database has no data yet; import it first')
    if db.is_mock(conn):
        raise RuntimeError('the database holds mock data, whose tickers are made up; nothing to fetch')
    worked, failed = [], []
    market_conn = market.connect(market_path)
    try:
        held = sync_tickers(conn, market_conn)
        with tempfile.TemporaryDirectory(prefix='advancedpf-') as tmp:
            data_dir, out_dir = os.path.join(tmp, 'data'), os.path.join(tmp, 'out')
            os.makedirs(data_dir)
            os.makedirs(out_dir)
            with open(os.path.join(data_dir, 'positions.csv'), 'w', newline='') as f:
                csv.writer(f).writerows([['position'], *([t] for t in held)])

            env = {**os.environ, 'ADVANCEDPF_DATA_DIR': data_dir, 'ADVANCEDPF_GENERATED_DIR': out_dir,
                   'ADVANCEDPF_MARKET_DB': os.path.abspath(market_path),
                   'HOME': tmp, 'XDG_CACHE_HOME': os.path.join(tmp, 'cache')}
            for script, outputs in SCRIPTS.items():
                try:
                    subprocess.run([sys.executable, os.path.join(scripts_dir, script)], env=env, check=True,
                                   timeout=SCRIPT_TIMEOUT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    for name in outputs:
                        path = os.path.join(out_dir, name)
                        if os.path.exists(path):
                            with open(path) as f:
                                new = json.load(f)
                            old = json.loads(market.get_document(market_conn, name) or '{}')
                            market.set_document(market_conn, name, _keep_known(new, old))
                    worked.append(script)
                except (subprocess.SubprocessError, OSError, ValueError):
                    failed.append(script)
    finally:
        market_conn.close()

    with conn:
        conn.execute('INSERT INTO audit_log (actor, action, detail_json) VALUES (?,?,?)',
                     ('refresh', 'market data', json.dumps({'worked': worked, 'failed': failed})))
    return worked, failed


def due(conn, market_path, last_try, now, every):
    """Time to refresh? Sooner while there is no market data yet."""
    if db.is_empty(conn) or db.is_mock(conn):
        return False  # nothing to look up, or made-up tickers
    if last_try is None or now - last_try >= every:
        return True
    market_conn = market.connect(market_path)
    try:
        return market.get_document(market_conn, 'sp500_returns.json') is None and now - last_try >= 3600
    finally:
        market_conn.close()


def start_daily(path, key, hours, market_path):
    """Refresh in the background every `hours`. A failure is reported and never stops the server."""
    def loop():
        last_try = None
        while True:
            try:
                conn = db.connect(path, key=key)
                try:
                    if due(conn, market_path, last_try, time.monotonic(), hours * 3600):
                        last_try = time.monotonic()
                        worked, failed = refresh(conn, market_path)
                        print(f'market data: {len(worked)} script(s) worked; failed: {", ".join(failed) or "none"}',
                              flush=True)
                finally:
                    conn.close()
            except Exception as exc:
                print(f'market data: {type(exc).__name__}', file=sys.stderr, flush=True)
            time.sleep(600)

    threading.Thread(target=loop, daemon=True, name='market-data').start()
