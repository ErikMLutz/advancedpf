"""The private database: encrypted documents that only the owner's browser can read.

The browser encrypts (web/js/vault.js) and this keeps the result. Nothing here can open any of it,
and no key ever reaches the server. What it can see: document names, sizes and save times.

Every save adds a version and none is removed, because the server can't tell a good save from a
bad one.
"""
import re
import sqlite3
import threading

# The dashboard's data files, its private settings, and what became of the inbox entries.
DOCUMENTS = ['cash.csv', 'property.csv', 'debt.csv', 'securities.csv', 'credit.csv', 'cash_spending.csv',
             'positions.csv', 'income.csv', 'savings.csv', 'manifest.yaml', 'budget.yaml', 'settings.json', 'inbox.json']

SCHEMA = '''
CREATE TABLE vaults (              -- the locked keys
    version     INTEGER PRIMARY KEY,
    content     TEXT NOT NULL,     -- JSON, see createVault() in web/js/vault.js
    saved_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE TABLE documents (
    name        TEXT NOT NULL,
    version     INTEGER NOT NULL,
    nonce       TEXT NOT NULL,     -- base64
    data        TEXT NOT NULL,     -- base64, AES-256-GCM
    saved_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (name, version)
);
'''

BASE64_RE = re.compile(r'[A-Za-z0-9+/]+={0,2}')
SLOT_ID_RE = re.compile(r'[A-Za-z0-9_-]{1,1400}')


class Refused(Exception):
    """The request isn't something the dashboard would send."""


class Conflict(Exception):
    """Someone else saved first, so this save is based on an old version."""


def _base64(value, smallest=0, largest=None):
    """Not proof that it's encrypted, but readable CSV or JSON sent by mistake never gets past it."""
    size = len(value) * 3 // 4 if isinstance(value, str) else -1
    if size < smallest or (largest and size > largest + 2) or not BASE64_RE.fullmatch(value):
        raise Refused
    return value


def _sealed(obj, *other_keys):
    if not isinstance(obj, dict) or set(obj) != {'nonce', 'data', *other_keys}:
        raise Refused
    _base64(obj['nonce'], 12, 12)
    _base64(obj['data'], 16)
    return obj


def check_vault(vault):
    """Exactly the fields createVault() makes, so nothing readable can be stored by mistake."""
    if not isinstance(vault, dict) or set(vault) != {'format', 'id', 'slots', 'inbox'} or vault['format'] != 1:
        raise Refused
    _base64(vault['id'], 16, 16)
    if not isinstance(vault['slots'], list) or not vault['slots']:
        raise Refused
    for slot in vault['slots']:
        _sealed(slot, 'id', 'kind')
        if slot['kind'] not in ('passkey', 'recovery') or not isinstance(slot['id'], str) or not SLOT_ID_RE.fullmatch(slot['id']):
            raise Refused
    if not isinstance(vault['inbox'], dict) or set(vault['inbox']) != {'publicKey', 'privateKey'}:
        raise Refused
    _base64(vault['inbox']['publicKey'], 32, 32)
    _sealed(vault['inbox']['privateKey'])


class PrivateStore:
    """One connection shared by the request threads."""

    def __init__(self, path):
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(path, timeout=30, check_same_thread=False, isolation_level=None)
        try:
            version = self._conn.execute('PRAGMA user_version').fetchone()[0]
            if version == 0 and not self._conn.execute('SELECT 1 FROM sqlite_master').fetchone():
                self._conn.executescript(f'BEGIN; {SCHEMA} PRAGMA user_version = 100; COMMIT;')
            elif version != 100:
                raise RuntimeError('this database was made by another version of AdvancedPF')
        except BaseException:
            self._conn.close()
            raise

    def check(self):
        with self._lock:
            self._conn.execute('SELECT 1 FROM vaults LIMIT 1').fetchone()

    def vault(self):
        """(version, JSON text) of the newest vault, or (0, None)."""
        with self._lock:
            return self._conn.execute('SELECT version, content FROM vaults ORDER BY version DESC LIMIT 1').fetchone() or (0, None)

    def documents(self):
        """The newest version of each document: name -> {version, nonce, data}."""
        with self._lock:
            rows = self._conn.execute('SELECT name, MAX(version), nonce, data FROM documents GROUP BY name').fetchall()
        return {name: {'version': version, 'nonce': nonce, 'data': data} for name, version, nonce, data in rows}

    def versions(self, name):
        """When each version of a document was saved, newest first."""
        with self._lock:
            rows = self._conn.execute('SELECT version, saved_at FROM documents WHERE name = ? ORDER BY version DESC', (name,)).fetchall()
        return [{'version': version, 'saved_at': at} for version, at in rows]

    def version(self, name, version):
        with self._lock:
            row = self._conn.execute('SELECT nonce, data FROM documents WHERE name = ? AND version = ?', (name, version)).fetchone()
        return {'version': version, 'nonce': row[0], 'data': row[1]} if row else None

    def save_vault(self, version, vault, content):
        check_vault(vault)
        self._save([('SELECT MAX(version) FROM vaults', (), version,
                     'INSERT INTO vaults (version, content) VALUES (?, ?)', (version, content))])

    def save_documents(self, documents):
        """Save several documents, all or none. Each needs the version after the newest one."""
        if not isinstance(documents, list) or not documents:
            raise Refused
        saves = []
        for doc in documents:
            _sealed(doc, 'name', 'version')
            if doc['name'] not in DOCUMENTS:
                raise Refused
            saves.append(('SELECT MAX(version) FROM documents WHERE name = ?', (doc['name'],), doc['version'],
                          'INSERT INTO documents (name, version, nonce, data) VALUES (?, ?, ?, ?)',
                          (doc['name'], doc['version'], doc['nonce'], doc['data'])))
        self._save(saves)

    def _save(self, saves):
        if not all(type(version) is int for _, _, version, _, _ in saves):
            raise Refused
        with self._lock:
            self._conn.execute('BEGIN IMMEDIATE')
            try:
                for newest, args, version, insert, values in saves:
                    if version != (self._conn.execute(newest, args).fetchone()[0] or 0) + 1:
                        raise Conflict
                    self._conn.execute(insert, values)
                self._conn.execute('COMMIT')
            except BaseException:
                self._conn.execute('ROLLBACK')
                raise

    def stats(self):
        with self._lock:
            return {
                'vault version': self._conn.execute('SELECT COALESCE(MAX(version), 0) FROM vaults').fetchone()[0],
                'documents': self._conn.execute('SELECT COUNT(DISTINCT name) FROM documents').fetchone()[0],
                'saved versions': self._conn.execute('SELECT COUNT(*) FROM documents').fetchone()[0],
            }

    def close(self):
        with self._lock:
            self._conn.close()
