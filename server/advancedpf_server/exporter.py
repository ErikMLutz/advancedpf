"""Write the database back out in the exact file formats the dashboard reads.

Used to serve /realdata/*.csv from the database while the dashboard still reads CSVs,
and to check that an import lost nothing.
"""
import csv
import io
import json
import os

import yaml

from .files import CSV_FILES, MANIFEST_FIELDS


def _fmt(v):
    if v is None:
        return ''
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def _headers(conn, name, required):
    row = conn.execute('SELECT content FROM documents WHERE name = ?', (f'headers:{name}',)).fetchone()
    return json.loads(row[0]) if row else list(required)


def has_csv(conn, name):
    """Was this file imported? (An empty file still counts.)"""
    return conn.execute('SELECT 1 FROM documents WHERE name = ?', (f'headers:{name}',)).fetchone() is not None


def export_csv(conn, name):
    table, kind, required, _numeric = CSV_FILES[name]
    headers = _headers(conn, name, required)
    cols = ', '.join(required + ['extra_json'])
    if kind:
        cur = conn.execute(f'SELECT {cols} FROM {table} WHERE kind = ? ORDER BY id', (kind,))
    else:
        cur = conn.execute(f'SELECT {cols} FROM {table} ORDER BY id')
    out = io.StringIO()
    writer = csv.writer(out, lineterminator='\n')
    writer.writerow(headers)
    for rec in cur:
        values = dict(zip(required, rec[:-1]))
        if rec[-1]:
            values.update(json.loads(rec[-1]))
        writer.writerow([_fmt(values.get(h)) for h in headers])
    return out.getvalue()


def manifest_dict(conn):
    accounts = {}
    cur = conn.execute('SELECT name, ' + ', '.join(MANIFEST_FIELDS) + ', extra_json FROM accounts ORDER BY position')
    for rec in cur:
        fields = {}
        for key, value in zip(MANIFEST_FIELDS, rec[1:-1]):
            if key == 'retirement':
                fields[key] = bool(value)
            elif value is not None:
                fields[key] = value
        if rec[-1]:
            fields.update(json.loads(rec[-1]))
        accounts[rec[0]] = fields
    row = conn.execute("SELECT content FROM documents WHERE name = 'manifest_extra'").fetchone()
    doc = json.loads(row[0]) if row else {}
    doc['accounts'] = accounts
    return doc


def export_manifest(conn):
    return yaml.safe_dump(manifest_dict(conn), sort_keys=False, allow_unicode=True)


def budget_dict(conn):
    row = conn.execute("SELECT content FROM documents WHERE name = 'budget'").fetchone()
    return json.loads(row[0]) if row else None


def export_budget(conn):
    doc = budget_dict(conn)
    return None if doc is None else yaml.safe_dump(doc, sort_keys=False, allow_unicode=True)


def export_folder(conn, folder):
    os.makedirs(folder, exist_ok=True)
    written = []
    for name in CSV_FILES:
        if has_csv(conn, name):
            with open(os.path.join(folder, name), 'w', newline='') as f:
                f.write(export_csv(conn, name))
            written.append(name)
    with open(os.path.join(folder, 'manifest.yaml'), 'w') as f:
        f.write(export_manifest(conn))
    written.append('manifest.yaml')
    budget = export_budget(conn)
    if budget is not None:
        with open(os.path.join(folder, 'budget.yaml'), 'w') as f:
            f.write(budget)
        written.append('budget.yaml')
    return written
