#!/usr/bin/env python3
"""Focused isolation and read-back checks for the disposable SQLite drill."""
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

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/lib/backup-restore-drill.py'
PACKAGE_SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/lib/backup-drill-package.py'


def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class RestoreDrillTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.scratch = self.root / 'scratch'
        self.scratch.mkdir()
        self.neighbor = self.scratch / 'important-existing-file'
        self.neighbor.write_text('must not change')
        self.db = self.root / 'backup.sqlite'
        with sqlite3.connect(self.db) as db:
            db.executescript("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('one'); CREATE TABLE schema_migrations(name TEXT); INSERT INTO schema_migrations VALUES ('001');")
        self.archive = self.root / 'uploads.tar.gz'
        self.make_archive('private/document.txt', b'customer document')

    def make_archive(self, name, data, link=False):
        with tarfile.open(self.archive, 'w:gz') as bundle:
            item = tarfile.TarInfo(name)
            if link:
                item.type = tarfile.SYMTYPE
                item.linkname = '/etc/passwd'
            else:
                item.size = len(data)
            bundle.addfile(item, None if link else io.BytesIO(data))

    def run_drill(self, db_hash=None, archive_hash=None):
        return subprocess.run(['python3', str(SCRIPT), '--database', str(self.db), '--uploads', str(self.archive),
                               '--scratch-root', str(self.scratch), '--database-sha256', db_hash or checksum(self.db),
                               '--uploads-sha256', archive_hash or checksum(self.archive)], capture_output=True, text=True)

    def check_cleanup(self):
        self.assertEqual(self.neighbor.read_text(), 'must not change')
        self.assertEqual(sorted(p.name for p in self.scratch.iterdir()), [self.neighbor.name])

    def test_success_restores_disposable_copies_and_does_not_touch_sources(self):
        before = (checksum(self.db), checksum(self.archive))
        result = self.run_drill()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {'ok': True, 'driver': 'sqlite', 'users': 1, 'files': 1, 'fileBytes': 17})
        self.assertEqual((checksum(self.db), checksum(self.archive)), before)
        self.check_cleanup()

    def test_bad_checksum_fails_without_deleting_other_files(self):
        result = self.run_drill(db_hash='0' * 64)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('checksum_mismatch', result.stderr)
        self.check_cleanup()

    def test_unsafe_archive_is_never_extracted(self):
        for name, link in [('../escape.txt', False), ('/absolute.txt', False), ('private/link', True)]:
            with self.subTest(name=name):
                self.make_archive(name, b'bad', link)
                result = self.run_drill()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('unsafe_archive', result.stderr)
                self.assertFalse((self.root / 'escape.txt').exists())
                self.check_cleanup()

    def test_corrupt_gzip_trailer_is_not_accepted_even_with_matching_hash(self):
        data = bytearray(self.archive.read_bytes())
        data[-8] ^= 1
        self.archive.write_bytes(data)
        result = self.run_drill()
        self.assertNotEqual(result.returncode, 0)
        self.check_cleanup()

    def test_portable_unpack_rejects_extra_and_duplicate_members(self):
        manifest = json.dumps({'format': 'pishkan-backup', 'version': 1, 'databaseFile': 'database.sqlite',
                               'uploadsFile': 'uploads.tar.gz', 'databaseChecksum': checksum(self.db),
                               'uploadsChecksum': checksum(self.archive)}).encode()
        for forbidden in ('../escape', 'database.sqlite'):
            with self.subTest(forbidden=forbidden):
                package = self.root / 'package.tar.gz'
                with tarfile.open(package, 'w:gz') as tar:
                    for name, data in [('database.sqlite', self.db.read_bytes()), ('uploads.tar.gz', self.archive.read_bytes()),
                                       ('manifest.json', manifest), ('application-key', b'key'), (forbidden, b'bad')]:
                        member = tarfile.TarInfo(name)
                        member.size = len(data)
                        tar.addfile(member, io.BytesIO(data))
                destination = self.root / ('extract-' + str(len(forbidden)))
                destination.mkdir(exist_ok=True)
                result = subprocess.run(['python3', str(PACKAGE_SCRIPT), str(package), str(destination), 'sqlite',
                                         checksum(self.db), checksum(self.archive)], capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse((self.root / 'escape').exists())

    def test_symlink_source_is_rejected(self):
        original = self.db
        self.db = self.root / 'linked.sqlite'
        self.db.symlink_to(original)
        result = self.run_drill()
        self.assertNotEqual(result.returncode, 0)
        self.check_cleanup()

    def test_postgres_without_server_tools_fails_closed(self):
        environment = dict(os.environ, PISHKAN_DRILL_PG_BIN=str(self.root / 'missing'))
        result = subprocess.run(['python3', str(SCRIPT), '--driver', 'postgres', '--database', str(self.db),
                                 '--uploads', str(self.archive), '--scratch-root', str(self.scratch),
                                 '--database-sha256', checksum(self.db), '--uploads-sha256', checksum(self.archive)],
                                capture_output=True, text=True, env=environment)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('postgres_must_run_unprivileged' if os.geteuid() == 0 else 'postgres_server_tools_missing', result.stderr)
        self.check_cleanup()

    def test_non_application_database_is_not_called_success(self):
        other = self.root / 'other.sqlite'
        with sqlite3.connect(other) as db:
            db.execute('CREATE TABLE unrelated(x TEXT)')
        self.db = other
        result = self.run_drill()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('sqlite_schema', result.stderr)
        self.check_cleanup()


if __name__ == '__main__':
    unittest.main()
