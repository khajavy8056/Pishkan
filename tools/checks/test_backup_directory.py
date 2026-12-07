#!/usr/bin/env python3
"""Safe, idempotent creation of an API backup subdirectory, without touching backups."""
import os
from pathlib import Path
import pwd
import grp
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]

class BackupDirectoryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.parent = self.root / 'backups'
        self.parent.mkdir(mode=0o750)
        (self.parent / 'old.dump').write_text('keep')
        self.owner = pwd.getpwuid(os.getuid()).pw_name
        self.group = grp.getgrgid(os.getgid()).gr_name

    def run_helper(self):
        env = dict(os.environ, TEST_PARENT=str(self.parent), TEST_OWNER=self.owner, TEST_GROUP=self.group)
        return subprocess.run(['bash', '-c', '. scripts/lib/common.sh; ensure_api_backup_dir "$TEST_PARENT" "$TEST_OWNER" "$TEST_GROUP"'], cwd=ROOT, env=env, text=True, capture_output=True)

    def test_private_idempotent_and_existing_backup_untouched(self):
        self.assertEqual(self.run_helper().returncode, 0)
        child = self.parent / 'app'
        self.assertEqual(child.stat().st_mode & 0o777, 0o700)
        (child / 'current.dump').write_text('keep too')
        self.assertEqual(self.run_helper().returncode, 0)
        self.assertEqual((self.parent / 'old.dump').read_text(), 'keep')
        self.assertEqual((child / 'current.dump').read_text(), 'keep too')

    def test_refuses_symlink(self):
        outside = self.root / 'outside'
        outside.mkdir(mode=0o755)
        (self.parent / 'app').symlink_to(outside, target_is_directory=True)
        self.assertNotEqual(self.run_helper().returncode, 0)
        self.assertEqual(outside.stat().st_mode & 0o777, 0o755)
        self.assertEqual((self.parent / 'old.dump').read_text(), 'keep')

if __name__ == '__main__':
    unittest.main()
