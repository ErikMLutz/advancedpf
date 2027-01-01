"""One-time import of the CSV/YAML data folder into the database.

The owner runs this on the server. It prints only counts, file names, line numbers
and column names, never amounts or account names, so its output is safe to share.
"""
import csv
import datetime as dt
import json
import os
import re

import yaml

from . import db
from .files import ACCOUNT_TYPES, CSV_FILES, GENERATED_FILES, MANIFEST_FIELDS, OPTIONAL_FILES, REQUIRED_FILES

DATE_RE = re.compile(r'^\d{4}-\d{2}(-\d{2})?$')


class ImportError_(Exception):
    """The folder can't be imported. `problems` lists what's wrong, without values."""

    def __init__(self, problems):
        super().__init__(f'{len(problems)} problem(s) found; nothing was imported')
        self.problems = problems


def _jsonable(obj):
    """YAML gives dates and int keys; JSON needs strings."""
    if isinstance(obj, dict):
        return {str(k): _jsonable(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_jsonable(v) for v in obj]
    if isinstance(obj, (dt.date, dt.datetime)):
        return obj.isoformat()
    return obj


def _number(text):
    return float(text.replace(',', '')) if text.strip() != '' else None


def read_folder(folder):
    """Read and check every file. Returns (parsed, problems, warnings)."""
    problems, warnings = [], []
    present = set(os.listdir(folder)) if os.path.isdir(folder) else set()
    for name in sorted(REQUIRED_FILES - present):
        problems.append(f'{name}: missing')
    parsed = {'csv': {}, 'manifest': None, 'budget': None}

    # manifest.yaml
    if 'manifest.yaml' in present:
        try:
            with open(os.path.join(folder, 'manifest.yaml')) as f:
                manifest = yaml.safe_load(f) or {}
            accounts = manifest.get('accounts')
            if not isinstance(accounts, dict) or not accounts:
                problems.append('manifest.yaml: no "accounts" section')
            else:
                parsed['manifest'] = _jsonable(manifest)
                for i, (name, fields) in enumerate(accounts.items(), 1):
                    fields = fields or {}
                    if fields.get('type') not in ACCOUNT_TYPES:
                        warnings.append(f'manifest.yaml: account #{i} has an unknown or missing type')
        except yaml.YAMLError:
            problems.append('manifest.yaml: not valid YAML')

    # budget.yaml (optional)
    if 'budget.yaml' in present:
        try:
            with open(os.path.join(folder, 'budget.yaml')) as f:
                parsed['budget'] = _jsonable(yaml.safe_load(f) or {})
        except yaml.YAMLError:
            problems.append('budget.yaml: not valid YAML')

    # CSV files
    for name, (_table, _kind, required, numeric) in CSV_FILES.items():
        if name not in present:
            continue
        with open(os.path.join(folder, name), newline='') as f:
            reader = csv.DictReader(f)
            headers = reader.fieldnames or []
            missing = [c for c in required if c not in headers]
            if missing:
                problems.append(f'{name}: missing column(s) {", ".join(missing)}')
                continue
            rows = []
            for line_no, row in enumerate(reader, start=2):
                if all((v or '').strip() == '' for v in row.values() if isinstance(v, str)):
                    continue  # blank line, as the dashboard's parser skips them
                if None in row:
                    problems.append(f'{name}: line {line_no} has more fields than the header')
                    continue
                if 'date' in row and not DATE_RE.match(row['date'].strip()):
                    problems.append(f'{name}: line {line_no} has a date that is not YYYY-MM-DD')
                    continue
                if 'year' in row and not row['year'].strip().isdigit():
                    problems.append(f'{name}: line {line_no} has a year that is not a number')
                    continue
                try:
                    for col in numeric:
                        row[col] = _number(row[col])
                except ValueError:
                    problems.append(f'{name}: line {line_no} has a value that is not a number')
                    continue
                rows.append(row)
            parsed['csv'][name] = {'headers': headers, 'rows': rows}

    # Cross-checks, as validateData() in the dashboard does (warnings only).
    if parsed['manifest']:
        known = set(parsed['manifest']['accounts'])
        for name in ('cash.csv', 'property.csv', 'debt.csv', 'securities.csv', 'credit.csv'):
            if name in parsed['csv']:
                unknown = {r['account'] for r in parsed['csv'][name]['rows']} - known
                if unknown:
                    warnings.append(f'{name}: {len(unknown)} account(s) not in manifest.yaml')
        for fields in parsed['manifest']['accounts'].values():
            target = (fields or {}).get('debt_applies_to')
            if target and target not in known:
                warnings.append('manifest.yaml: a debt_applies_to points to an account that is not in the manifest')
    return parsed, problems, warnings


def read_generated(folder):
    """Market data JSON files in `folder`. Returns (name -> text, problems)."""
    found, problems = {}, []
    for name in GENERATED_FILES:
        path = os.path.join(folder, name)
        if os.path.exists(path):
            with open(path) as f:
                text = f.read()
            try:
                json.loads(text)
                found[name] = text
            except ValueError:
                problems.append(f'{name}: not valid JSON')
    return found, problems


def import_folder(conn, folder, replace=False, generated=None):
    """Import `folder` into `conn` in one transaction. Returns a dict of counts and warnings.

    generated: an optional folder of market data JSON (web/data) to store as well.
    """
    parsed, problems, warnings = read_folder(folder)
    market, market_problems = read_generated(generated) if generated else ({}, [])
    problems += market_problems
    if problems:
        raise ImportError_(problems)
    if not db.is_empty(conn) and not replace:
        raise ImportError_(['the database already has data; use --replace to overwrite it'])

    counts = {}
    with conn:  # one transaction: all or nothing
        if replace:
            for table in ('accounts', 'balances', 'transactions', 'positions', 'income', 'savings', 'documents'):
                conn.execute(f'DELETE FROM {table}')

        manifest = parsed['manifest']
        for position, (name, fields) in enumerate(manifest['accounts'].items()):
            fields = dict(fields or {})
            known = {k: fields.pop(k, None) for k in MANIFEST_FIELDS}
            conn.execute(
                'INSERT INTO accounts (name, type, retirement, tax_treatment, debt_applies_to, title,'
                ' primary_residence_since, primary_residence_until, investment_since, investment_until,'
                ' extra_json, position) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                (name, known['type'], 1 if known['retirement'] else 0, known['tax_treatment'],
                 known['debt_applies_to'], known['title'], known['primary_residence_since'],
                 known['primary_residence_until'], known['investment_since'], known['investment_until'],
                 json.dumps(fields) if fields else None, position))
        counts['accounts'] = len(manifest['accounts'])
        rest = {k: v for k, v in manifest.items() if k != 'accounts'}
        conn.execute('INSERT INTO documents (name, content) VALUES (?, ?)', ('manifest_extra', json.dumps(rest)))
        if parsed['budget'] is not None:
            conn.execute('INSERT INTO documents (name, content) VALUES (?, ?)', ('budget', json.dumps(parsed['budget'])))

        for name, text in market.items():
            db.set_document(conn, f'generated:{name}', text)
        if os.path.exists(os.path.join(folder, 'MOCK_DATA')):
            db.set_document(conn, 'mock', 'true')

        for name, data in parsed['csv'].items():
            table, kind, required, _numeric = CSV_FILES[name]
            conn.execute('INSERT INTO documents (name, content) VALUES (?, ?)',
                         (f'headers:{name}', json.dumps(data['headers'])))
            for row in data['rows']:
                extra = {k: v for k, v in row.items() if k not in required}
                extra_json = json.dumps(extra) if extra else None
                if table in ('balances', 'transactions'):
                    conn.execute(f'INSERT INTO {table} (kind, date, account, value, extra_json) VALUES (?,?,?,?,?)',
                                 (kind, row['date'].strip(), row['account'], row['value'], extra_json))
                elif table == 'positions':
                    conn.execute('INSERT INTO positions (date, account, position, value, extra_json) VALUES (?,?,?,?,?)',
                                 (row['date'].strip(), row['account'], row['position'], row['value'], extra_json))
                elif table == 'income':
                    conn.execute('INSERT INTO income (year, total_income, federal_income_tax, state_income_tax,'
                                 ' social_security, medicare, extra_json) VALUES (?,?,?,?,?,?,?)',
                                 (int(row['year']), row['total_income'], row['federal_income_tax'],
                                  row['state_income_tax'], row['social_security'], row['medicare'], extra_json))
                elif table == 'savings':
                    conn.execute('INSERT INTO savings (year, account, amount, extra_json) VALUES (?,?,?,?)',
                                 (int(row['year']), row['account'], row['amount'], extra_json))
            counts[name] = len(data['rows'])

        conn.execute('INSERT INTO audit_log (actor, action, detail_json) VALUES (?,?,?)',
                     ('import', 'replace' if replace else 'import', json.dumps({'counts': counts, 'warnings': len(warnings)})))
    return {'counts': counts, 'warnings': warnings}
