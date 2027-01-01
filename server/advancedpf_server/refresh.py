"""Market data: run the fetch-* scripts and keep what they find in the market database.

The scripts get the list of ticker symbols, and nothing from the private database. Their output
names tickers, so it's dropped: only script names and success or failure are reported.
"""
import csv
import json
import os
import subprocess
import sys
import tempfile
import threading
import time

from . import market
from .web import ROOT

SCRIPTS_DIR = os.path.join(ROOT, 'scripts')
SCRIPTS = {
    'fetch-prices.py': [],  # updates the market database itself
    'fetch-position-info.py': ['position_info.json'],
    'fetch-position-holdings.py': ['position_holdings.json', 'position_sectors.json'],
}
SCRIPT_TIMEOUT = 30 * 60
SHORTEST_WAIT = 60  # seconds between refreshes, however often the tickers change


def _keep_known(new, old):
    """A fetch that comes back empty must not wipe out what an earlier one found."""
    if not new:
        return old
    return {k: old[k] if v in (None, {}) and old.get(k) else v for k, v in new.items()}


def _keep_fuller(new, old):
    """When the full list of a fund's holdings can't be had, the script finds only the largest few. Keep the fuller list."""
    def covered(holdings):
        return sum((holdings or {}).values())
    return {k: old[k] if covered(v) < 0.7 * covered(old.get(k)) else v for k, v in _keep_known(new, old).items()}


def refresh(path, scripts_dir=SCRIPTS_DIR):
    """Run every script. Returns (names of those that worked, names of those that failed)."""
    worked, failed = [], []
    conn = market.connect(path)
    try:
        with tempfile.TemporaryDirectory(prefix='advancedpf-') as tmp:
            data_dir, out_dir = os.path.join(tmp, 'data'), os.path.join(tmp, 'out')
            os.makedirs(data_dir)
            os.makedirs(out_dir)
            # The scripts also run on their own, where they read the tickers from positions.csv.
            with open(os.path.join(data_dir, 'positions.csv'), 'w', newline='') as f:
                csv.writer(f).writerows([['position'], *([t] for t in market.get_tickers(conn))])

            env = {**os.environ, 'ADVANCEDPF_DATA_DIR': data_dir, 'ADVANCEDPF_GENERATED_DIR': out_dir,
                   'ADVANCEDPF_MARKET_DB': os.path.abspath(path), 'HOME': tmp, 'XDG_CACHE_HOME': os.path.join(tmp, 'cache')}
            for script, outputs in SCRIPTS.items():
                try:
                    subprocess.run([sys.executable, os.path.join(scripts_dir, script)], env=env, check=True,
                                   timeout=SCRIPT_TIMEOUT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    for name in outputs:
                        out = os.path.join(out_dir, name)
                        if os.path.exists(out):
                            with open(out) as f:
                                new = json.load(f)
                            old = json.loads(market.get_document(conn, name) or '{}')
                            keep = _keep_fuller if name == 'position_holdings.json' else _keep_known
                            market.set_document(conn, name, keep(new, old))
                    worked.append(script)
                except (subprocess.SubprocessError, OSError, ValueError):
                    failed.append(script)
    finally:
        conn.close()
    return worked, failed


def start_daily(path, hours):
    """Refresh in the background every `hours`, and when `wake()` is called. Returns `wake`.

    A failure is reported and never stops the server.
    """
    new_tickers = threading.Event()

    def loop():
        while True:
            new_tickers.clear()
            try:
                conn = market.connect(path)
                tickers = market.get_tickers(conn)
                conn.close()
                if tickers:
                    worked, failed = refresh(path)
                    print(f'market data: {len(worked)} script(s) worked; failed: {", ".join(failed) or "none"}', flush=True)
            except Exception as exc:
                print(f'market data: {type(exc).__name__}', file=sys.stderr, flush=True)
            time.sleep(SHORTEST_WAIT)
            new_tickers.wait(hours * 3600)

    threading.Thread(target=loop, daemon=True, name='market-data').start()
    return new_tickers.set
