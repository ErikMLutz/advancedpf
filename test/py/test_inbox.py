"""The inbox and the write-only MCP, on made-up payments."""
import base64
import datetime
import json
import sqlite3
import threading
import time
import urllib.error
import urllib.request
from decimal import Decimal

import pytest
import uvicorn
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from cryptography.hazmat.primitives.hpke import AEAD, KDF, KEM, Suite
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from mcp.server.mcpserver.exceptions import ToolError

from advancedpf_server import __main__ as cli
from advancedpf_server import inbox, mcp_server
from test_private import make_vault
from test_web import SAVE, start

TOKEN = 'mock-token-' + 'x' * 32
TODAY = datetime.date(2026, 8, 15)


@pytest.fixture
def key():
    return X25519PrivateKey.generate()


def public(key):
    return base64.b64encode(key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)).decode()


def open_entry(key, entry):
    suite = Suite(KEM.X25519, KDF.HKDF_SHA256, AEAD.AES_256_GCM)
    return json.loads(suite.decrypt(base64.b64decode(entry), key, inbox.INFO))


@pytest.fixture
def box(tmp_path):
    b = inbox.Inbox(str(tmp_path / 'inbox.db'))
    yield b
    b.close()


@pytest.fixture
def ask(box):
    server = uvicorn.Server(uvicorn.Config(mcp_server.make_app(box, TOKEN, Decimal(25000)), port=0, log_level='warning', access_log=False))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.02)
    url = f'http://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}'

    def send(method, params=None, path='/mcp', headers={'Authorization': f'Bearer {TOKEN}'}):
        body = json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params or {}}).encode()
        req = urllib.request.Request(url + path, data=body if path == '/mcp' else None, headers={
            'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream', **headers})
        try:
            with urllib.request.urlopen(req) as r:
                text = r.read().decode()
                return r.status, json.loads(text)['result'] if path == '/mcp' else text
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode()
    yield send
    server.should_exit = True
    thread.join()


def payment(**changes):
    return {'payment_date': datetime.date.today().isoformat(), 'amount': 1234.56, 'issuer': 'Mock Bank',
            'card_digits': '4321', 'confirmation_id': 'mock-confirmation', 'email_id': 'mock-email', **changes}


def call(ask, arguments):
    status, result = ask('tools/call', {'name': 'record_card_bill_payment', 'arguments': arguments})
    assert status == 200
    return result.get('isError', False), result['content'][0]['text']


def test_a_payment_goes_in_and_only_the_owner_can_read_it(ask, box, key, tmp_path, capfd):
    box.set_public_key(public(key))
    assert call(ask, payment()) == (False, 'accepted')
    assert call(ask, payment()) == (False, 'accepted')  # the same answer, so it reveals nothing
    first, second = box.entries()
    assert open_entry(key, first['entry']) == {'kind': 'card_bill_payment', 'card_name': '', **payment()}
    assert first['id'] != second['id'] and first['entry'] != second['entry']
    stored = (tmp_path / 'inbox.db').read_bytes()
    log = ''.join(capfd.readouterr())
    for part in ('1234.56', 'Mock Bank', '4321', 'mock-confirmation', 'mock-email', TOKEN):
        assert part.encode() not in stored and part not in log


