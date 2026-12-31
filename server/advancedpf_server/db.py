"""Opening the database.

Plain SQLite for development and tests. On the server the same file is encrypted with
SQLCipher: pass a key and the `sqlcipher3` package is used instead of `sqlite3`.
"""
import sqlite3
from importlib import resources

SCHEMA_VERSION = 1


def connect(path, key=None):
    """Open (and if new, create) the database at `path`.

    key: the SQLCipher key as a string, or None for an unencrypted database.
    The key is never logged or included in errors.
    """
    if key is None:
        conn = sqlite3.connect(path)
    else:
        try:
            import sqlcipher3  # type: ignore
        except ImportError as exc:  # pragma: no cover - depends on the deployment image
            raise RuntimeError('an encryption key was given but sqlcipher3 is not installed') from None
        conn = sqlcipher3.connect(path)
        # PRAGMA can't take a bound parameter; quote the key as an SQL string literal.
        conn.execute("PRAGMA key = '" + key.replace("'", "''") + "'")
    conn.execute('PRAGMA foreign_keys = ON')
    migrate(conn)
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
