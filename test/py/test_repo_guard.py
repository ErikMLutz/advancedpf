"""The repository is public: make sure no data folder is ever committed."""
import os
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