def test_it_can_only_add(ask):
    _, listed = ask('tools/list')
    assert [t['name'] for t in listed['tools']] == ['record_card_bill_payment']
    status, hello = ask('initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'test', 'version': '1'}})
    assert status == 200 and hello['serverInfo']['name'] == 'AdvancedPF'
    assert not ask('resources/list')[1].get('resources') and not ask('prompts/list')[1].get('prompts')


@pytest.mark.parametrize('headers', [{}, {'Authorization': TOKEN}, {'Authorization': f'Bearer {TOKEN}x'}, {'Authorization': 'Bearer '}])
def test_the_token_is_required(ask, box, key, headers):
    box.set_public_key(public(key))
    for method in ('initialize', 'tools/list', 'tools/call'):
        assert ask(method, headers=headers)[0] == 401
    assert ask('', path='/healthz', headers=headers) == (200, 'ok\n')
    assert box.entries() == []


def test_refusals_say_why_and_log_no_values(ask, box, key, capfd):
    assert call(ask, payment()) [1].endswith('the dashboard is not set up yet; try again after the owner has set it up')
    box.set_public_key(public(key))
    assert call(ask, payment(amount=99999.25)) [1].endswith('the owner has to add this one')
    assert call(ask, payment(issuer='Mock Bank ' * 50))[0]
    assert box.entries() == []
    log = ''.join(capfd.readouterr())
    assert '99999' not in log and 'Mock Bank' not in log


@pytest.mark.parametrize('changes, reason', [
    ({'payment_date': '2026-08-16'}, 'future'),
    ({'payment_date': '2026-05-16'}, '90 days'),
    ({'payment_date': '2026-02-30'}, 'real date'),
    ({'payment_date': '8/15/2026'}, 'real date'),
    ({'amount': 0}, 'above zero'),
    ({'amount': -5}, 'above zero'),
    ({'amount': 1.005}, '2 decimals'),
    ({'amount': float('nan')}, 'above zero'),
    ({'amount': float('inf')}, 'above zero'),
    ({'card_digits': '12'}, 'last 4 or 5'),
    ({'issuer': ' \n'}, 'issuer'),
])
def test_payments_that_cannot_be_right_are_refused(changes, reason):
    entry = {**payment(payment_date='2026-08-15', card_name=''), **changes}
    with pytest.raises(ToolError, match=reason):
        mcp_server.check_payment(**entry, largest=Decimal(25000), today=TODAY)


def test_good_payments_pass():
    for date, amount in (('2026-08-15', 0.01), ('2026-05-17', 25000), ('2026-08-01', 1999.99)):
        assert mcp_server.check_payment(**payment(payment_date=date, amount=amount, card_name='a\n b'), largest=Decimal(25000), today=TODAY)['card_name'] == 'a b'


def test_the_daily_limit(box, key, monkeypatch):
    box.set_public_key(public(key))
    monkeypatch.setattr(inbox, 'MOST_PER_DAY', 2)
    box.add('a')
    box.add('b')
    with pytest.raises(inbox.TooMany):
        box.add('c')


def test_the_web_server_shares_the_public_key_and_hands_out_entries(tmp_path, key):
    path = str(tmp_path / 'inbox.db')
    vault = make_vault()
    vault['inbox']['publicKey'] = public(key)
    get = start(tmp_path, {'inbox_path': path}, require_group='private')
    signed_in = {'Remote-User': 'test', 'Remote-Groups': 'private'}
    assert get('/inbox')[0] == 403
    assert json.loads(get('/inbox', signed_in)[2]) == []
    assert get.post('/vault', {'version': 1, 'vault': vault}, {**SAVE, **signed_in}) == 200
    other = inbox.Inbox(path)  # the MCP's container
    other.add('{"n": 1}')
    other.set_public_key(public(X25519PrivateKey.generate()))  # put right at the next start
    entries = json.loads(get('/inbox', signed_in)[2])
    assert [open_entry(key, e['entry']) for e in entries] == [{'n': 1}]
    get.stop()
    start(tmp_path, {'inbox_path': path}).stop()
    other.add('{"n": 2}')
    assert open_entry(key, other.entries()[1]['entry']) == {'n': 2}
    other.close()


def test_another_kind_of_database_is_not_opened(tmp_path):
    path = tmp_path / 'private.db'
    conn = sqlite3.connect(path)
    conn.execute('CREATE TABLE documents (x)')
    conn.commit()
    conn.close()
    with pytest.raises(RuntimeError):
        inbox.Inbox(str(path))


def test_a_weak_or_missing_token_stops_it(tmp_path, capsys):
    (tmp_path / 'token').write_text('short')
    for name in ('token', 'missing'):
        assert cli.main(['mcp', '--inbox-db', str(tmp_path / 'inbox.db'), '--token-file', str(tmp_path / name)]) == 1
    assert 'short' not in capsys.readouterr().err
