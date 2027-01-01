#!/usr/bin/env python3
"""Fetch underlying holdings and sector weightings for positions.

Reads data/positions.csv for unique tickers.

Holdings sources (tried in order):
  1. Vanguard API  – full holdings with pagination (Vanguard ETFs)
  2. SEC N-PORT + OpenFIGI – top 250 holdings by weight from the fund's
     most recent NPORT-P filing; CUSIPs mapped to tickers via OpenFIGI

Outputs:
  web/data/position_holdings.json
    { "VTI": { "AAPL": 0.0589, ... }, "FBTC": {}, ... }
    Values are fractions (0.0589 = 5.89%). Empty dict = no holdings data
    (crypto ETF, individual stock, or no data available).

  web/data/position_sectors.json
    { "VTI": { "technology": 0.311, "financial services": 0.124, ... }, ... }
    Sector weightings per fund from yfinance, keyed by display name.

Requires: pip install yfinance requests
"""

import csv
import json
import math
import os
import random
import re
import time
import sys
import threading
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import requests
import yfinance as yf

BASE = Path(__file__).parent.parent
POSITIONS_CSV = Path(os.environ.get('ADVANCEDPF_DATA_DIR', BASE / 'data')) / 'positions.csv'
HOLDINGS_OUTPUT = Path(os.environ.get('ADVANCEDPF_GENERATED_DIR', BASE / 'web' / 'data')) / 'position_holdings.json'
SECTORS_OUTPUT = Path(os.environ.get('ADVANCEDPF_GENERATED_DIR', BASE / 'web' / 'data')) / 'position_sectors.json'

SEC_HEADERS = {'User-Agent': 'Mozilla/5.0 (compatible; personal-finance-dashboard; contact@example.com)'}
NPORT_NS = {'n': 'http://www.sec.gov/edgar/nport'}
# Look up the top N holdings from N-PORT: most of a broad fund's weight, in about a minute per fund
NPORT_HOLDING_LIMIT = 250
# OpenFIGI without an API key: 10 lookups per request, 25 requests per minute, for all threads together
FIGI_BATCH = 10
FIGI_WAIT = 2.5
# Stop looking up after this long and use yfinance for the rest, so the run always finishes: the server allows 30 minutes
FIGI_BUDGET = 15 * 60


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def get_positions():
    if not POSITIONS_CSV.exists():
        return []
    with open(POSITIONS_CSV, newline='') as f:
        reader = csv.DictReader(f)
        return sorted(set(row['position'] for row in reader if row.get('position')))


def format_sector(key):
    return key.replace('_', ' ')


# ---------------------------------------------------------------------------
# Source 1: Vanguard API
# ---------------------------------------------------------------------------

def fetch_vanguard_holdings(ticker):
    """
    Fetch full holdings from Vanguard's public ETF API with pagination.
    Returns {symbol: fraction} or None if ticker is not a Vanguard fund.
    """
    base_url = f'https://investor.vanguard.com/investment-products/etfs/profile/api/{ticker}/portfolio-holding/stock'
    try:
        r = requests.get(base_url, params={'start': 1, 'count': 500},
                         headers={'User-Agent': 'Mozilla/5.0'}, timeout=20)
        if not r.ok:
            return None
        data = r.json()
        total = data.get('size', 0)
        if total == 0:
            return None

        all_entities = list(data['fund']['entity'])
        start = 501
        while start <= total:
            r2 = requests.get(base_url, params={'start': start, 'count': 500},
                              headers={'User-Agent': 'Mozilla/5.0'}, timeout=20)
            if not r2.ok:
                break
            page = r2.json().get('fund', {}).get('entity', [])
            if not page:
                break
            all_entities.extend(page)
            start += 500

        result = {}
        for h in all_entities:
            symbol = h.get('ticker', '').strip()
            pct_str = h.get('percentWeight', '')
            if symbol and pct_str:
                try:
                    result[symbol] = float(pct_str) / 100
                except ValueError:
                    pass
        return result if result else None

    except Exception:
        return None


# ---------------------------------------------------------------------------
# Source 2: SEC N-PORT + OpenFIGI
# ---------------------------------------------------------------------------

_mf_ticker_map = None  # {ticker: (cik, series_id)}
_mf_ticker_map_lock = threading.Lock()
_print_lock = threading.Lock()


def tprint(*args, **kwargs):
    with _print_lock:
        print(*args, **kwargs)

def _load_mf_ticker_map():
    global _mf_ticker_map
    if _mf_ticker_map is not None:
        return _mf_ticker_map
    with _mf_ticker_map_lock:
        if _mf_ticker_map is not None:  # re-check after acquiring lock
            return _mf_ticker_map
        r = requests.get('https://www.sec.gov/files/company_tickers_mf.json',
                         headers=SEC_HEADERS, timeout=20)
        r.raise_for_status()
        data = r.json()
        fields = data['fields']
        cik_idx = fields.index('cik')
        series_idx = fields.index('seriesId')
        symbol_idx = fields.index('symbol')
        _mf_ticker_map = {
            row[symbol_idx]: (str(row[cik_idx]), row[series_idx])
            for row in data['data'] if row[symbol_idx]
        }
    return _mf_ticker_map


