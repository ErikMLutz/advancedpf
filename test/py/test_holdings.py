"""fetch-position-holdings.py, without the network."""
import importlib.util
import json
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import pytest
import requests

from conftest import REPO_ROOT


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
    module.waits = []  # the waits the script asks for, without waiting
    monkeypatch.setattr(module, 'time', SimpleNamespace(sleep=module.waits.append, monotonic=lambda: sum(module.waits)))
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


def test_sec_filing_lookup(holdings, monkeypatch):
    rows = '<invstOrSec><name>X</name><pctVal>0.2</pctVal></invstOrSec><invstOrSec><name>X</name><cusip>INF</cusip><pctVal>inf</pctVal></invstOrSec>' + ''.join(f'<invstOrSec><name>N{n}</name><cusip>C{n}</cusip><pctVal>{n / 1000}</pctVal></invstOrSec>'
                   for n in range(1, 301))
    filing = f'<edgarSubmission xmlns="http://www.sec.gov/edgar/nport">{rows}</edgarSubmission>'

    def get(url, **kwargs):
        reply = requests.Response()
        reply.status_code = 200
        query = parse_qs(urlparse(url).query)
        if 'company_tickers_mf' in url:
            body = json.dumps({'fields': ['cik', 'seriesId', 'symbol'], 'data': [[1, 'S1', 'FUND']]})
        elif 'browse-edgar' in url:
            if int(query['count'][0]) < 10:
                reply.status_code = 400
            body = '000000000000000001'
        else:
            body = filing
        reply._content = body.encode()
        return reply

    monkeypatch.setattr(holdings.requests, 'get', get)
    monkeypatch.setattr(holdings, '_cusips_to_tickers', lambda cusips: {c: c for c in cusips})
    found = holdings.fetch_nport_holdings('FUND')
    assert len(found) == 249  # one of the top 250 has no CUSIP
    assert found['C300'] == pytest.approx(0.003)
    assert 'C50' not in found and 'INF' not in found


def answers(holdings, monkeypatch, replies):
    """OpenFIGI gives these replies in turn, then good ones: a status, or a body that came with a 200."""
    calls = []

    def post(url, json, timeout):
        assert timeout <= 30
        calls.append([job['idValue'] for job in json])
        reply, now = requests.Response(), replies.pop(0) if replies else 200
        reply.status_code = now if isinstance(now, int) else 200
        good = [{'data': [{'ticker': 'T' + job['idValue']}]} for job in json]
        reply.json = lambda: good if isinstance(now, int) else now
        return reply

    monkeypatch.setattr(holdings.requests, 'post', post)
    return calls


CUSIPS = [str(n) for n in range(20)]
FOUND = {c: f'T{c}' for c in CUSIPS}


def test_lookups_are_paced_and_a_refused_one_is_tried_again(holdings, monkeypatch):
    calls = answers(holdings, monkeypatch, [429, 200, 500])
    assert holdings._cusips_to_tickers(CUSIPS) == FOUND
    assert calls == [CUSIPS[:10], CUSIPS[:10], CUSIPS[10:], CUSIPS[10:]]
    wait = holdings.FIGI_WAIT
    assert wait >= 60 / 25
    assert holdings.waits == [60, wait, wait, wait]


@pytest.mark.parametrize('bad', [500, {'error': 'x'}, ['x'], [{'data': ['x']}] * 10, []])
def test_a_list_with_holes_is_not_used(holdings, monkeypatch, bad):
    answers(holdings, monkeypatch, [200, bad, bad])
    with pytest.raises(holdings.LookupStopped):
        holdings._cusips_to_tickers(CUSIPS)
    assert holdings._cusips_to_tickers(CUSIPS) == FOUND  # nothing wrong was remembered


def test_a_security_nobody_knows_is_left_without_a_ticker(holdings, monkeypatch):
    answers(holdings, monkeypatch, [[{'data': None}, {'warning': 'No identifier found.'}]])
    assert holdings._cusips_to_tickers(['1', '2']) == {'1': None, '2': None}


def test_lookups_stop_when_still_refused_or_out_of_time(holdings, monkeypatch):
    calls = answers(holdings, monkeypatch, [429, 429])
    for _ in range(5):
        with pytest.raises(holdings.LookupStopped):
            holdings._cusips_to_tickers(CUSIPS)
    assert len(calls) == 2


def test_the_whole_run_fits_in_the_time_the_server_allows(holdings, monkeypatch):
    calls = answers(holdings, monkeypatch, [])
    for fund in range(60):
        try:
            holdings._cusips_to_tickers([f'{fund}-{n}' for n in range(250)])
        except holdings.LookupStopped:
            pass
    assert len(calls) > 100
    assert sum(holdings.waits) < 20 * 60


