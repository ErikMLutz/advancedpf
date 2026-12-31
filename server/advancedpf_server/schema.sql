-- AdvancedPF database schema, version 1.
-- Mirrors the CSV/YAML files the dashboard reads today, so the import is lossless
-- and the dashboard can keep working unchanged while the API is built.
-- Columns a file has that this schema doesn't know go into extra_json, so nothing is dropped.

PRAGMA foreign_keys = ON;

-- One row per account in manifest.yaml.
CREATE TABLE accounts (
    id                      INTEGER PRIMARY KEY,
    name                    TEXT NOT NULL UNIQUE,          -- e.g. /bank/checking
    type                    TEXT,                          -- cash | property | debt | securities
    retirement              INTEGER NOT NULL DEFAULT 0 CHECK (retirement IN (0, 1)),
    tax_treatment           TEXT,
    debt_applies_to         TEXT,                          -- account name; checked by the importer
    title                   TEXT,
    primary_residence_since TEXT,
    primary_residence_until TEXT,
    investment_since        TEXT,
    investment_until        TEXT,
    extra_json              TEXT,                          -- any other manifest fields
    position                INTEGER NOT NULL               -- order in manifest.yaml
);

-- Point-in-time balances: cash.csv, property.csv, debt.csv, securities.csv.
CREATE TABLE balances (
    id          INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('cash', 'property', 'debt', 'securities')),
    date        TEXT NOT NULL,                             -- as written: YYYY-MM-DD or YYYY-MM
    account     TEXT NOT NULL,
    value       REAL NOT NULL,
    extra_json  TEXT,
    source      TEXT NOT NULL DEFAULT 'import',            -- import | app | mcp
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX balances_kind_account_date ON balances (kind, account, date);

-- Dated events: credit.csv and cash_spending.csv.
-- credit = credit card bill payments (the whole bill, negative), which is how card spending
-- is tracked; not individual purchases. cash_spending = large one-off cash outlays.
-- Entries added later by the app or the MCP carry source_ref, a stable id from where they
-- came from (for example the payment confirmation number, or the email's id), so the same
-- payment can't be added twice.
CREATE TABLE transactions (
    id          INTEGER PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('credit', 'cash_spending')),
    date        TEXT NOT NULL,
    account     TEXT NOT NULL,
    value       REAL NOT NULL,
    extra_json  TEXT,
    source      TEXT NOT NULL DEFAULT 'import',
    source_ref  TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX transactions_kind_date ON transactions (kind, date);
CREATE UNIQUE INDEX transactions_source_ref ON transactions (source, source_ref) WHERE source_ref IS NOT NULL;

-- positions.csv: holdings per account at a date.
CREATE TABLE positions (
    id          INTEGER PRIMARY KEY,
    date        TEXT NOT NULL,
    account     TEXT NOT NULL,
    position    TEXT NOT NULL,
    value       REAL NOT NULL,
    extra_json  TEXT
);

-- income.csv: one row per year.
CREATE TABLE income (
    id                  INTEGER PRIMARY KEY,
    year                INTEGER NOT NULL,
    total_income        REAL,
    federal_income_tax  REAL,
    state_income_tax    REAL,
    social_security     REAL,
    medicare            REAL,
    extra_json          TEXT
);

-- savings.csv: contributions per year and account (negative = withdrawal).
CREATE TABLE savings (
    id          INTEGER PRIMARY KEY,
    year        INTEGER NOT NULL,
    account     TEXT NOT NULL,
    amount      REAL NOT NULL,
    extra_json  TEXT
);

-- Whole documents kept as JSON: budget.yaml, the rest of manifest.yaml, and each
-- CSV file's header order (so exports match the original files).
CREATE TABLE documents (
    name        TEXT PRIMARY KEY,
    content     TEXT NOT NULL,
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Who changed what. Imports and every write from the app or the MCP add a row.
-- detail_json never holds amounts from imports, only counts.
CREATE TABLE audit_log (
    id          INTEGER PRIMARY KEY,
    at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    actor       TEXT NOT NULL,                             -- e.g. import, app, mcp
    action      TEXT NOT NULL,
    detail_json TEXT
);
