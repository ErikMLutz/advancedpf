"""The readable database: ticker symbols, their daily prices, and fund details.

Kept apart from the private database so it's easy to see that nothing private is in it: no
accounts, amounts, share counts or dates of Erik's. It holds only public market data, and the
list of symbols to look up. Plain SQLite, never encrypted.

Prices are the closing price as traded that day, so a stored price never changes and an update
only has to ask for the days since the last one. (Yahoo rewrites its history after every stock
split; that is undone here, see `as_traded`.)
"""
import datetime as dt
import glob
import json
import math
import os
import re
import sqlite3

FIRST_DAY = '2014-01-01'  # how far back a new ticker's history goes
INDEX = '^GSPC'           # the S&P 500
FIRST_INDEX_YEAR = 2020
# What the web server will hand out, besides prices
DOCUMENTS = ['sp500_returns.json', 'position_info.json', 'position_holdings.json', 'position_sectors.json']

# Anything else is not stored, so an account name or note can't end up here by mistake.
TICKER_RE = re.compile(r'[A-Z0-9^][A-Z0-9.=-]{0,14}')
DAY_RE = re.compile(r'\d{4}-\d{2}-\d{2}')

SCHEMA = '''
CREATE TABLE tickers (ticker TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE prices (
    ticker  TEXT NOT NULL,
    date    TEXT NOT NULL,      -- YYYY-MM-DD
    close   REAL NOT NULL,      -- as traded that day
    PRIMARY KEY (ticker, date)
) WITHOUT ROWID;
CREATE TABLE documents (
    name        TEXT PRIMARY KEY,
    content     TEXT NOT NULL,  -- JSON
    updated_at  TEXT NOT NULL
) WITHOUT ROWID;
'''


def connect(path, check_same_thread=True):
    conn = sqlite3.connect(path, timeout=30, check_same_thread=check_same_thread)
    version = conn.execute('PRAGMA user_version').fetchone()[0]
    if version == 0:
        conn.executescript(f'BEGIN; {SCHEMA} PRAGMA user_version = 1; COMMIT;')
    elif version > 1:
        raise RuntimeError(f'market database version {version} is newer than this code')
    return conn


def is_ticker(text):
    return isinstance(text, str) and TICKER_RE.fullmatch(text) is not None


def set_tickers(conn, tickers):
    """Replace the list of symbols to look up. Returns how many were refused as not a ticker."""
    good = {t for t in tickers if is_ticker(t)}
    with conn:
        conn.execute('DELETE FROM tickers')
        conn.executemany('INSERT INTO tickers VALUES (?)', [(t,) for t in sorted(good)])
    return len(set(tickers) - good)


def get_tickers(conn):
    return [row[0] for row in conn.execute('SELECT ticker FROM tickers ORDER BY ticker')]


def get_document(conn, name):
    row = conn.execute('SELECT content FROM documents WHERE name = ?', (name,)).fetchone()
    return row[0] if row else None


def set_document(conn, name, content):
    if name not in DOCUMENTS:
        raise ValueError('unknown market data file')
    with conn:
        conn.execute("INSERT INTO documents VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) ON CONFLICT (name)"
                     ' DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at',
                     (name, json.dumps(content)))


def stock_income_tickers(budget):
    """The tickers of the RSU and ESPP entries in budget.yaml. Nothing else in it is used."""
    tickers = set()
    for year in ((budget or {}).get('budgets') or {}).values():
        income = (year or {}).get('income') or {}
        for name in ('rsu', 'RSU', 'espp', 'ESPP'):
            tickers |= {entry['ticker'] for entry in income.get(name) or []}
    return tickers


# --- Prices ---

def get_prices(conn, ticker):
    """Date -> closing price, oldest first."""
    return dict(conn.execute('SELECT date, close FROM prices WHERE ticker = ? ORDER BY date', (ticker,)))


def set_prices(conn, ticker, prices):
    """Add or correct days. The other days stay as they are."""
    if not is_ticker(ticker) or not all(DAY_RE.fullmatch(day) for day in prices):
        raise ValueError('not a ticker with daily prices')
    with conn:
        conn.executemany('INSERT INTO prices VALUES (?, ?, ?) ON CONFLICT (ticker, date) DO UPDATE SET close = excluded.close',
                         [(ticker, day, float(close)) for day, close in prices.items()])


def as_traded(rows):
    """Undo Yahoo's split adjustment.

    rows: (date, close, split ratio or 0) per day, oldest first. Yahoo divides every price before
    a 2-for-1 split by 2, so multiply each price by the splits that came after it.
    """
    factor, prices = 1.0, []
    for day, close, split in reversed(rows):
        if close is not None and not math.isnan(close):
            prices.append((day, round(close * factor, 4)))
        if split:
            factor *= split
    return dict(reversed(prices))


def update_prices(conn, fetch):
    """Bring every ticker's history, and the S&P 500's, up to date. Returns (days stored, tickers that failed).

    fetch(ticker, first_day): rows for `as_traded`, from first_day until today. The last stored day is
    asked for again, because it may have been stored before the market closed.
    """
    days, failed = 0, 0
    for ticker in [INDEX, *get_tickers(conn)]:
        last = conn.execute('SELECT MAX(date) FROM prices WHERE ticker = ?', (ticker,)).fetchone()[0]
        try:
            prices = as_traded(fetch(ticker, last or FIRST_DAY))
            if not prices and not last:
                raise ValueError('no prices found')
            set_prices(conn, ticker, prices)
            days += len(prices)
        except Exception:  # one unknown or delisted symbol must not stop the others
            failed += 1
    returns = index_returns(conn)
    if returns:
        set_document(conn, 'sp500_returns.json', returns)
    return days, failed


def index_returns(conn):
    """The S&P 500's change per year in percent, from the last close of one December to the next."""
    last_close = {int(day[:4]): close for day, close in get_prices(conn, INDEX).items() if day[5:7] == '12'}
    return {str(year): round((close / last_close[year - 1] - 1) * 100, 1) for year, close in last_close.items()
            if year >= FIRST_INDEX_YEAR and year - 1 in last_close}


def fetch_yahoo(ticker, first_day):
    import yfinance
    end = dt.date.today() + dt.timedelta(days=1)
    df = yfinance.Ticker(ticker).history(start=first_day, end=end.isoformat(), auto_adjust=False, actions=True)
    return [(day.strftime('%Y-%m-%d'), float(close), float(split))
            for day, close, split in zip(df.index, df['Close'], df['Stock Splits'])]


def load_folder(conn, folder):
    """Store market data files, as the mock data generator writes them. Returns how many."""
    paths = [os.path.join(folder, name) for name in DOCUMENTS]
    paths = [p for p in paths if os.path.exists(p)] + sorted(glob.glob(os.path.join(folder, 'prices', '*.json')))
    for path in paths:
        name = os.path.basename(path)
        with open(path) as f:
            content = json.load(f)
        if name in DOCUMENTS:
            set_document(conn, name, content)
        else:
            set_prices(conn, name.removesuffix('.json'), content)
    return len(paths)
