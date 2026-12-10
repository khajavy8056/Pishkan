#!/usr/bin/env python3
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'scripts' / 'lib' / 'server-health.py'


def run(*args, env=None, check=True):
    e = os.environ.copy()
    if env:
        e.update(env)
    p = subprocess.run([sys.executable, str(SCRIPT), *args], text=True, capture_output=True, env=e, timeout=120)
    if check and p.returncode != 0:
        raise AssertionError(f'command failed: {args}\nrc={p.returncode}\nstdout={p.stdout}\nstderr={p.stderr}')
    return p


def test_status_json_shape():
    p = run('--mode', 'status', '--json')
    data = json.loads(p.stdout)
    for key in ['timestamp', 'context', 'cpu', 'memory', 'disk', 'network', 'system', 'database', 'website', 'services', 'email', 'backup', 'score']:
        assert key in data, key
    score = data['score']
    assert 'overall_percent' in score
    assert 'overall_status' in score
    assert isinstance(score['sections'], list)
    assert len(score['sections']) >= 8
    # every section has required keys
    for s in score['sections']:
        for k in ['key', 'title', 'status', 'earned', 'max', 'reason']:
            assert k in s, (s.get('key'), k)
        assert s['status'] in ('ok', 'warn', 'crit', 'unknown', 'na')
        if s['status'] in ('unknown', 'na'):
            assert s['earned'] is None
        else:
            assert isinstance(s['earned'], int)
            assert isinstance(s['max'], int)
            assert 0 <= s['earned'] <= s['max']
    # overall percent must be within 0..100 or None
    if score['overall_percent'] is not None:
        assert 0 <= score['overall_percent'] <= 100
    print('ok - status json shape')


def test_status_human_output():
    p = run('--mode', 'status')
    out = p.stdout
    assert 'PISHKAN SERVER STATUS & HEALTH DASHBOARD' in out
    assert ('Health Score' in out or 'HEALTH SCORE' in out)
    assert 'CPU' in out
    assert 'PostgreSQL' in out
    assert 'Backup' in out
    print('ok - status human output')


def test_repair_dry_run():
    p = run('--mode', 'repair', '--dry-run')
    out = p.stdout
    assert ('Auto Repair Report' in out or 'AUTO REPAIR REPORT' in out)
    assert 'Health score' in out
    assert 'Issues found:' in out
    assert 'Issues fixed:' in out
    assert 'No database/user/file/email/volume data was deleted.' in out
    print('ok - repair dry run')


def test_fake_env_context():
    with tempfile.TemporaryDirectory() as td:
        env_file = os.path.join(td, 'pishkan.env')
        with open(env_file, 'w') as f:
            f.write('DOMAIN=example.test\nAPP_URL=https://example.test\nPORT=3000\nDB_HOST=127.0.0.1\nDB_PORT=5432\nDB_NAME=pishkan\nDB_USER=pishkan\nDB_PASSWORD=secret\n')
        p = run('--mode', 'status', '--json', env={'PISHKAN_ENV_FILE': env_file})
        data = json.loads(p.stdout)
        assert data['context']['domain'] == 'example.test'
        assert data['website']['dns']['ok'] is False  # example.test should not resolve
        # DB connection can't succeed without psql/server, but must not crash
        assert data['database']['status'] in ('unknown', 'crit', 'warn', 'ok')
        print('ok - fake env context')


def test_repair_does_not_delete_protected_paths():
    # Ensure dry-run reports no destructive action and does not touch protected dirs.
    with tempfile.TemporaryDirectory() as td:
        protected = os.path.join(td, 'uploads')
        os.makedirs(protected)
        sentinel = os.path.join(protected, 'important.txt')
        with open(sentinel, 'w') as f:
            f.write('do-not-delete')
        env_file = os.path.join(td, 'pishkan.env')
        with open(env_file, 'w') as f:
            f.write(f'UPLOAD_DIR={protected}\nDB_NAME=pishkan\nDB_USER=pishkan\n')
        p = run('--mode', 'repair', '--dry-run', env={'PISHKAN_ENV_FILE': env_file})
        assert os.path.exists(sentinel)
        assert open(sentinel).read() == 'do-not-delete'
        print('ok - protected paths untouched')


def test_json_output_is_valid_and_stable_keys():
    p = run('--mode', 'status', '--json')
    data = json.loads(p.stdout)
    # numeric score sanity
    score = data['score']
    total_max = score['total_max']
    total_earned = score['total_earned']
    assert isinstance(total_max, int)
    assert isinstance(total_earned, int)
    assert total_earned <= total_max
    print('ok - json score math')


def main():
    tests = [
        test_status_json_shape,
        test_status_human_output,
        test_repair_dry_run,
        test_fake_env_context,
        test_repair_does_not_delete_protected_paths,
        test_json_output_is_valid_and_stable_keys,
    ]
    failed = 0
    for t in tests:
        try:
            t()
        except Exception as e:
            failed += 1
            print(f'FAIL - {t.__name__}: {e}')
    print(f'--- {len(tests)-failed}/{len(tests)} passed ---')
    return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
