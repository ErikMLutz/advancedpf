"""What each data file looks like. Shared by the importer and the exporter."""

# file name -> (table, kind or None, required columns in order, numeric columns)
CSV_FILES = {
    'cash.csv':          ('balances', 'cash', ['date', 'account', 'value'], ['value']),
    'property.csv':      ('balances', 'property', ['date', 'account', 'value'], ['value']),
    'debt.csv':          ('balances', 'debt', ['date', 'account', 'value'], ['value']),
    'securities.csv':    ('balances', 'securities', ['date', 'account', 'value'], ['value']),
    'credit.csv':        ('transactions', 'credit', ['date', 'account', 'value'], ['value']),
    'cash_spending.csv': ('transactions', 'cash_spending', ['date', 'account', 'value'], ['value']),
    'positions.csv':     ('positions', None, ['date', 'account', 'position', 'value'], ['value']),
    'income.csv':        ('income', None, ['year', 'total_income', 'federal_income_tax', 'state_income_tax',
                                           'social_security', 'medicare'],
                          ['total_income', 'federal_income_tax', 'state_income_tax', 'social_security', 'medicare']),
    'savings.csv':       ('savings', None, ['year', 'account', 'amount'], ['amount']),
}

# Market data JSON written by the scripts/fetch-*.py scripts, served at /data/.
GENERATED_FILES = ['sp500_returns.json', 'position_info.json', 'position_holdings.json',
                   'position_sectors.json', 'budget.json']

# Files the dashboard can run without.
OPTIONAL_FILES = {'positions.csv', 'cash_spending.csv', 'budget.yaml'}

# Files that must be present for an import.
REQUIRED_FILES = {'cash.csv', 'property.csv', 'debt.csv', 'securities.csv', 'credit.csv',
                  'income.csv', 'savings.csv', 'manifest.yaml'}

MANIFEST_FIELDS = ['type', 'retirement', 'tax_treatment', 'debt_applies_to', 'title',
                   'primary_residence_since', 'primary_residence_until',
                   'investment_since', 'investment_until']

ACCOUNT_TYPES = {'cash', 'property', 'debt', 'securities'}
