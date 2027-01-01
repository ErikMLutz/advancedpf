# AdvancedPF server

The database layer for running AdvancedPF as a web app.

- `advancedpf_server/schema.sql` — tables that mirror today's CSV/YAML files, so the import is lossless. Unknown columns are kept in `extra_json`.
- `python -m advancedpf_server import --db FILE --from FOLDER` — one-time import of a data folder. All or nothing; refuses to overwrite a database that has data unless `--replace` is given. Prints counts and problems only, never amounts or account names.
- `python -m advancedpf_server export --db FILE --to FOLDER` — writes the database back out in the exact formats the dashboard reads.
- `python -m advancedpf_server stats --db FILE` — row counts.
- `--key-file FILE` opens a SQLCipher-encrypted database (needs the `sqlcipher3` package). The key is read from a file, never from the command line.

Run from the `server/` folder, or with `PYTHONPATH=server`. Tests: `python3 -m pytest test/py` from the repository root, on mock data.
