"""Market data: run the fetch-* scripts and keep what they write in the database.

The scripts read positions.csv and budget.yaml and write JSON. Some of that JSON is
private (budget.json has income totals), so it's stored in the database, not in a folder.
The scripts work in a temporary folder that is deleted afterwards; in the container that
folder is in memory. Their output names tickers, so it's dropped: only script names and
success or failure are reported.
"""
import json
import os
import subprocess
import sys
import tempfile
import threading
import time

from . import db, exporter
from .web import ROOT

SCRIPTS_DIR = os.path.join(ROOT, 'scripts')
SCRIPTS = {
    'fetch-index-returns.py': ['sp500_returns.json'],
    'fetch-position-info.py': ['position_info.json'],
    'fetch-position-holdings.py': ['position_holdings.json', 'position_sectors.json'],
    'fetch-budget-data.py': ['budget.json'],
}
SCRIPT_TIMEOUT = 30 * 60


def _keep_known(new, old):
    """A fetch that comes back empty must not wipe out what an earlier one found."""
    if not new:
        return old
    return {k: old[k] if v in (None, {}) and old.get(k) else v for k, v in new.items()}


def refresh(conn, scripts_dir=SCRIPTS_DIR):
    """Run every script. Returns (updated file names, failed script names)."""
    if db.is_empty(conn):
        raise RuntimeError('the database has no data yet; import it first')
    if db.is_mock(conn):
        raise RuntimeError('the database holds mock data, whose tickers are made up; nothing to fetch')
    updated, failed = {}, []
    with tempfile.TemporaryDirectory(prefix='advancedpf-') as tmp:
        data_dir, out_dir = os.path.join(tmp, 'data'), os.path.join(tmp, 'out')
        os.makedirs(data_dir)
        os.makedirs(out_dir)
        if exporter.has_csv(conn, 'positions.csv'):
            with open(os.path.join(data_dir, 'positions.csv'), 'w', newline='') as f:
                f.write(exporter.export_csv(conn, 'positions.csv'))
        budget = exporter.export_budget(conn)
        if budget is not None:
            with open(os.path.join(data_dir, 'budget.yaml'), 'w') as f:
                f.write(budget)

        env = {**os.environ, 'ADVANCEDPF_DATA_DIR': data_dir, 'ADVANCEDPF_GENERATED_DIR': out_dir,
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
                        old = json.loads(db.get_document(conn, f'generated:{name}') or '{}')
                        updated[name] = _keep_known(new, old)
            except (subprocess.SubprocessError, OSError, ValueError):
                failed.append(script)

    with conn:
        for name, content in updated.items():
            db.set_document(conn, f'generated:{name}', json.dumps(content))
        conn.execute('INSERT INTO audit_log (actor, action, detail_json) VALUES (?,?,?)',
                     ('refresh', 'market data', json.dumps({'updated': sorted(updated), 'failed': failed})))
    return sorted(updated), failed


def due(conn, last_try, now, every):
    """Time to refresh? Also soon after an import, which clears the stored market data."""
    if db.is_empty(conn) or db.is_mock(conn):
        return False  # nothing to look up, or made-up tickers
    if last_try is None or now - last_try >= every:
        return True
    return db.get_document(conn, 'generated:sp500_returns.json') is None and now - last_try >= 3600


def start_daily(path, key, hours):
    """Refresh in the background every `hours`. A failure is reported and never stops the server."""
    def loop():
        last_try = None
        while True:
            try:
                conn = db.connect(path, key=key)
                try:
                    if due(conn, last_try, time.monotonic(), hours * 3600):
                        last_try = time.monotonic()
                        updated, failed = refresh(conn)
                        print(f'market data: {len(updated)} file(s) updated; failed: {", ".join(failed) or "none"}',
                              flush=True)
                finally:
                    conn.close()
            except Exception as exc:
                print(f'market data: {type(exc).__name__}', file=sys.stderr, flush=True)
            time.sleep(600)

    threading.Thread(target=loop, daemon=True, name='market-data').start()
