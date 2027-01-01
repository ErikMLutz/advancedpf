"""fetch-position-holdings.py, without the network."""
import importlib.util
import os

import pytest

from conftest import REPO_ROOT

requests = pytest.importorskip('requests')
pytest.importorskip('yfinance')


class Reply:
    status_code = 200

    def __init__(self, items):
        self.items = items

    def raise_for_status(self):
        pass

    def json(self):
        return self.items


@pytest.fixture
def holdings(monkeypatch):
    spec = importlib.util.spec_from_file_location(
        'holdings', os.path.join(REPO_ROOT, 'scripts', 'fetch-position-holdings.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, 'FIGI_WAIT', 0)
    monkeypatch.setattr(module, 'fetch_vanguard_holdings', lambda ticker: None)
    return module


def test_ticker_lookups_go_out_in_tens_and_only_once(holdings, monkeypatch):
    sizes = []

    def post(url, json, timeout):
        sizes.append(len(json))
        return Reply([{'data': [{'ticker': f"T{job['idValue']}", 'marketSector': 'Equity'}]} for job in json])

    monkeypatch.setattr(holdings.requests, 'post', post)
    cusips = [str(n) for n in range(25)]
    assert holdings._cusips_to_tickers(cusips) == {c: f'T{c}' for c in cusips}
    assert sizes == [10, 10, 5]
    holdings._cusips_to_tickers(cusips)
    assert len(sizes) == 3


def test_us_listing_wins(holdings):
    listing = {'marketSector': 'Equity', 'figi': 'A', 'compositeFIGI': 'A'}
    assert holdings._figi_ticker([{**listing, 'ticker': 'ABROAD', 'exchCode': 'PE'},
                                  {**listing, 'ticker': 'HOME', 'exchCode': 'US'}]) == 'HOME'
    assert holdings._figi_ticker([]) is None


def test_a_refused_sec_lookup_falls_back(holdings, monkeypatch):
    def refuse(ticker):
        raise requests.HTTPError('400')

    monkeypatch.setattr(holdings, 'fetch_nport_holdings', refuse)
    monkeypatch.setattr(holdings, 'fetch_yfinance_holdings', lambda ticker: {'AAA': 0.1})
    assert holdings.fetch_holdings('FUND') == ({'AAA': 0.1}, 'yfinance')


def test_the_source_that_covers_more_wins(holdings, monkeypatch):
    monkeypatch.setattr(holdings, 'fetch_yfinance_holdings', lambda ticker: {'AAA': 0.1})
    monkeypatch.setattr(holdings, 'fetch_nport_holdings', lambda ticker: {'BBB': 0.001})
    assert holdings.fetch_holdings('FUND')[1] == 'yfinance'
    monkeypatch.setattr(holdings, 'fetch_nport_holdings', lambda ticker: {'AAA': 0.1, 'BBB': 0.5})
    assert holdings.fetch_holdings('FUND')[1] == 'nport'
