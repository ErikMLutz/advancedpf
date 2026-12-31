"""Command line: python -m advancedpf_server <command> ...

  import  --db FILE --from FOLDER [--key-file FILE] [--replace]
  export  --db FILE --to FOLDER   [--key-file FILE]
  stats   --db FILE               [--key-file FILE]

Output is counts and problems only, never amounts or account names.
The encryption key is read from a file (for example one systemd decrypts at start-up),
never from the command line, where other users could see it.
"""
import argparse
import sys

from . import db, exporter, importer

TABLES = ('accounts', 'balances', 'transactions', 'positions', 'income', 'savings', 'documents', 'audit_log')


def _key(path):
    if not path:
        return None
    with open(path) as f:
        return f.read().strip()


def main(argv=None):
    parser = argparse.ArgumentParser(prog='advancedpf_server', description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='command', required=True)
    p_imp = sub.add_parser('import')
    p_imp.add_argument('--from', dest='src', required=True)
    p_imp.add_argument('--replace', action='store_true')
    p_exp = sub.add_parser('export')
    p_exp.add_argument('--to', dest='dst', required=True)
    p_stats = sub.add_parser('stats')
    for p in (p_imp, p_exp, p_stats):
        p.add_argument('--db', required=True)
        p.add_argument('--key-file')
    args = parser.parse_args(argv)

    conn = db.connect(args.db, key=_key(args.key_file))
    if args.command == 'import':
        try:
            result = importer.import_folder(conn, args.src, replace=args.replace)
        except importer.ImportError_ as exc:
            print(f'error: {exc}', file=sys.stderr)
            for problem in exc.problems:
                print(f'  - {problem}', file=sys.stderr)
            return 1
        for name, n in result['counts'].items():
            print(f'  {name:18} {n} rows')
        for w in result['warnings']:
            print(f'  warning: {w}')
        print('import finished')
    elif args.command == 'export':
        for name in exporter.export_folder(conn, args.dst):
            print(f'  wrote {name}')
    elif args.command == 'stats':
        for table in TABLES:
            n = conn.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]
            print(f'  {table:14} {n}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
