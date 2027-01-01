"""Command line: python -m advancedpf_server <command> ...

  serve        --db FILE (--require-group GROUP | --no-sign-in)     run the web server
               [--host HOST] [--port PORT] [--refresh-hours N] [--inbox-db FILE] [--mock]
  mcp          --inbox-db FILE --token-file FILE                    run the write-only MCP
               [--host HOST] [--port PORT] [--largest-amount N]
  stats        --db FILE                                            how much is stored
  refresh      --market-db FILE                                     fetch market data once
  market-data  --market-db FILE --from FOLDER                       load market data files (mock data)

--db is the private database, which only the browser can read. The market database, which is
readable, is market.db next to it unless --market-db says otherwise.
"""
import argparse
import os
import signal
import sys

from . import market, private, refresh, web


def _serve(args):
    market_db = args.market_db or os.path.join(os.path.dirname(os.path.abspath(args.db)), 'market.db')
    market.connect(market_db).close()  # made here, so the two threads that use it don't both try
    wake = refresh.start_daily(market_db, args.refresh_hours) if args.refresh_hours and not args.mock else None
    store = web.Store(args.db, market_db, mock=args.mock, on_new_tickers=wake, inbox_path=args.inbox_db)
    server = web.make_server(args.host, args.port, store, args.web_dir, args.require_group)

    def stop(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)  # `docker stop`
    print(f'serving on http://{args.host}:{args.port}/ ({"MOCK data, " if args.mock else ""}'
          + (f'sign-in group {args.require_group}' if args.require_group else 'NO sign-in check') + ')', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        store.close()
    return 0


def _mcp(args):
    from . import mcp_server  # its libraries are only needed here
    mcp_server.serve(args.inbox_db, args.token_file, args.host, args.port, args.largest_amount)
    return 0


def _stats(args):
    if not os.path.exists(args.db):
        raise RuntimeError('there is no database there')
    store = private.PrivateStore(args.db)
    for name, n in store.stats().items():
        print(f'  {name:14} {n}')
    store.close()
    return 0


def _refresh(args):
    worked, failed = refresh.refresh(args.market_db)
    for name in worked:
        print(f'  ran {name}')
    for name in failed:
        print(f'  failed {name}', file=sys.stderr)
    return 1 if failed else 0


def _market_data(args):
    conn = market.connect(args.market_db)
    print(f'  loaded {market.load_folder(conn, args.src)} files')
    conn.close()
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(prog='advancedpf_server', description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='command', required=True)
    p = sub.add_parser('serve')
    p.set_defaults(run=_serve)
    p.add_argument('--db', required=True)
    p.add_argument('--market-db')
    p.add_argument('--host', default='127.0.0.1')
    p.add_argument('--port', type=int, default=8000)
    p.add_argument('--web-dir', default=web.WEB_DIR)
    p.add_argument('--refresh-hours', type=float, default=0, help='fetch market data this often; 0 = never')
    p.add_argument('--inbox-db', help='where the write-only MCP puts new entries; without it there are none')
    p.add_argument('--mock', action='store_true', help='the data is fictional: say so, and never look up its tickers')
    # No default on purpose: running without the check has to be asked for.
    gate = p.add_mutually_exclusive_group(required=True)
    gate.add_argument('--require-group', help='refuse requests whose Remote-Groups header lacks this group')
    gate.add_argument('--no-sign-in', action='store_true', help='for local use on mock data')
    p = sub.add_parser('mcp')
    p.set_defaults(run=_mcp)
    p.add_argument('--inbox-db', required=True)
    p.add_argument('--token-file', required=True, help='what Claude must send as "Authorization: Bearer ..."')
    p.add_argument('--host', default='127.0.0.1')
    p.add_argument('--port', type=int, default=8001)
    p.add_argument('--largest-amount', type=int, default=25000, help='refuse a payment above this many dollars')
    p = sub.add_parser('stats')
    p.set_defaults(run=_stats)
    p.add_argument('--db', required=True)
    p = sub.add_parser('refresh')
    p.set_defaults(run=_refresh)
    p.add_argument('--market-db', required=True)
    p = sub.add_parser('market-data')
    p.set_defaults(run=_market_data)
    p.add_argument('--market-db', required=True)
    p.add_argument('--from', dest='src', required=True)
    args = parser.parse_args(argv)
    try:
        return args.run(args)
    except RuntimeError as exc:  # raised by this package, with messages that are safe to print
        print(f'error: {exc}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
