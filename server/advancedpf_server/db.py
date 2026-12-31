"""Opening the database.

Plain SQLite for development and tests. On the server the same file is encrypted with
SQLCipher: pass a key and the `sqlcipher3` package is used instead of `sqlite3`.
"""
import sqlite3
from importlib import resources

SCHEMA_VERSION = 1


def connect(path, key=None, check_same_thread=True):
    """Open (and if new, create) the database at `path`.

    key: the SQLCipher key as a string, or None for an unencrypted database.
    The key is never logged or included in errors.
    """
    if key == '':
        # SQLCipher treats an empty key as "don't encrypt", without saying so.
        raise RuntimeError('the encryption key is empty')
    if key is None:
        conn = sqlite3.connect(path, check_same_thread=check_same_thread)
    else:
        try:
            import sqlcipher3  # type: ignore
        except ImportError as exc:  # pragma: no cover - depends on the deployment image
            raise RuntimeError('an encryption key was given but sqlcipher3 is not installed') from None
        conn = sqlcipher3.connect(path, check_same_thread=check_same_thread)
        # PRAGMA can't take a bound parameter; quote the key as an SQL string literal.
        conn.execute("PRAGMA key = '" + key.replace("'", "''") + "'")
    conn.execute('PRAGMA foreign_keys = ON')
    try:
        migrate(conn)
    except Exception as exc:
        conn.close()
        if 'not a database' in str(exc):
            raise RuntimeError('the database cannot be opened: wrong or missing key, or not a database') from None
        raise
    return conn


def migrate(conn):
    version = conn.execute('PRAGMA user_version').fetchone()[0]
    if version == 0:
        schema = resources.files(__package__).joinpath('schema.sql').read_text()
        conn.executescript(schema)
        conn.execute(f'PRAGMA user_version = {SCHEMA_VERSION}')
        conn.commit()
    elif version > SCHEMA_VERSION:
        raise RuntimeError(f'database schema {version} is newer than this code ({SCHEMA_VERSION})')


def is_empty(conn):
    for table in ('accounts', 'balances', 'transactions', 'positions', 'income', 'savings', 'documents'):
        if conn.execute(f'SELECT 1 FROM {table} LIMIT 1').fetchone():
            return False
    return True


def get_document(conn, name):
    row = conn.execute('SELECT content FROM documents WHERE name = ?', (name,)).fetchone()
    return row[0] if row else None


def set_document(conn, name, content):
    conn.execute("INSERT INTO documents (name, content) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET"
                 " content = excluded.content, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", (name, content))


def is_mock(conn):
    """True when the data came from scripts/generate-mock-data.mjs."""
    return get_document(conn, 'mock') is not None