def test_funds_share_one_lookup_at_a_time(holdings, monkeypatch):
    posts = []
    second_post = threading.Event()

    def post(url, json, timeout):
        posts.append(json)
        if len(posts) > 1:
            second_post.set()
        second_post.wait(0.2)  # room for another thread to barge in
        return Reply([{'data': [{'ticker': 'T'}]} for _ in json])

    monkeypatch.setattr(holdings.requests, 'post', post)
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(holdings._cusips_to_tickers, [['1'], ['1']]))
    assert results == [{'1': 'T'}] * 2
    assert len(posts) == 1


@pytest.fixture
def run(holdings, monkeypatch, tmp_path):
    """Run the whole script with made-up sources. Returns the two files it writes."""
    def run(nport, yfinance=lambda t: None, sectors=lambda t: {}, existing=({}, {}), positions=('BAD', 'GOOD')):
        files = tmp_path / 'holdings.json', tmp_path / 'sectors.json'
        for file, old in zip(files, existing):
            file.write_text(json.dumps(old))
        monkeypatch.setattr(holdings, 'get_positions', lambda: list(positions))
        monkeypatch.setattr(holdings, 'fetch_nport_holdings', nport)
        monkeypatch.setattr(holdings, 'fetch_yfinance_holdings', yfinance)
        monkeypatch.setattr(holdings, 'fetch_sector_weightings', sectors)
        monkeypatch.setattr(holdings, 'HOLDINGS_OUTPUT', files[0])
        monkeypatch.setattr(holdings, 'SECTORS_OUTPUT', files[1])
        holdings.main()
        return tuple(json.loads(f.read_text()) for f in files)
    return run


def good_only(ticker):
    if ticker == 'BAD':
        raise TypeError('a reply nobody expected')
    return {'AAA': 0.9}


def test_one_refused_fund_does_not_cost_the_others(run):
    assert run(good_only, sectors=lambda t: {'tech': 1.0}) == (
        {'BAD': {}, 'GOOD': {'AAA': 0.9}}, {'BAD': {'tech': 1.0}, 'GOOD': {'tech': 1.0}})


def test_a_short_list_does_not_replace_a_full_one(run):
    old = {'AAA': 0.3, 'BBB': 0.6}
    found, sectors = run(good_only, yfinance=lambda t: {'AAA': 0.3}, existing=({'BAD': old, 'GOOD': old, 'SOLD': old}, {'BAD': {'tech': 1.0}}))
    assert found == {'BAD': old, 'GOOD': {'AAA': 0.9}}
    assert sectors['BAD'] == {'tech': 1.0}


@pytest.mark.parametrize('source', ['nport', 'vanguard'])
def test_a_full_list_counts_even_if_it_covers_less_than_before(holdings, source):
    old = {'OLD': 0.5, 'GONE': 0.4}
    assert holdings.keep_fuller({'NEW': 0.4}, source, old) == {'NEW': 0.4}
    assert holdings.keep_fuller({'NEW': 0.85}, 'yfinance', old) == old


def test_a_new_top_ten_replaces_an_old_one(holdings):
    old, new = {'AAA': 0.2, 'BBB': 0.17}, {'CCC': 0.2, 'DDD': 0.16}
    assert holdings.keep_fuller(new, 'yfinance', old) == new


def test_the_order_is_shuffled(run, holdings, monkeypatch):
    shuffled = []
    monkeypatch.setattr(holdings.random, 'shuffle', shuffled.append)
    run(good_only)
    assert shuffled == [['BAD', 'GOOD']]


def test_numbers_that_are_not_numbers_are_left_out(holdings, monkeypatch):
    rows = [('AAA', {'Holding Percent': 0.1}), ('BBB', {'Holding Percent': float('nan')})]
    table = SimpleNamespace(iterrows=lambda: rows)
    monkeypatch.setattr(holdings.yf, 'Ticker', lambda t: SimpleNamespace(funds_data=SimpleNamespace(top_holdings=table)))
    assert holdings.fetch_yfinance_holdings('FUND') == {'AAA': 0.1}


def test_fund_details_are_kept_only_for_current_positions(monkeypatch, tmp_path):
    spec = importlib.util.spec_from_file_location('info', os.path.join(REPO_ROOT, 'scripts', 'fetch-position-info.py'))
    info = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(info)
    monkeypatch.setattr(info, 'OUTPUT', tmp_path / 'position_info.json')
    monkeypatch.setattr(info, 'get_positions', lambda: ['HELD'])
    monkeypatch.setattr(info, 'fetch_info', lambda ticker: {'name': 'new'})
    info.OUTPUT.write_text(json.dumps({'HELD': {'name': 'old'}, 'SOLD': {'name': 'old'}}))
    info.main()
    assert json.loads(info.OUTPUT.read_text()) == {'HELD': {'name': 'new'}}
