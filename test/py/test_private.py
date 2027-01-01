"""The private database: it keeps what the browser encrypted, and refuses anything else."""
import base64
import copy
import json
import os

import pytest

from advancedpf_server import private


def b64(n):
    return base64.b64encode(os.urandom(n)).decode()


def sealed(**more):
    return {'nonce': b64(12), 'data': b64(40), **more}


def make_vault():
    return {'format': 1, 'id': b64(16), 'slots': [sealed(id='recovery', kind='recovery')],
            'inbox': {'publicKey': b64(32), 'privateKey': sealed()}}


@pytest.fixture
def store(tmp_path):
    s = private.PrivateStore(str(tmp_path / 'p.db'))
    yield s
    s.close()


def test_every_save_adds_a_version(store):
    assert store.vault() == (0, None) and store.documents() == {}
    first, second = make_vault(), make_vault()
    store.save_vault(1, first, json.dumps(first))
    store.save_vault(2, second, json.dumps(second))
    assert store.vault() == (2, json.dumps(second))
    docs = [sealed(name='cash.csv', version=v) for v in (1, 2)]
    for doc in docs:
        store.save_documents([doc])
    assert store.documents() == {'cash.csv': {k: docs[1][k] for k in ('version', 'nonce', 'data')}}
    assert store.stats() == {'vault version': 2, 'documents': 1, 'saved versions': 2}


def test_a_save_based_on_an_old_version_is_refused_as_a_whole(store):
    store.save_documents([sealed(name='cash.csv', version=1)])
    for version in (1, 3):
        with pytest.raises(private.Conflict):
            store.save_documents([sealed(name='debt.csv', version=1), sealed(name='cash.csv', version=version)])
    assert list(store.documents()) == ['cash.csv']
    with pytest.raises(private.Conflict):
        store.save_vault(2, make_vault(), '{}')


@pytest.mark.parametrize('change', [
    {'data': 'date,account,value\n2026-01-01,/mock/checking,12345'}, {'data': ''}, {'data': 'QUJD'}, {'nonce': b64(13)}, {'data': None},
    {'name': 'notes.txt'}, {'name': None}, {'version': '1'}, {'version': True}, {'version': None}, {'text': 'readable'},
])
def test_documents_that_are_not_encrypted_are_refused(store, change):
    with pytest.raises(private.Refused):
        store.save_documents([{**sealed(name='cash.csv', version=1), **change}])
    assert store.documents() == {}


def test_vaults_with_anything_extra_are_refused(store):
    def bad(change):
        vault = copy.deepcopy(make_vault())
        change(vault)
        return vault
    for vault in [None, [], {}, bad(lambda v: v.update(recoveryKey='x')), bad(lambda v: v.update(slots=[])), bad(lambda v: v.update(format=2)),
                  bad(lambda v: v['slots'][0].update(secret='x')), bad(lambda v: v['slots'][0].update(kind='other')),
                  bad(lambda v: v['inbox'].update(privateKey=b64(32)))]:
        with pytest.raises(private.Refused):
            store.save_vault(1, vault, '{}')
    for docs in (None, [], {}, ['x']):
        with pytest.raises(private.Refused):
            store.save_documents(docs)


def test_another_kind_of_database_is_not_opened(tmp_path):
    import sqlite3
    conn = sqlite3.connect(tmp_path / 'old.db')
    conn.executescript('CREATE TABLE balances (value REAL); PRAGMA user_version = 1;')
    conn.close()
    with pytest.raises(RuntimeError):
        private.PrivateStore(str(tmp_path / 'old.db'))


def test_earlier_versions_can_be_read(store):
    first, second = sealed(name='cash.csv', version=1), sealed(name='cash.csv', version=2)
    store.save_documents([first])
    store.save_documents([second])
    assert [v['version'] for v in store.versions('cash.csv')] == [2, 1]
    assert store.version('cash.csv', 1) == {'version': 1, 'nonce': first['nonce'], 'data': first['data']}
    assert store.version('cash.csv', 3) is None and store.versions('debt.csv') == []
