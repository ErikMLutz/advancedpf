import os
import subprocess
import sys

import pytest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPO_ROOT, 'server'))
sys.path.insert(0, os.path.join(REPO_ROOT, 'scripts'))

TODAY = '2026-12-31'


def make_mock(folder, seed=42):
    subprocess.run(['node', os.path.join(REPO_ROOT, 'scripts', 'generate-mock-data.mjs'),
                    '--out', str(folder), '--seed', str(seed), '--today', TODAY],
                   check=True, capture_output=True)
    return folder


@pytest.fixture(scope='session')
def mock_dir(tmp_path_factory):
    return make_mock(tmp_path_factory.mktemp('mock'))