def _get_latest_nport_accession(series_id):
    """Return the accession number string for the most recent NPORT-P for a series."""
    url = (f'https://www.sec.gov/cgi-bin/browse-edgar'
           f'?action=getcompany&company=&CIK={series_id}'
           f'&type=NPORT-P&dateb=&owner=include&count=10')  # the SEC refuses anything below 10
    r = requests.get(url, headers=SEC_HEADERS, timeout=20)
    r.raise_for_status()
    # Accession numbers appear as 18-digit strings in the HTML
    matches = re.findall(r'(\d{18})', r.text)
    return matches[0] if matches else None


_figi_lock = threading.Lock()
_figi_cache = {}  # {cusip: ticker_or_None}; funds share many holdings
_figi_deadline = None


class LookupStopped(Exception):
    """Some of a fund's tickers couldn't be looked up, so its list of holdings would have holes."""


def _figi_lookup(batch):
    """Look up one batch, with one retry. Raises LookupStopped if that fails too."""
    global _figi_deadline
    if _figi_deadline is None:
        _figi_deadline = time.monotonic() + FIGI_BUDGET
    payload = [{'idType': 'ID_CUSIP', 'idValue': c} for c in batch]
    for wait_after_refusal in (60, None):
        if time.monotonic() > _figi_deadline:
            break
        status = None
        try:
            r = requests.post('https://api.openfigi.com/v3/mapping', json=payload, timeout=20)
            status = r.status_code
            r.raise_for_status()
            found = {c: _figi_ticker(item.get('data') or []) for c, item in zip(batch, r.json(), strict=True)}
            time.sleep(FIGI_WAIT)
            return found
        except Exception as e:  # also a reply that isn't what it should be
            tprint(f'    OpenFIGI: {type(e).__name__} {status or ""}')
        if status == 429 and wait_after_refusal is None:
            _figi_deadline = -math.inf  # still refused after a minute: leave it alone for this run
        time.sleep(wait_after_refusal if status == 429 and wait_after_refusal else FIGI_WAIT)
    raise LookupStopped


def _figi_ticker(matches):
    """Prefer the composite (primary) US equity entry, then any equity, then anything."""
    equities = [d for d in matches if d.get('marketSector') == 'Equity']
    primary = [d for d in equities if d.get('figi') == d.get('compositeFIGI')]
    american = [d for d in primary if d.get('exchCode') == 'US']
    best = american or primary or equities or matches
    return best[0].get('ticker') if best else None


def _cusips_to_tickers(cusips):
    """
    Map a list of CUSIPs to ticker symbols via the OpenFIGI API.
    Returns {cusip: ticker_or_None}. One fund at a time, to stay within the rate limit.
    """
    with _figi_lock:
        todo = [c for c in dict.fromkeys(cusips) if c not in _figi_cache]
        for i in range(0, len(todo), FIGI_BATCH):
            _figi_cache.update(_figi_lookup(todo[i:i + FIGI_BATCH]))
        return {c: _figi_cache[c] for c in cusips}


def fetch_nport_holdings(ticker):
    """
    Fetch holdings from the fund's most recent SEC NPORT-P filing.
    Maps CUSIPs to tickers via OpenFIGI.
    Returns {symbol_or_name: fraction} or None if not found.
    """
    ticker_map = _load_mf_ticker_map()
    if ticker not in ticker_map:
        return None

    cik, series_id = ticker_map[ticker]

    accession = _get_latest_nport_accession(series_id)
    if not accession:
        return None

    xml_url = f'https://www.sec.gov/Archives/edgar/data/{cik}/{accession}/primary_doc.xml'
    r = requests.get(xml_url, headers=SEC_HEADERS, timeout=60)
    if not r.ok:
        return None

    root = ET.fromstring(r.content)
    holdings = root.findall('.//n:invstOrSec', NPORT_NS)

    rows = []
    for h in holdings:
        pct = float(h.findtext('n:pctVal', namespaces=NPORT_NS) or 0)
        cusip = h.findtext('n:cusip', namespaces=NPORT_NS)
        name = h.findtext('n:name', namespaces=NPORT_NS) or ''
        if 0 < pct < math.inf:
            rows.append((pct, cusip, name))

    # Sort by weight descending, take top N
    rows.sort(key=lambda row: row[0], reverse=True)
    rows = rows[:NPORT_HOLDING_LIMIT]

    if not rows:
        return None

    # Map CUSIPs to tickers
    cusips = [c for _, c, _ in rows if c]
    tprint(f'    mapping {len(cusips)} CUSIPs via OpenFIGI...')
    cusip_to_ticker = _cusips_to_tickers(cusips)

    result = {}
    for pct, cusip, name in rows:
        ticker_symbol = cusip_to_ticker.get(cusip) if cusip else None
        if not ticker_symbol:
            continue  # skip holdings that can't be resolved to a ticker symbol
        result[ticker_symbol] = result.get(ticker_symbol, 0) + pct / 100  # pctVal is %, store as fraction

    return result


