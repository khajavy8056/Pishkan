#!/usr/bin/env python3
"""CLI backup safety with a fake dump tool. This is not a PostgreSQL restore test."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SOURCE = (ROOT / 'scripts/pishkan').read_text()
BACKUP_FUNCTION = SOURCE[SOURCE.index('cmd_backup() ('):SOURCE.index('\nsafe_extract() {')]


class CliBackupSafety(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        self.dest = self.root / 'backups'
        self.dest.mkdir()
        self.uploads = self.root / 'uploads'
        self.uploads.mkdir()
        (self.uploads / 'client.txt').write_text('private fixture')
        self.release = self.root / 'release'
        self.release.mkdir()
        (self.release / '.release-commit').write_text('testcommit')
        self.executable('date', '#!/bin/sh\necho 20260101T000000Z\n')
        self.executable('pg_restore', '#!/bin/sh\n[ "${FAIL_RESTORE_LIST:-0}" != 1 ]\n')
        self.executable('pg_dump', '''#!/bin/sh
for arg in "$@"; do case "$arg" in --file) shift;; esac; done
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--file" ]; then shift; printf 'database-fixture' > "$1"; break; fi
  shift
done
[ "${FAIL_DUMP:-0}" != 1 ]
'''.replace('for arg in "$@"; do case "$arg" in --file) shift;; esac; done\n', ''))

    def executable(self, name, text):
        file = self.bin / name
        file.write_text(text)
        file.chmod(0o755)

    def run_backup(self, fail=False, configured_upload=None, use_override=True):
        script = '''set -Eeuo pipefail
. scripts/lib/common.sh
read_env_value() { case "$1" in DB_DRIVER) echo postgres;; APP_VERSION) echo 1.0.1;; DB_PASSWORD) echo test;; esac; }
current_release() { printf '%s' "$TEST_RELEASE"; }
''' + BACKUP_FUNCTION + '''
if cmd_backup --quiet --dest "$TEST_DEST"; then exit 0; else exit 9; fi
'''
        env_file = self.root / 'env'
        env_file.write_text('' if configured_upload is None else f'UPLOAD_DIR={configured_upload}\n')
        env = dict(os.environ, PATH=f'{self.bin}:{os.environ["PATH"]}', TEST_DEST=str(self.dest), ENV_FILE=str(env_file),
                   TEST_RELEASE=str(self.release), FAIL_DUMP='1' if fail else '0')
        if use_override:
            env['UPLOAD_DIR'] = str(self.uploads)
        else:
            env.pop('UPLOAD_DIR', None)
        return subprocess.run(['bash', '-c', script], cwd=ROOT, env=env, text=True, capture_output=True)

    def test_backups_in_same_second_never_overwrite_and_checksum_is_portable(self):
        first = self.run_backup()
        self.assertEqual(first.returncode, 0, first.stderr)
        second = self.run_backup()
        self.assertEqual(second.returncode, 0, second.stderr)
        archives = sorted(self.dest.glob('pishkan-backup-*.tar.gz'))
        self.assertEqual(len(archives), 2)
        for archive in archives:
            self.assertEqual(archive.stat().st_mode & 0o777, 0o600)
            checked = subprocess.run(['sha256sum', '-c', archive.name + '.sha256'], cwd=self.dest, capture_output=True)
            self.assertEqual(checked.returncode, 0, checked.stderr)
        self.assertEqual(list(self.dest.glob('.pishkan-backup-*')), [])

    def test_configured_custom_upload_tree_is_in_archive(self):
        import tarfile
        import io
        custom = self.root / 'custom-uploads'
        custom.mkdir()
        (custom / 'customer-document.txt').write_text('custom storage document')
        result = self.run_backup(configured_upload=custom, use_override=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        archive = next(self.dest.glob('*.tar.gz'))
        with tarfile.open(archive, 'r:gz') as outer:
            uploads = outer.extractfile('./uploads.tar.gz').read()
        with tarfile.open(fileobj=io.BytesIO(uploads), mode='r:gz') as files:
            self.assertEqual(files.extractfile('./customer-document.txt').read(), b'custom storage document')
            self.assertNotIn('./client.txt', files.getnames())

    def test_configured_path_conflicting_with_override_fails_closed(self):
        custom = self.root / 'other-uploads'
        custom.mkdir()
        result = self.run_backup(configured_upload=custom)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('differs from the API configuration', result.stderr)
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_destination_nested_in_uploads_is_rejected(self):
        self.dest = self.uploads / 'nested-backups'
        result = self.run_backup()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('must not be inside the upload tree', result.stderr)
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_missing_upload_directory_is_not_recreated(self):
        import shutil
        shutil.rmtree(self.uploads)
        result = self.run_backup()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.uploads.exists())
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_dump_failure_even_in_conditional_publishes_nothing(self):
        result = self.run_backup(fail=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_symlink_upload_cannot_produce_a_successful_backup(self):
        (self.uploads / 'link').symlink_to('client.txt')
        result = self.run_backup()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_unreadable_dump_cannot_produce_a_successful_backup(self):
        self.executable('pg_restore', '#!/bin/sh\nexit 1\n')
        result = self.run_backup()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_readback_failure_publishes_nothing(self):
        self.executable('tar', '#!/bin/sh\ncase "$1" in -xOzf) printf corrupted; exit 0;; esac\nexec /usr/bin/tar "$@"\n')
        result = self.run_backup()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(self.dest.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
