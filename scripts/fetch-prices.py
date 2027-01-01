#!/usr/bin/env python3
"""Fetch daily closing prices, for only the days since the last run.

The history is kept in market.db (see server/advancedpf_server/market.py). Covers the S&P 500, every
ticker in data/positions.csv, and the stock income (RSU and ESPP) in data/budget.yaml. What that
income adds up to is worked out in the browser (web/js/stockIncome.js).

Without ADVANCEDPF_MARKET_DB, the database is web/data/market.db, and the files the dashboard
reads are written next to it: sp500_returns.json and prices/TICKER.json.
With it (the server), only the database is updated, for the tickers it lists.

Requires: pip install yfinance pyyaml
"""
import csv
import json
import os
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE / 'server'))
from advancedpf_server import market  # noqa: E402

DATA_DIR = Path(os.environ.get('ADVANCEDPF_DATA_DIR', BASE / 'data'))
GENERATED_DIR = Path(os.environ.get('ADVANCEDPF_GENERATED_DIR', BASE / 'web' / 'data'))
SERVER_DB = os.environ.get('ADVANCEDPF_MARKET_DB')


def tickers_in_files():
    import yaml
    tickers = set()
    if (DATA_DIR / 'positions.csv').exists():
        with open(DATA_DIR / 'positions.csv', newline='') as f:
            tickers |= {row['position'] for row in csv.DictReader(f) if row.get('position')}
    if (DATA_DIR / 'budget.yaml').exists():
        with open(DATA_DIR / 'budget.yaml') as f:
            tickers |= market.stock_income_tickers(yaml.safe_load(f))
    return tickers


def main():
    print('Fetching prices...')
    if not SERVER_DB:
        GENERATED_DIR.mkdir(parents=True, exist_ok=True)
    conn = market.connect(SERVER_DB or str(GENERATED_DIR / 'market.db'))
    if not SERVER_DB:
        market.set_tickers(conn, tickers_in_files())
    days, failed = market.update_prices(conn, market.fetch_yahoo)
    print(f'  {days} prices stored' + (f'; {failed} ticker(s) failed' if failed else ''))
    if not SERVER_DB:
        (GENERATED_DIR / 'prices').mkdir(exist_ok=True)
        for ticker in market.get_tickers(conn):
            (GENERATED_DIR / 'prices' / f'{ticker}.json').write_text(json.dumps(market.get_prices(conn, ticker)))
        returns = market.get_document(conn, 'sp500_returns.json')
        if returns:
            (GENERATED_DIR / 'sp500_returns.json').write_text(returns)
    conn.close()
    return 1 if failed else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as e:
        print(f'error: {e}', file=sys.stderr)
        sys.exit(1)
