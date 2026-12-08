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
FUNCTIONS = SOURCE[SOURCE.index('backup_helper() {'):SOURCE.index('\n# ---------------------------------------------------------------------------\n# update / rollback')]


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
import os, re, sqlite3, sys
if os.environ.get('REQUIRE_STOP_BEFORE_BACKUP') == '1':
    with open(os.environ['EVENT_LOG']) as events:
        if events.read().splitlines() != ['stop', 'show']: raise SystemExit('backup before confirmed stop')
match = re.fullmatch(r"\\.backup '([^']+)'", sys.argv[2])
if not match: raise SystemExit(1)
with sqlite3.connect(sys.argv[1]) as source, sqlite3.connect(match.group(1)) as dest:
    source.backup(dest)
''')
        sqlite_cmd.chmod(0o700)
        self.envfile = self.root / 'env'
        self.source_key = 'a' * 64
        self.envfile.write_text(f'DB_DRIVER=sqlite\nSQLITE_FILE={self.database}\nAPP_VERSION=1.0.0\nDATABASE_URL=destination-connection-unchanged\nAPP_ENCRYPTION_KEY={self.source_key}\n')
        self.envfile.chmod(0o600)
        self.recovery = self.root / 'recovery'
        self.recovery.write_text('integration-recovery-phrase-with-many-characters\n')
        self.recovery.chmod(0o600)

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

    def run_restore(self, archive, stop_failure=False, recovery_file=None, extra=(), active_after_stop=False, fail_upload_move=False, kill_upload_move=False, require_stopped_backup=False, use_override=True):
        script = '''set -Eeuo pipefail
SCRIPT_DIR="$PWD/scripts"
. scripts/lib/common.sh
''' + FUNCTIONS + '''
require_root() { :; }
current_release() { printf '%s' "$TEST_RELEASE"; }
systemctl() {
  printf '%s\n' "$1" >> "$EVENT_LOG"
  if [ "$1" = stop ] && [ "${STOP_FAIL:-0}" = 1 ]; then return 1; fi
  if [ "$1" = show ]; then
    if [ "${ACTIVE_AFTER_STOP:-0}" = error ]; then return 1; fi
    if [ "${ACTIVE_AFTER_STOP:-0}" = 1 ]; then echo active; else echo inactive; fi
  fi
  return 0
}
wait_for_health() { return 0; }
mv() {
  if [[ "$*" == *'.restore-stage.'* ]] && [[ "$*" == *'/uploads' ]]; then
    if [ "${KILL_UPLOAD_MOVE:-0}" = 1 ]; then kill -KILL "$BASHPID"; fi
    if [ "${FAIL_UPLOAD_MOVE:-0}" = 1 ]; then return 1; fi
  fi
  command mv "$@"
}
cmd_restore "$TEST_ARCHIVE" --yes "$@"
'''
        env = dict(os.environ, ENV_FILE=str(self.envfile), CONFIG_DIR=str(self.root), BACKUP_DIR=str(self.backups), UPLOAD_DIR=str(self.uploads),
                   TEST_RELEASE=str(self.root), TEST_ARCHIVE=str(archive), TMPDIR=str(self.temp),
                   PATH=f'{self.bin}:{os.environ["PATH"]}', APP_USER=subprocess.check_output(['id', '-un'], text=True).strip(),
                   APP_GROUP=subprocess.check_output(['id', '-gn'], text=True).strip(), STOP_FAIL='1' if stop_failure else '0',
                   ACTIVE_AFTER_STOP='error' if active_after_stop == 'error' else ('1' if active_after_stop else '0'),
                   FAIL_UPLOAD_MOVE='1' if fail_upload_move else '0', KILL_UPLOAD_MOVE='1' if kill_upload_move else '0',
                   REQUIRE_STOP_BEFORE_BACKUP='1' if require_stopped_backup else '0', EVENT_LOG=str(self.root / 'service-events'))
        if not use_override:
            env.pop('UPLOAD_DIR', None)
        args = (['--recovery-file', str(recovery_file)] if recovery_file else []) + list(extra)
        return subprocess.run(['bash', '-c', script, 'test-cli', *args], cwd=ROOT, env=env, text=True, capture_output=True)

    def run_encrypted_backup(self, recovery_file=None, automatic=False):
        script = '''set -Eeuo pipefail
