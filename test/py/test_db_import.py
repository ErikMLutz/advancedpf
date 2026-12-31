"""Database import/export, tested on mock data only."""
import csv
import datetime as dt
import io
import os
import shutil
import sqlite3
from contextlib import redirect_stdout

import pytest
import yaml

from advancedpf_server import __main__ as cli
from advancedpf_server import db, exporter, importer
from advancedpf_server.files import CSV_FILES


def read_rows(path):
    with open(path, newline='') as f:
        return list(csv.DictReader(f))


def same_number(a, b):
    return abs(float(a) - float(b)) < 1e-9


def normalize(obj):
    if isinstance(obj, dict):
        return {str(k): normalize(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [normalize(v) for v in obj]
    if isinstance(obj, (dt.date, dt.datetime)):
        return obj.isoformat()
    return obj


@pytest.fixture
def conn(tmp_path):
    c = db.connect(str(tmp_path / 'apf.db'))
    yield c
    c.close()


def test_new_database_gets_schema(conn):
    assert conn.execute('PRAGMA user_version').fetchone()[0] == db.SCHEMA_VERSION
    assert db.is_empty(conn)


def test_import_counts_match_files(conn, mock_dir):
    result = importer.import_folder(conn, str(mock_dir))
    assert result['warnings'] == []
    for name in CSV_FILES:
        assert result['counts'][name] == len(read_rows(mock_dir / name)), name
    assert conn.execute('SELECT COUNT(*) FROM audit_log').fetchone()[0] == 1


def test_export_round_trips_every_file(conn, mock_dir, tmp_path):
    importer.import_folder(conn, str(mock_dir))
    out = tmp_path / 'export'
    exporter.export_folder(conn, str(out))
    for name, (_t, _k, required, numeric) in CSV_FILES.items():
        original, exported = read_rows(mock_dir / name), read_rows(out / name)
        assert len(original) == len(exported), name
        for a, b in zip(original, exported):
            assert list(a) == list(b), f'{name} column order'
            for col in a:
                if col in numeric:
                    assert same_number(a[col], b[col]), f'{name}.{col}'
                else:
                    assert a[col] == b[col], f'{name}.{col}'
    for name in ('manifest.yaml', 'budget.yaml'):
        with open(mock_dir / name) as f:
            original = normalize(yaml.safe_load(f))
        with open(out / name) as f:
            exported = normalize(yaml.safe_load(f))
        assert original == exported, name


def test_extra_columns_are_kept(conn, mock_dir, tmp_path):
    src = tmp_path / 'src'
    shutil.copytree(mock_dir, src)
    rows = read_rows(src / 'credit.csv')
    with open(src / 'credit.csv', 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=['date', 'account', 'value', 'note'])
        w.writeheader()
        for i, r in enumerate(rows):
            w.writerow({**r, 'note': f'n{i}'})
    importer.import_folder(conn, str(src))
    text = exporter.export_csv(conn, 'credit.csv')
    back = list(csv.DictReader(io.StringIO(text)))
    assert list(back[0]) == ['date', 'account', 'value', 'note']
    assert back[5]['note'] == 'n5'


@pytest.mark.parametrize('breakage, expected', [
    ('delete:cash.csv', 'cash.csv: missing'),
    ('baddate:debt.csv', 'debt.csv: line 2 has a date'),
    ('badnumber:securities.csv', 'securities.csv: line 2 has a value'),
    ('badyaml:manifest.yaml', 'manifest.yaml: not valid YAML'),
])
def test_bad_folders_import_nothing(conn, mock_dir, tmp_path, breakage, expected):
    src = tmp_path / 'src'
    shutil.copytree(mock_dir, src)
    how, name = breakage.split(':')
    path = src / name
    if how == 'delete':
        os.remove(path)
    elif how == 'badyaml':
        path.write_text('accounts: [unclosed\n')
    else:
        lines = path.read_text().splitlines()
        parts = lines[1].split(',')
        if how == 'baddate':
            parts[0] = '1/2/2020'
        else:
            parts[-1] = 'twelve'
        lines[1] = ','.join(parts)
        path.write_text('\n'.join(lines) + '\n')
    with pytest.raises(importer.ImportError_) as exc:
        importer.import_folder(conn, str(src))
    assert any(p.startswith(expected) for p in exc.value.problems), exc.value.problems
    assert db.is_empty(conn)


def test_refuses_to_import_over_existing_data(conn, mock_dir):
    importer.import_folder(conn, str(mock_dir))
    with pytest.raises(importer.ImportError_):
        importer.import_folder(conn, str(mock_dir))
    before = conn.execute('SELECT COUNT(*) FROM balances').fetchone()[0]
    importer.import_folder(conn, str(mock_dir), replace=True)
    assert conn.execute('SELECT COUNT(*) FROM balances').fetchone()[0] == before


def test_cli_output_has_no_amounts_or_account_names(mock_dir, tmp_path):
    out = io.StringIO()
    with redirect_stdout(out):
        assert cli.main(['import', '--db', str(tmp_path / 'x.db'), '--from', str(mock_dir)]) == 0
        assert cli.main(['stats', '--db', str(tmp_path / 'x.db')]) == 0
    text = out.getvalue()
    with open(mock_dir / 'manifest.yaml') as f:
        accounts = yaml.safe_load(f)['accounts']
    for name in accounts:
        assert name not in text
    for row in read_rows(mock_dir / 'securities.csv')[:50]:
        assert row['value'] not in text


def test_source_ref_prevents_duplicate_entries(conn):
    conn.execute("INSERT INTO transactions (kind, date, account, value, source, source_ref)"
                 " VALUES ('credit', '2026-12-01', '/mockcard/visa', -10, 'mcp', 'msg-1')")
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO transactions (kind, date, account, value, source, source_ref)"
                     " VALUES ('credit', '2026-12-01', '/mockcard/visa', -10, 'mcp', 'msg-1')")
