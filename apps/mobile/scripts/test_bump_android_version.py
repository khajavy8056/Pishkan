import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("bump_android_version.py")
spec = importlib.util.spec_from_file_location("bump_android_version", SCRIPT)
module = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(module)


class BumpAndroidVersionTests(unittest.TestCase):
    def test_increments_patch_and_build_code(self):
        updated, old, new = module.bump("name: pishkan_app\nversion: 1.0.1258+1258\n")
        self.assertEqual((old, new), ("1.0.1258+1258", "1.0.1259+1259"))
        self.assertIn("version: 1.0.1259+1259", updated)

    def test_never_reuses_a_newer_published_release_version(self):
        updated, old, new = module.bump(
            "version: 1.0.1258+1258\n", "android-v1.0.1259"
        )
        self.assertEqual((old, new), ("1.0.1258+1258", "1.0.1260+1260"))
        self.assertIn("version: 1.0.1260+1260", updated)

    def test_preserves_version_code_monotonicity_when_source_build_is_ahead(self):
        _, _, new = module.bump("version: 1.0.1258+1300\n", "android-v1.0.1259")
        self.assertEqual(new, "1.0.1260+1301")

    def test_rejects_missing_or_ambiguous_version(self):
        for invalid in ("name: app\n", "version: 1.0.0+1\nversion: 1.0.0+1\n"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                module.bump(invalid)

    def test_cli_updates_only_the_given_pubspec(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            pubspec = Path(temp_dir) / "pubspec.yaml"
            pubspec.write_text("version: 1.0.10+10\n", encoding="utf-8")
            environment = os.environ.copy()
            environment["ANDROID_LATEST_RELEASE_TAG"] = "android-v1.0.11"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), str(pubspec)],
                check=True,
                capture_output=True,
                text=True,
                env=environment,
            )
            self.assertIn("1.0.10+10 -> 1.0.12+12", result.stdout)
            self.assertEqual(pubspec.read_text(encoding="utf-8"), "version: 1.0.12+12\n")


if __name__ == "__main__":
    unittest.main()