SCRIPT_DIR="$PWD/scripts"
. scripts/lib/common.sh
''' + FUNCTIONS + '''
current_release() { printf '%s' "$TEST_RELEASE"; }
cmd_backup --quiet "$@"
'''
        env = dict(os.environ, ENV_FILE=str(self.envfile), BACKUP_DIR=str(self.backups), UPLOAD_DIR=str(self.uploads),
                   TEST_RELEASE=str(self.root), TMPDIR=str(self.temp),
                   PATH=f'{self.bin}:{os.environ["PATH"]}')
        args = [] if automatic else ['--recovery-file', str(recovery_file or self.recovery)]
        return subprocess.run(['bash', '-c', script, 'test-cli', *args], cwd=ROOT, env=env, text=True, capture_output=True)

    def value(self):
        with sqlite3.connect(self.database) as db: return db.execute('SELECT value FROM sample').fetchone()[0]

    def test_real_sqlite_restore_with_safety_backup(self):
        result = self.run_restore(self.package(), require_stopped_backup=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.value(), 'restored-data')
        self.assertEqual((self.uploads / 'new.txt').read_text(), 'new-document')
        self.assertFalse((self.uploads / 'old.txt').exists())
        self.assertEqual(len(list(self.backups.glob('*.tar.gz'))), 1)
        self.assertFalse((self.root / 'restore-in-progress').exists())
        self.assertEqual((self.root / 'service-events').read_text().splitlines(), ['stop', 'show', 'start'])
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_restore_uses_configured_custom_upload_path(self):
        other = self.root / 'custom-uploads'
        other.mkdir()
        (other / 'old-custom.txt').write_text('custom-before-restore')
        self.envfile.write_text(self.envfile.read_text() + f'UPLOAD_DIR={other}\n')
        result = self.run_restore(self.package(), use_override=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((other / 'new.txt').read_text(), 'new-document')
        self.assertFalse((other / 'old-custom.txt').exists())
        self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
        self.assertEqual(self.value(), 'restored-data')

    def test_restore_rejects_conflicting_upload_path_before_service_stop(self):
        other = self.root / 'other-uploads'
        other.mkdir()
        self.envfile.write_text(self.envfile.read_text() + f'UPLOAD_DIR={other}\n')
        result = self.run_restore(self.package())
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('differs from the API configuration', result.stderr)
        self.assertEqual(self.value(), 'old-data')
        self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
        self.assertFalse((self.root / 'service-events').exists())

    def test_interrupted_partial_restore_leaves_guard_and_blocks_retry(self):
        archive = self.package()
        result = self.run_restore(archive, fail_upload_move=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.value(), 'restored-data')  # DB was switched before injected failure
        self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
        self.assertTrue((self.root / 'restore-in-progress').exists())
        self.assertEqual((self.root / 'service-events').read_text().splitlines(), ['stop', 'show'])
        self.assertEqual(len(list(self.backups.glob('*.tar.gz'))), 1)
        self.assertEqual(list(self.temp.iterdir()), [])
        self.assertEqual(list(self.root.glob('uploads.restore-stage.*')), [])
        result = self.run_restore(archive)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.root / 'service-events').read_text().splitlines(), ['stop', 'show'])
        self.assertIn('ConditionPathExists=!/etc/pishkan/restore-in-progress', (ROOT / 'deploy/systemd/pishkan-api.service').read_text())

    def test_sigkill_during_switch_retains_guard_and_evidence(self):
        archive = self.package()
        result = self.run_restore(archive, kill_upload_move=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((self.root / 'restore-in-progress').exists())
        self.assertEqual(self.value(), 'restored-data')
        previous = list(self.root.glob('uploads.pre-restore-*'))
        self.assertEqual(len(previous), 1)
        self.assertEqual((previous[0] / 'old.txt').read_text(), 'old-document')
        self.assertEqual((self.root / 'service-events').read_text().splitlines(), ['stop', 'show'])
        self.assertTrue(list(self.root.glob('uploads.restore-stage.*')))  # SIGKILL bypasses cleanup
        self.assertNotEqual(self.run_restore(archive).returncode, 0)
        self.assertEqual((self.root / 'service-events').read_text().splitlines(), ['stop', 'show'])

    def test_encrypted_backup_and_restore_with_independent_phrase_and_application_key(self):
        created = self.run_encrypted_backup()
        self.assertEqual(created.returncode, 0, created.stderr)
        archives = list(self.backups.glob('*.pishkan.enc'))
        self.assertEqual(len(archives), 1)
        archive = archives[0]
        self.assertEqual(archive.read_bytes()[:8], b'PSHBAK01')
        self.assertNotIn(self.source_key.encode(), archive.read_bytes())
        self.assertNotIn(b'old-document', archive.read_bytes())
        self.assertEqual(archive.stat().st_mode & 0o777, 0o600)
        self.assertEqual(list(self.backups.glob('*.tar.gz')), [])
        with sqlite3.connect(self.database) as db: db.execute("UPDATE sample SET value='different-installation'")
        (self.uploads / 'old.txt').write_text('changed')
        new_key = 'b' * 64
        self.envfile.write_text(self.envfile.read_text().replace(self.source_key, new_key))
        result = self.run_restore(archive, recovery_file=self.recovery)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.value(), 'old-data')
        self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
        text = self.envfile.read_text()
        self.assertIn('APP_ENCRYPTION_KEY=' + self.source_key, text)
        self.assertIn('DATABASE_URL=destination-connection-unchanged', text)
        self.assertEqual(len(list(self.backups.glob('*.pishkan.enc'))), 2)
        self.assertEqual(list(self.backups.glob('*.tar.gz')), [])
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_encrypted_wrong_phrase_and_tampering_never_replace_data(self):
        created = self.run_encrypted_backup()
        self.assertEqual(created.returncode, 0, created.stderr)
        archive = next(self.backups.glob('*.pishkan.enc'))
        wrong = self.root / 'wrong-recovery'
        wrong.write_text('incorrect-recovery-phrase-with-many-characters\n')
        wrong.chmod(0o600)
        before_env = self.envfile.read_bytes()
        for damaged in (False, True):
            if damaged:
                data = bytearray(archive.read_bytes()); data[len(data) // 2] ^= 1
                archive.write_bytes(data)
                Path(str(archive) + '.sha256').write_text(f'{hashlib.sha256(data).hexdigest()}  {archive.name}\n')
            result = self.run_restore(archive, recovery_file=self.recovery if damaged else wrong)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(self.value(), 'old-data')
            self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
            self.assertEqual(self.envfile.read_bytes(), before_env)
            self.assertEqual(len(list(self.backups.glob('*.pishkan.enc'))), 1)
            self.assertEqual(list(self.temp.iterdir()), [])

    def test_sidecar_must_describe_the_exact_backup_not_an_unrelated_file(self):
        archive = self.package()
        other = self.root / 'different-file'
        other.write_bytes(b'unrelated known content')
        Path(str(archive) + '.sha256').write_text(f'{hashlib.sha256(other.read_bytes()).hexdigest()}  {other.name}\n')
        result = self.run_restore(archive)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.value(), 'old-data')
        self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
        self.assertFalse((self.root / 'service-events').exists())

    def test_single_file_encrypted_restore_requires_authentication_without_sidecar(self):
        self.assertEqual(self.run_encrypted_backup().returncode, 0)
        archive = next(self.backups.glob('*.pishkan.enc'))
        Path(str(archive) + '.sha256').unlink()
        original = archive.read_bytes()
        wrong = self.root / 'wrong-recovery'
        wrong.write_text('incorrect-recovery-phrase-with-many-characters\n')
        wrong.chmod(0o600)
        for recovery, data in ((wrong, original), (self.recovery, original[:-1] + bytes([original[-1] ^ 1]))):
            archive.write_bytes(data)
            result = self.run_restore(archive, recovery_file=recovery)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(self.value(), 'old-data')
            self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
            self.assertFalse((self.root / 'service-events').exists())
            self.assertEqual(list(self.temp.iterdir()), [])
        archive.write_bytes(original)
        with sqlite3.connect(self.database) as db: db.execute("UPDATE sample SET value='changed'")
        self.assertEqual(self.run_restore(archive, recovery_file=self.recovery).returncode, 0)
        self.assertEqual(self.value(), 'old-data')

    def test_unsafe_recovery_file_rejected_without_publishing(self):
        self.recovery.chmod(0o644)
        result = self.run_encrypted_backup()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(self.backups.iterdir()), [])
        self.recovery.chmod(0o600)
        self.recovery.write_text('too-short')
        result = self.run_encrypted_backup()
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('too-short', result.stderr)
        self.assertEqual(list(self.backups.iterdir()), [])
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_configured_timer_mode_encrypts_and_fails_closed_on_bad_configuration(self):
        with self.envfile.open('a') as env: env.write(f'BACKUP_RECOVERY_FILE={self.recovery}\n')
        result = self.run_encrypted_backup(automatic=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(list(self.backups.glob('*.pishkan.enc'))), 1)
        self.assertEqual(list(self.backups.glob('*.tar.gz')), [])
        self.recovery.unlink()
        result = self.run_encrypted_backup(automatic=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len(list(self.backups.glob('*.pishkan.enc'))), 1)
        self.assertEqual(list(self.backups.glob('*.tar.gz')), [])
        with self.envfile.open('a') as env: env.write('BACKUP_RECOVERY_FILE=\n')
        result = self.run_encrypted_backup(automatic=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len(list(self.backups.glob('*.pishkan.enc'))), 1)
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_ambiguous_destination_key_is_rejected_before_database_replacement(self):
        created = self.run_encrypted_backup()
        self.assertEqual(created.returncode, 0, created.stderr)
        archive = next(self.backups.glob('*.pishkan.enc'))
        with self.envfile.open('a') as env:
            env.write('APP_ENCRYPTION_KEY=' + 'b' * 64 + '\n')
        before_env = self.envfile.read_bytes()
        result = self.run_restore(archive, recovery_file=self.recovery)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.value(), 'old-data')
        self.assertEqual(self.envfile.read_bytes(), before_env)
        self.assertEqual(len(list(self.backups.glob('*.pishkan.enc'))), 1)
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

    def test_emergency_recovers_corrupt_sqlite_after_encrypted_forensic_capture(self):
        created = self.run_encrypted_backup()
        self.assertEqual(created.returncode, 0, created.stderr)
        backup = next(self.backups.glob('pishkan-backup-*.pishkan.enc'))
        self.database.write_bytes(b'corrupt-db-evidence')
        Path(str(self.database) + '-wal').write_bytes(b'current-wal')
        Path(str(self.database) + '-shm').write_bytes(b'current-shm')
        (self.uploads / 'old.txt').write_text('important-current-upload')
        (self.uploads / 'outside-link').symlink_to(self.envfile)
        previous_key = 'b' * 64
        self.envfile.write_text(self.envfile.read_text().replace(self.source_key, previous_key))
        old_env = self.envfile.read_bytes()
        result = self.run_restore(backup, recovery_file=self.recovery, extra=('--emergency-no-db-backup', '--ack-emergency', 'NO_DATABASE_BACKUP'))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.value(), 'old-data')
        self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
        self.assertIn('APP_ENCRYPTION_KEY=' + self.source_key, self.envfile.read_text())
        evidence = list(self.backups.glob('pishkan-evidence-*.pishkan.enc'))
        self.assertEqual(len(evidence), 1)
        self.assertNotIn(b'corrupt-db-evidence', evidence[0].read_bytes())
        self.assertNotIn(previous_key.encode(), evidence[0].read_bytes())
        decoded = self.root / 'evidence.tar.gz'
        decrypt = subprocess.run(['node', 'scripts/lib/backup-crypto-cli.mjs', 'decrypt', str(evidence[0]), str(decoded), str(self.recovery)], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(decrypt.returncode, 0, decrypt.stderr)
        with tarfile.open(decoded, 'r:gz') as tar:
            self.assertEqual(tar.extractfile('./database.sqlite').read(), b'corrupt-db-evidence')
            self.assertEqual(tar.extractfile('./database.sqlite-wal').read(), b'current-wal')
            self.assertEqual(tar.extractfile('./database.sqlite-shm').read(), b'current-shm')
            self.assertEqual(tar.extractfile('./environment.env').read(), old_env)
            manifest = json.load(tar.extractfile('./evidence.json'))
            self.assertFalse(manifest['databaseBackup'])
            self.assertTrue(manifest['files']['database.sqlite']['present'])
            uploads = io.BytesIO(tar.extractfile('./uploads.tar.gz').read())
        with tarfile.open(fileobj=uploads, mode='r:gz') as tar:
            self.assertEqual(tar.extractfile('./old.txt').read(), b'important-current-upload')
            self.assertTrue(tar.getmember('./outside-link').issym())
        self.assertEqual((self.root / 'service-events').read_text().splitlines(), ['stop', 'show', 'start'])
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_emergency_requires_explicit_ack_and_an_encrypted_input(self):
        created = self.run_encrypted_backup()
        self.assertEqual(created.returncode, 0, created.stderr)
        backup = next(self.backups.glob('pishkan-backup-*.pishkan.enc'))
        self.database.write_bytes(b'corrupt-db-evidence')
        for args in [('--emergency-no-db-backup',), ('--emergency-no-db-backup', '--ack-emergency', 'wrong'), ('--ack-emergency', 'NO_DATABASE_BACKUP')]:
            result = self.run_restore(backup, recovery_file=self.recovery, extra=args)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(self.database.read_bytes(), b'corrupt-db-evidence')
            self.assertFalse((self.root / 'service-events').exists())
            self.assertEqual(list(self.backups.glob('pishkan-evidence-*')), [])
        plaintext = self.package()
        result = self.run_restore(plaintext, extra=('--emergency-no-db-backup', '--ack-emergency', 'NO_DATABASE_BACKUP'))
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / 'service-events').exists())

    def test_emergency_stops_if_service_remains_active_or_evidence_cannot_be_published(self):
        created = self.run_encrypted_backup()
        self.assertEqual(created.returncode, 0, created.stderr)
        backup = next(self.backups.glob('pishkan-backup-*.pishkan.enc'))
        self.database.write_bytes(b'corrupt-db-evidence')
        ack = ('--emergency-no-db-backup', '--ack-emergency', 'NO_DATABASE_BACKUP')
        result = self.run_restore(backup, recovery_file=self.recovery, extra=ack, active_after_stop=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.database.read_bytes(), b'corrupt-db-evidence')
        self.assertEqual((self.root / 'service-events').read_text().splitlines(), ['stop', 'show'])
        self.assertEqual(list(self.backups.glob('pishkan-evidence-*')), [])
        (self.root / 'service-events').unlink()
        self.assertTrue((self.root / 'restore-in-progress').exists())
        (self.root / 'restore-in-progress').unlink()  # operator inspected the stopped test instance
        self.backups.chmod(0o500)
        try:
            result = self.run_restore(backup, recovery_file=self.recovery, extra=ack)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(self.database.read_bytes(), b'corrupt-db-evidence')
            self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
            self.assertEqual((self.root / 'service-events').read_text().splitlines(), ['stop', 'show'])
            self.assertEqual(list(self.backups.glob('pishkan-evidence-*')), [])
        finally: self.backups.chmod(0o700)
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_emergency_missing_sqlite_is_recorded_and_recovered(self):
        self.assertEqual(self.run_encrypted_backup().returncode, 0)
        backup = next(self.backups.glob('pishkan-backup-*.pishkan.enc'))
        self.database.unlink()
        result = self.run_restore(backup, recovery_file=self.recovery, extra=('--emergency-no-db-backup', '--ack-emergency', 'NO_DATABASE_BACKUP'))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.value(), 'old-data')
        evidence = next(self.backups.glob('pishkan-evidence-*.pishkan.enc'))
        decoded = self.root / 'evidence.tar.gz'
        subprocess.run(['node', 'scripts/lib/backup-crypto-cli.mjs', 'decrypt', str(evidence), str(decoded), str(self.recovery)], cwd=ROOT, check=True, capture_output=True)
        with tarfile.open(decoded, 'r:gz') as tar:
            manifest = json.load(tar.extractfile('./evidence.json'))
            self.assertFalse(manifest['files']['database.sqlite']['present'])

    def test_emergency_stop_or_state_query_failure_never_replaces_data(self):
        self.assertEqual(self.run_encrypted_backup().returncode, 0)
        backup = next(self.backups.glob('pishkan-backup-*.pishkan.enc'))
        self.database.write_bytes(b'corrupt-db')
        old_env = self.envfile.read_bytes()
        ack = ('--emergency-no-db-backup', '--ack-emergency', 'NO_DATABASE_BACKUP')
        for args, events in [({'stop_failure': True}, ['stop']), ({'active_after_stop': 'error'}, ['stop', 'show'])]:
            event_log = self.root / 'service-events'
            event_log.unlink(missing_ok=True)
            (self.root / 'restore-in-progress').unlink(missing_ok=True)  # each case simulates a separately reviewed incident
            result = self.run_restore(backup, recovery_file=self.recovery, extra=ack, **args)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(event_log.read_text().splitlines(), events)
            self.assertEqual(self.database.read_bytes(), b'corrupt-db')
            self.assertEqual(self.envfile.read_bytes(), old_env)
            self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
            self.assertEqual(list(self.backups.glob('pishkan-evidence-*')), [])
            self.assertEqual(list(self.temp.iterdir()), [])

    def test_emergency_rejects_unsafe_sqlite_wal_evidence(self):
        self.assertEqual(self.run_encrypted_backup().returncode, 0)
        backup = next(self.backups.glob('pishkan-backup-*.pishkan.enc'))
        self.database.write_bytes(b'corrupt-db')
        Path(str(self.database) + '-wal').symlink_to(self.envfile)
        old_env = self.envfile.read_bytes()
        result = self.run_restore(backup, recovery_file=self.recovery, extra=('--emergency-no-db-backup', '--ack-emergency', 'NO_DATABASE_BACKUP'))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.database.read_bytes(), b'corrupt-db')
        self.assertEqual(self.envfile.read_bytes(), old_env)
        self.assertTrue(Path(str(self.database) + '-wal').is_symlink())
        self.assertEqual(list(self.backups.glob('pishkan-evidence-*')), [])
        self.assertEqual((self.root / 'service-events').read_text().splitlines(), ['stop', 'show'])
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_emergency_rejects_source_backup_in_uploads(self):
        self.assertEqual(self.run_encrypted_backup().returncode, 0)
        original = next(self.backups.glob('pishkan-backup-*.pishkan.enc'))
        backup = self.uploads / original.name
        backup.write_bytes(original.read_bytes())
        Path(str(backup) + '.sha256').write_text(f'{hashlib.sha256(backup.read_bytes()).hexdigest()}  {backup.name}\n')
        before = backup.read_bytes()
        result = self.run_restore(backup, recovery_file=self.recovery, extra=('--emergency-no-db-backup', '--ack-emergency', 'NO_DATABASE_BACKUP'))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(backup.read_bytes(), before)
        self.assertEqual(self.value(), 'old-data')
        self.assertFalse((self.root / 'service-events').exists())
        self.assertEqual(list(self.backups.glob('pishkan-evidence-*')), [])
        self.assertEqual(list(self.temp.iterdir()), [])

    def test_service_stop_failure_cleans_private_workspace_and_keeps_data(self):
        result = self.run_restore(self.package(), stop_failure=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.value(), 'old-data')
        self.assertEqual((self.uploads / 'old.txt').read_text(), 'old-document')
        self.assertEqual(len(list(self.backups.glob('*.tar.gz'))), 0)
        self.assertTrue((self.root / 'restore-in-progress').exists())
        self.assertEqual(list(self.temp.iterdir()), [])


if __name__ == '__main__': unittest.main()