# ---------------------------------------------------------------------------
# Source 3: yfinance top holdings
# ---------------------------------------------------------------------------

def fetch_yfinance_holdings(ticker):
    """
    Fetch top holdings from yfinance fund data.
    Returns {symbol: fraction} or None if unavailable.
    Note: typically covers only the top 10-25 holdings by weight.
    """
    try:
        fd = yf.Ticker(ticker).funds_data
        th = fd.top_holdings
        if th is None or (hasattr(th, 'empty') and th.empty):
            return None
        result = {}
        for symbol, row in th.iterrows():
            # yfinance returns 'Holding Percent' as a fraction (e.g. 0.172 = 17.2%)
            pct = row.get('Holding Percent') if hasattr(row, 'get') else row['Holding Percent']
            if symbol and pct is not None and math.isfinite(float(pct)):
                result[str(symbol)] = float(pct)
        return result if result else None
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Sector weightings (yfinance)
# ---------------------------------------------------------------------------

def fetch_sector_weightings(ticker):
    """Returns {sector_name: weight} from yfinance fund data."""
    try:
        sw = yf.Ticker(ticker).funds_data.sector_weightings
        if not sw:
            return {}
        return {
            format_sector(k): float(v)
            for k, v in sw.items()
            if v and float(v) > 0
        }
    except Exception:
        return {}


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def fetch_holdings(ticker):
    """Try Vanguard API, SEC N-PORT, then yfinance top holdings."""
    vanguard = fetch_vanguard_holdings(ticker)
    if vanguard:
        return vanguard, 'vanguard'

    try:
        nport = fetch_nport_holdings(ticker)
    except Exception as e:  # whatever goes wrong with one fund, the others still get theirs
        tprint(f'  {ticker}: N-PORT lookup failed ({type(e).__name__}), trying yfinance')
        nport = None
    yfin = fetch_yfinance_holdings(ticker)
    # Holdings without a known ticker are left out, so N-PORT can cover less than yfinance's top 10
    if nport and sum(nport.values()) >= sum((yfin or {}).values()):
        return nport, 'nport'
    if yfin:
        return yfin, 'yfinance'

    return {}, 'none'


def keep_fuller(holdings, source, existing):
    """A full list always counts. Without one there are only the largest few, so an earlier, longer list stays."""
    existing = existing or {}
    longer = len(existing) > len(holdings) and sum(existing.values()) > sum(holdings.values())
    return existing if longer and source not in ('vanguard', 'nport') else holdings


def main():
    positions = get_positions()
    if not positions:
        print('  no positions.csv found or file is empty, skipping')
        return

    print(f'Fetching holdings and sector weightings for {len(positions)} position(s)...')

    existing_holdings = {}
    if HOLDINGS_OUTPUT.exists():
        with open(HOLDINGS_OUTPUT) as f:
            existing_holdings = json.load(f)

    existing_sectors = {}
    if SECTORS_OUTPUT.exists():
        with open(SECTORS_OUTPUT) as f:
            existing_sectors = json.load(f)

    holdings_result = {}
    sectors_result = {}

    def process_ticker(ticker):
        holdings, source = fetch_holdings(ticker)
        holdings = keep_fuller(holdings, source, existing_holdings.get(ticker))
        sectors = fetch_sector_weightings(ticker) or existing_sectors.get(ticker) or {}
        if holdings:
            coverage = sum(holdings.values()) * 100
            tprint(f'  {ticker}: {len(holdings)} holdings ({coverage:.0f}% coverage) via {source}'
                   + (f', {len(sectors)} sectors' if sectors else ''))
        else:
            tprint(f'  {ticker}: no holdings data (crypto ETF, direct stock, or unsupported)'
                   + (f', {len(sectors)} sectors' if sectors else ''))
        return ticker, holdings, sectors

    random.shuffle(positions)  # if time runs out, it isn't the same funds that miss out every day
    with ThreadPoolExecutor(max_workers=6) as executor:
        futures = {executor.submit(process_ticker, t): t for t in positions}
        for future in as_completed(futures):
            ticker, holdings, sectors = future.result()
            holdings_result[ticker] = holdings
            sectors_result[ticker] = sectors

    HOLDINGS_OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with open(HOLDINGS_OUTPUT, 'w') as f:
        json.dump(holdings_result, f, indent=2)
    print(f'\nwrote {len(holdings_result)} entries to web/data/position_holdings.json')

    with open(SECTORS_OUTPUT, 'w') as f:
        json.dump(sectors_result, f, indent=2)
    print(f'wrote {len(sectors_result)} entries to web/data/position_sectors.json')


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print(f'error: {e}', file=sys.stderr)
        sys.exit(1)
