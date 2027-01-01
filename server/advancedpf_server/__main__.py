"""Command line: python -m advancedpf_server <command> ...

  import  --db FILE --from FOLDER [--key-file FILE] [--replace] [--generated FOLDER]
  export  --db FILE --to FOLDER   [--key-file FILE]
  stats   --db FILE               [--key-file FILE]
  refresh --db FILE               [--key-file FILE]     fetch market data once
  serve   --db FILE               [--key-file FILE]     run the web server
          (--require-group GROUP | --no-sign-in) [--host HOST] [--port PORT] [--refresh-hours N]

Market data goes in its own readable database, market.db next to --db (or --market-db FILE).

Output is counts and problems only, never amounts or account names.
The encryption key is read from a file (for example one systemd decrypts at start-up),
never from the command line, where other users could see it.
"""
import argparse
import signal
import sys

from . import db, exporter, importer, market, refresh, web

TABLES = ('accounts', 'balances', 'transactions', 'positions', 'income', 'savings', 'documents', 'audit_log')


def _key(path):
    if not path:
        return None
    with open(path) as f:
        key = f.read().strip()
    if not key:
        raise RuntimeError('the key file is empty')
    return key


def _serve(args):
    key = _key(args.key_file)
    store = web.Store(args.db, key=key, market_path=args.market_db)
    server = web.make_server(args.host, args.port, store, args.web_dir, args.require_group)
    if args.refresh_hours:
        refresh.start_daily(args.db, key, args.refresh_hours, args.market_db)

    def stop(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)  # `docker stop`
    print(f'serving on http://{args.host}:{args.port}/ ({"MOCK data" if store.is_mock() else "database"}, '
          + (f'sign-in group {args.require_group}' if args.require_group else 'NO sign-in check') + ')', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        store.close()
    return 0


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
    p_imp.add_argument('--generated', help='folder of market data JSON to put in the market database')
    p_refresh = sub.add_parser('refresh')
    p_serve = sub.add_parser('serve')
    p_serve.add_argument('--host', default='127.0.0.1')
    p_serve.add_argument('--port', type=int, default=8000)
    p_serve.add_argument('--web-dir', default=web.WEB_DIR)
    p_serve.add_argument('--refresh-hours', type=float, default=0, help='fetch market data this often; 0 = never')
    # No default on purpose: running without the check has to be asked for.
    gate = p_serve.add_mutually_exclusive_group(required=True)
    gate.add_argument('--require-group', help='refuse requests whose Remote-Groups header lacks this group')
    gate.add_argument('--no-sign-in', action='store_true', help='for local use on mock data')
    for p in (p_imp, p_exp, p_stats, p_refresh, p_serve):
        p.add_argument('--db', required=True)
        p.add_argument('--key-file')
    for p in (p_imp, p_refresh, p_serve):
        p.add_argument('--market-db', help='the market data database; default: market.db next to --db')
    args = parser.parse_args(argv)
    if 'market_db' in args:
        args.market_db = args.market_db or web.market_path_for(args.db)
    try:
        return _run(args)
    except RuntimeError as exc:  # raised by this package, with messages that are safe to print
        print(f'error: {exc}', file=sys.stderr)
        return 1


def _run(args):
    if args.command == 'serve':
        return _serve(args)
    conn = db.connect(args.db, key=_key(args.key_file))
    if args.command == 'import':
        try:
            result = importer.import_folder(conn, args.src, replace=args.replace)
            if args.generated:
                market_conn = market.connect(args.market_db)
                result['counts']['market data'] = importer.import_market_data(market_conn, args.generated)
                market_conn.close()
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
    elif args.command == 'refresh':
        worked, failed = refresh.refresh(conn, args.market_db)
        for name in worked:
            print(f'  ran {name}')
        for name in failed:
            print(f'  failed {name}', file=sys.stderr)
        return 1 if failed else 0
    elif args.command == 'stats':
        for table in TABLES:
            n = conn.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]
            print(f'  {table:14} {n}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
