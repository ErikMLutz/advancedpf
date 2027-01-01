"""Every page must lock itself down: no code from other sites, and no way to send data to one."""
import glob
import os
import re

import pytest

from conftest import REPO_ROOT

PAGES = sorted(glob.glob(os.path.join(REPO_ROOT, 'web', '**', '*.html'), recursive=True))


@pytest.mark.parametrize('path', PAGES, ids=os.path.basename)
def test_page_only_talks_to_its_own_server(path):
    with open(path) as f:
        html = f.read()
    policy = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)">', html)
    assert policy, 'no content policy'
    assert policy.start() < html.index('<script'), 'the policy must come before the first script'
    rules = dict(rule.strip().split(' ', 1) for rule in policy[1].split(';'))
    assert rules['default-src'] == rules['form-action'] == rules['base-uri'] == "'none'"
    for name, allowed in rules.items():
        assert set(allowed.split()) <= {"'none'", "'self'", "'unsafe-inline'", "'unsafe-eval'", 'data:'}, name
    assert "'unsafe-inline'" not in rules['script-src']
    assert not re.search(r'<(script|link|img|iframe)[^>]+(src|href)="(https?:)?//', html), 'loads something from another site'
