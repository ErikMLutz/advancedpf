"""The repository is public: make sure no data folder is ever committed."""
import os
import re
import subprocess

from conftest import REPO_ROOT


def tracked_files():
    out = subprocess.run(['git', 'ls-files'], cwd=REPO_ROOT, capture_output=True, text=True, check=True)
    return out.stdout.splitlines()


def test_no_data_files_tracked():
    for path in tracked_files():
        assert not path.startswith('data/'), path
        assert not path.startswith('mock-data/'), path
        assert not path.startswith('web/data/'), path
        assert not path.endswith(('.db', '.sqlite', '.sqlite3')), path


def test_gitignore_covers_data_folders():
    with open(os.path.join(REPO_ROOT, '.gitignore')) as f:
        ignored = f.read().split()
    for entry in ('data/', 'web/data/', 'mock-data/', '*.db'):
        assert entry in ignored, entry


PRIVATE = {
    'a private network address': r'\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b',
    'an email address': r'\b[\w.+-]+@(?!example\.)[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b',
    'a home folder': r'/(?:Users|home)/(?!runner\b)[a-z][\w.-]+/',
    'a private key or token': r'-----BEGIN [A-Z ]*PRIVATE KEY|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_\w{30,}|\bsk-[\w-]{20,}|\bAKIA[A-Z0-9]{16}\b',
    'a tailnet or home hostname': r'\b[\w-]+\.(?:ts\.net|lan|home\.arpa)\b',
}


def private_parts(text):
    return [what for what, pattern in PRIVATE.items() if re.search(pattern, text)]


def test_nothing_identifying_is_committed():
    found = []
    for path in tracked_files():
        if path.startswith('web/vendor/') or path in ('package-lock.json', 'test/py/test_repo_guard.py'):
            continue
        with open(os.path.join(REPO_ROOT, path), 'rb') as f:
            found += [f'{path} has {what}' for what in private_parts(f.read().decode('utf-8', 'ignore'))]
    assert found == []


def test_the_search_for_private_details_works():
    for text in ('http://192.168.1.20:8000', 'ssh 100.101.102.103', 'someone@mail.com', '/Users/someone/repos', 'box.tail1234.ts.net'):
        assert private_parts(text), text
    for text in ('http://127.0.0.1:8000', 'version 1.10.2.3', 'contact@example.com', 'actions/checkout@v4', '0.0.0.0'):
        assert not private_parts(text), text
