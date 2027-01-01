"""Ask the real outside services for market data, the way the hosted app does, and check that the answers make sense.

Needs the network and takes a few minutes, so it isn't part of `just test`. Run it with `just test-live`.
The tickers are well-known public examples. Never put the owner's in here.
"""
import json
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, 'server'))
from advancedpf_server import market, refresh  # noqa: E402

FUNDS, STOCK = ['IVV', 'QQQ'], 'AAPL'


def main():
    problems = []

    def check(ok, what):
        print('ok  ' if ok else 'FAIL', what, flush=True)
        if not ok:
            problems.append(what)

    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'market.db')
        conn = market.connect(path)
        market.set_tickers(conn, [*FUNDS, STOCK])
        worked, failed = refresh.refresh(path)
        check(not failed, f'every script works; failed: {", ".join(failed) or "none"}')

        def stored(name):
            return json.loads(market.get_document(conn, name) or '{}')

        holdings, sectors, info = (stored(f'position_{n}.json') for n in ('holdings', 'sectors', 'info'))
        for fund in FUNDS:
            covered = sum(holdings.get(fund, {}).values())
            check(0.7 < covered < 1.05, f'{fund}: the holdings cover {covered:.0%} of the fund')
            check(0.9 < sum(sectors.get(fund, {}).values()) < 1.1, f'{fund}: the sectors add up to about 100%')
        for ticker in [*FUNDS, STOCK]:
            check(info.get(ticker), f'{ticker}: has details')
            days = conn.execute('SELECT COUNT(*) FROM prices WHERE ticker = ?', (ticker,)).fetchone()[0]
            check(days > 200, f'{ticker}: {days} days of prices')
        check(stored('sp500_returns.json'), 'S&P 500 returns')
        conn.close()
    sys.exit(1 if problems else 0)


if __name__ == '__main__':
    main()
