"""The inbox: entries Claude adds through the write-only MCP, until the owner's browser reads them.

It is a database of its own (inbox.db), because the MCP runs in a container that has this file and
nothing else. Entries are encrypted with the vault's public inbox key as they arrive, and only the
owner's browser can open them, so neither the MCP nor this server can read one back.

Entries stay after they're read. Which ones were handled is private, so the browser keeps that in
its encrypted `inbox.json`.
"""
import base64
import secrets
import sqlite3
import threading

SCHEMA = '''
CREATE TABLE public_key (
    only_one    INTEGER PRIMARY KEY CHECK (only_one = 1),
    content     TEXT NOT NULL      -- base64, the public half of the vault's inbox key
);
CREATE TABLE entries (
    id          TEXT PRIMARY KEY,  -- random, so an id is never used again, not even in a new inbox
    received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    entry       TEXT NOT NULL      -- base64, see sealInboxEntry() in web/js/vault.js
);
'''
INFO = b'advancedpf 1 inbox'  # INBOX_INFO in web/js/vault.js
MOST_PER_DAY = 50  # far more than anyone's card payments; stops a stolen token from filling the disk


class NotReady(Exception):
    """There is no vault yet, so there is no key to encrypt with."""


class TooMany(Exception):
    """The daily limit is reached."""


def seal(public_key, text):
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PublicKey
    from cryptography.hazmat.primitives.hpke import AEAD, KDF, KEM, Suite
    suite = Suite(KEM.X25519, KDF.HKDF_SHA256, AEAD.AES_256_GCM)
    key = X25519PublicKey.from_public_bytes(base64.b64decode(public_key))
    return base64.b64encode(suite.encrypt(text.encode(), key, INFO)).decode()


class Inbox:
    def __init__(self, path):
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(path, timeout=30, check_same_thread=False, isolation_level=None)
        try:
            # Two containers may start at the same moment, so look only once it's locked.
            self._conn.execute('BEGIN IMMEDIATE')
            version = self._conn.execute('PRAGMA user_version').fetchone()[0]
            if version == 0 and not self._conn.execute('SELECT 1 FROM sqlite_master').fetchone():
                for statement in SCHEMA.split(';')[:-1]:
                    self._conn.execute(statement)
                self._conn.execute('PRAGMA user_version = 200')
            elif version != 200:
                raise RuntimeError('this inbox was made by another version of AdvancedPF')
            self._conn.execute('COMMIT')
        except BaseException:
            self._conn.close()
            raise

    def check(self):
        with self._lock:
            self._conn.execute('SELECT 1 FROM entries LIMIT 1').fetchone()

    def set_public_key(self, key):
        """Called by the web server, which has the vault."""
        with self._lock:
            self._conn.execute('INSERT OR REPLACE INTO public_key VALUES (1, ?)', (key,))

    def add(self, text):
        """Encrypt and keep an entry. Says nothing about what is already here."""
        with self._lock:
            key = self._conn.execute('SELECT content FROM public_key').fetchone()
            if not key:
                raise NotReady
            today = "SELECT COUNT(*) FROM entries WHERE received_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 day')"
            if self._conn.execute(today).fetchone()[0] >= MOST_PER_DAY:
                raise TooMany
            self._conn.execute('INSERT INTO entries (id, entry) VALUES (?, ?)', (secrets.token_hex(16), seal(key[0], text)))

    def entries(self):
        """Every entry, still encrypted, oldest first. For the owner's browser."""
        with self._lock:
            rows = self._conn.execute('SELECT id, received_at, entry FROM entries ORDER BY received_at, rowid').fetchall()
        return [{'id': i, 'received_at': at, 'entry': entry} for i, at, entry in rows]

    def count(self):
        with self._lock:
            return self._conn.execute('SELECT COUNT(*) FROM entries').fetchone()[0]

    def close(self):
        with self._lock:
            self._conn.close()
