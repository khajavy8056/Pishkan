#!/usr/bin/env python3
"""The checklist compares stable files and reports concurrent changes honestly."""
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest

HELPER = Path(__file__).resolve().parents[2] / 'scripts/lib/backup-upload-check.py'


class UploadChecklist(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.uploads = self.root / 'uploads'
        self.uploads.mkdir()
        self.file = self.uploads / 'document.txt'
        self.file.write_text('original data')
        self.inventory = self.root / 'list.json'
        self.archive = self.root / 'uploads.tar.gz'

    def capture(self):
        return subprocess.run(['python3', str(HELPER), 'capture', str(self.uploads), str(self.inventory)], capture_output=True, text=True)

    def archive_bytes(self, data, include=True):
        with tarfile.open(self.archive, 'w:gz') as tar:
            if include:
                item = tarfile.TarInfo('./document.txt')
                item.size = len(data)
                tar.addfile(item, io.BytesIO(data))

    def verify(self):
        return subprocess.run(['python3', str(HELPER), 'verify', str(self.uploads), str(self.inventory), str(self.archive)], capture_output=True, text=True)

    def test_stable_file_matches(self):
        self.assertEqual(self.capture().returncode, 0)
        self.archive_bytes(b'original data')
        result = self.verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {'compared': 1, 'changed': 0})

    def test_corrupt_stable_file_or_missing_member_fails(self):
        self.assertEqual(self.capture().returncode, 0)
        self.archive_bytes(b'wrong content')
        self.assertNotEqual(self.verify().returncode, 0)
        self.archive_bytes(b'', include=False)
        self.assertNotEqual(self.verify().returncode, 0)

    def test_changed_and_deleted_files_are_reported_not_called_corrupt(self):
        self.assertEqual(self.capture().returncode, 0)
        self.archive_bytes(b'original data')
        self.file.write_text('newer user data')
        result = self.verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {'compared': 0, 'changed': 1})
        self.file.unlink()
        result = self.verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {'compared': 0, 'changed': 1})

    def test_links_are_not_captured(self):
        os.symlink('document.txt', self.uploads / 'link')
        self.assertNotEqual(self.capture().returncode, 0)

    def test_replaced_parent_directory_is_never_followed(self):
        folder = self.uploads / 'folder'
        folder.mkdir()
        (folder / 'client.txt').write_text('private data')
        self.assertEqual(self.capture().returncode, 0)
        with tarfile.open(self.archive, 'w:gz') as tar:
            tar.add(self.uploads, arcname='.')
        # Move the original inode out of the tree, then replace its parent with
        # a link to it: lstat of the final file alone would follow that link.
        relocated = self.root / 'outside'
        folder.rename(relocated)
        os.symlink(relocated, folder)
        result = self.verify()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {'compared': 1, 'changed': 1})


if __name__ == '__main__':
    unittest.main()
