#!/usr/bin/env python3
"""Real SQLite and archive restore checks in temporary directories, not production."""
import hashlib
import io
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SOURCE = (ROOT / 'scripts/pishkan').read_text()
FUNCTIONS = SOURCE[SOURCE.index('cmd_backup() ('):SOURCE.index('\n# ---------------------------------------------------------------------------\n# update / rollback')]


class RestorePreflight(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.uploads = self.root / 'uploads'
        self.backups = self.root / 'backups'
        self.temp = self.root / 'temp'
        self.bin = self.root / 'bin'
        for d in (self.uploads, self.backups, self.temp, self.bin): d.mkdir()
        (self.uploads / 'old.txt').write_text('old-document')
        self.database = self.root / 'current.sqlite'
        self.make_db(self.database, 'old-data')
        sqlite_cmd = self.bin / 'sqlite3'
        sqlite_cmd.write_text('''#!/usr/bin/env python3
import re, sqlite3, sys
match = re.fullmatch(r"\\.backup '([^']+)'", sys.argv[2])
if not match: raise SystemExit(1)
with sqlite3.connect(sys.argv[1]) as source, sqlite3.connect(match.group(1)) as dest:
    source.backup(dest)
''')
        sqlite_cmd.chmod(0o700)
        self.envfile = self.root / 'env'
        self.envfile.write_text(f'DB_DRIVER=sqlite\nSQLITE_FILE={self.database}\nAPP_VERSION=1.0.0\n')

    @staticmethod
    def make_db(file, value):
        with sqlite3.connect(file) as db:
            db.execute('CREATE TABLE sample (value text)')
            db.execute('INSERT INTO sample VALUES (?)', (value,))

    def package(self, corrupt=False, symlink=False, corrupt_gzip=False, extra_database=False, mismatch_manifest=False):
        db = self.root / 'source.sqlite'
        self.make_db(db, 'restored-data')
        db_bytes = db.read_bytes() if not corrupt else b'not a sqlite database'
        upload = io.BytesIO()
        with tarfile.open(fileobj=upload, mode='w:gz') as tar:
            member = tarfile.TarInfo('./link' if symlink else './new.txt')
            if symlink:
                member.type = tarfile.SYMTYPE
                member.linkname = 'elsewhere'
                tar.addfile(member)
            else:
                data = b'new-document'
                member.size = len(data)
                tar.addfile(member, io.BytesIO(data))
        upload_bytes = bytearray(upload.getvalue())
        if corrupt_gzip: upload_bytes[-8] ^= 1
        upload_bytes = bytes(upload_bytes)
        manifest = json.dumps({'databaseFile': 'database.dump' if mismatch_manifest else 'database.sqlite', 'uploadsFile': 'uploads.tar.gz',
                               'databaseChecksum': hashlib.sha256(db_bytes).hexdigest(),
                               'uploadsChecksum': hashlib.sha256(upload_bytes).hexdigest()}).encode()
        archive = self.root / 'source.tar.gz'
        components = [('database.sqlite', db_bytes), ('uploads.tar.gz', upload_bytes), ('manifest.json', manifest)]
        if extra_database: components.append(('database.dump', b'extra-dump'))
        with tarfile.open(archive, 'w:gz') as tar:
            for name, data in components:
                member = tarfile.TarInfo('./' + name)
                member.size = len(data)
                tar.addfile(member, io.BytesIO(data))
        (self.root / 'source.tar.gz.sha256').write_text(f'{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}\n')
        return archive

    def run_restore(self, archive, stop_failure=False):
        script = '''set -Eeuo pipefail
SCRIPT_DIR="$PWD/scripts"
. scripts/lib/common.sh
''' + FUNCTIONS + '''
require_root() { :; }
current_release() { printf '%s' "$TEST_RELEASE"; }
systemctl() { if [ "$1" = stop ] && [ "${STOP_FAIL:-0}" = 1 ]; then return 1; fi; return 0; }
wait_for_health() { return 0; }
cmd_restore "$TEST_ARCHIVE" --yes
'''
        env = dict(os.environ, ENV_FILE=str(self.envfile), BACKUP_DIR=str(self.backups), UPLOAD_DIR=str(self.uploads),
                   TEST_RELEASE=str(self.root), TEST_ARCHIVE=str(archive), TMPDIR=str(self.temp),
                   PATH=f'{self.bin}:{os.environ["PATH"]}', APP_USER=subprocess.check_output(['id', '-un'], text=True).strip(),
                   APP_GROUP=subprocess.check_output(['id', '-gn'], text=True).strip(), STOP_FAIL='1' if stop_failure else '0')
        return subprocess.run(['bash', '-c', script], cwd=ROOT, env=env, text=True, capture_output=True)

    def value(self):
        with sqlite3.connect(self.database) as db: return db.execute('SELECT value FROM sample').fetchone()[0]

    def test_real_sqlite_restore_with_safety_backup(self):
        result = self.run_restore(self.package())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.value(), 'restored-data')
        self.assertEqual((self.uploads / 'new.txt').read_text(), 'new-document')
        self.assertFalse((self.uploads / 'old.txt').exists())
        self.assertEqual(len(list(self.backups.glob('*.tar.gz'))), 1)
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_corrupt_database_rejected_before_safety_or_replacement(self):
        result = self.run_restore(self.package(corrupt=True))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.value(), 'old-data')
        self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
        self.assertEqual(list(self.backups.iterdir()), [])
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_link_rejected_without_replacement(self):
        result = self.run_restore(self.package(symlink=True))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.value(), 'old-data')
        self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
        self.assertEqual(list(self.backups.iterdir()), [])
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_invalid_package_fails_closed_even_with_matching_checksums(self):
        for case in ('corrupt_gzip', 'extra_database', 'mismatch_manifest'):
            with self.subTest(case=case):
                # Reuse the original fixture without leaving a second source DB.
                source = self.root / 'source.sqlite'
                if source.exists(): source.unlink()
                result = self.run_restore(self.package(**{case: True}))
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.value(), 'old-data')
                self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
                self.assertEqual(list(self.backups.iterdir()), [])
                self.assertEqual(list(self.temp.iterdir()), [])

    def test_unavailable_current_database_fails_closed_without_bypassing_safety(self):
        archive = self.package()
        self.database.write_bytes(b'corrupt current database')
        result = self.run_restore(archive)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.database.read_bytes(), b'corrupt current database')
        self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
        self.assertEqual(list(self.backups.iterdir()), [])
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_service_stop_failure_cleans_private_workspace_and_keeps_data(self):
        result = self.run_restore(self.package(), stop_failure=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.value(), 'old-data')
        self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
        self.assertEqual(len(list(self.backups.glob('*.tar.gz'))), 1)
        self.assertEqual(list(self.temp.iterdir()), [])


if __name__ == '__main__': unittest.main()
