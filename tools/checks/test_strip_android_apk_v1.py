#!/usr/bin/env python3
"""Tests for safely clearing stale JAR signatures from release APKs."""
from __future__ import annotations

import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from strip_android_apk_v1 import is_jar_signature_entry, strip_signatures  # noqa: E402


class StripAndroidApkV1Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="pishkan-apk-strip-test-")
        self.root = Path(self.temp.name)
        self.source = self.root / "source.apk"
        self.output = self.root / "clean.apk"

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_identifies_only_root_level_jar_signature_files(self) -> None:
        cases = {
            "META-INF/MANIFEST.MF": True,
            "META-INF/cert.sf": True,
            "META-INF/CERT.RSA": True,
            "META-INF/CERT.DSA": True,
            "META-INF/CERT.EC": True,
            "META-INF/CERT.SIG": True,
            "META-INF/SIG-XYZ": True,
            "META-INF/services/provider": False,
            "META-INF/com/android/build/gradle/app-metadata.properties": False,
            "assets/META-INF/CERT.SF": False,
            "META-INF/": False,
        }
        for name, expected in cases.items():
            with self.subTest(name=name):
                self.assertEqual(is_jar_signature_entry(name), expected)

    def test_removes_stale_signatures_and_preserves_apk_contents(self) -> None:
        files = {
            "AndroidManifest.xml": b"manifest",
            "classes.dex": b"dex payload",
            "META-INF/MANIFEST.MF": b"old manifest",
            "META-INF/CERT.SF": b"old signature metadata",
            "META-INF/CERT.RSA": b"old signature block",
            "META-INF/SIG-OLD": b"old alternate signature block",
            "META-INF/services/provider": b"service metadata",
            "META-INF/com/android/build/gradle/app-metadata.properties": b"gradle metadata",
        }
        with zipfile.ZipFile(self.source, "w") as archive:
            archive.comment = b"apk comment"
            for name, data in files.items():
                archive.writestr(name, data, compress_type=zipfile.ZIP_DEFLATED)

        removed = strip_signatures(self.source, self.output)

        self.assertEqual(removed, 4)
        with zipfile.ZipFile(self.output, "r") as archive:
            self.assertEqual(archive.comment, b"apk comment")
            self.assertEqual(
                set(archive.namelist()),
                {
                    "AndroidManifest.xml",
                    "classes.dex",
                    "META-INF/services/provider",
                    "META-INF/com/android/build/gradle/app-metadata.properties",
                },
            )
            self.assertEqual(archive.read("classes.dex"), b"dex payload")
            self.assertEqual(archive.read("META-INF/services/provider"), b"service metadata")

    def test_rejects_in_place_rewrite(self) -> None:
        self.source.write_bytes(b"not a zip")
        with self.assertRaisesRegex(ValueError, "different files"):
            strip_signatures(self.source, self.source)

    def test_rejects_non_zip_apk_without_leaving_output(self) -> None:
        self.source.write_bytes(b"not a zip")

        with self.assertRaises(zipfile.BadZipFile):
            strip_signatures(self.source, self.output)

        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
