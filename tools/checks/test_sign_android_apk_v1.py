#!/usr/bin/env python3
"""Exercise the Android post-sign helper with harmless fake signing tools."""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/sign_android_apk_v1.sh"
PINNED_CERT = "bd4c978862240a21f7f381861384ef94196ff61e43c209f45785e1ae9c03b048"
OTHER_CERT = "d54f3907b4d858cda2a5e599c57a3fbaa21849dd747ec779d3f2b5bcb165fdf2"

FAKE_APKSIGNER = r'''#!/usr/bin/env bash
set -euo pipefail
command="$1"
shift
case "$command" in
  verify)
    apk="${@: -1}"
    if grep -qx 'v1=true' "$apk"; then v1=true; else v1=false; fi
    if grep -qx 'v2=true' "$apk"; then v2=true; else v2=false; fi
    printf 'Verified using v1 scheme (JAR signing): %s\n' "$v1"
    printf 'Verified using v2 scheme (APK Signature Scheme v2): %s\n' "$v2"
    fingerprint="$(sed -n 's/^fingerprint=//p' "$apk" | tail -n 1)"
    if [[ -n "$fingerprint" ]]; then
      if [[ "${FAKE_CERT_FORMAT:-modern}" == 'legacy' ]]; then
        printf 'Signer #1 certificate SHA-256 digest: %s\n' "$fingerprint"
      else
        [[ "$v1" != true ]] || printf 'Signer #1 certificate SHA-256 digest: %s\n' "$fingerprint"
        [[ "$v2" != true ]] || printf 'V2 Signer: certificate SHA-256 digest: %s\n' "$fingerprint"
      fi
    fi
    ;;
  sign)
    output=''
    input=''
    while (($#)); do
      case "$1" in
        --out)
          output="$2"
          shift 2
          ;;
        --verbose)
          shift
          ;;
        --ks|--ks-type|--ks-pass|--key-pass|--ks-key-alias|--min-sdk-version|--v1-signing-enabled|--v2-signing-enabled|--v3-signing-enabled|--append-signature)
          shift 2
          ;;
        *)
          input="$1"
          shift
          ;;
      esac
    done
    [[ -z "${SIGN_MARKER:-}" ]] || printf 'called\n' > "$SIGN_MARKER"
    if [[ "${FAKE_SIGN_FAIL:-0}" == '1' ]]; then
      echo "simulated keystore failure: ${ANDROID_KEYSTORE_PASSWORD:-}"
      exit 17
    fi
    cp "$input" "$output"
    sed -i '/^v2=/d; /^fingerprint=/d' "$output"
    printf 'v2=true\nfingerprint=%s\n' "${FAKE_CERT_SHA256:?}" >> "$output"
    echo 'Signed'
    ;;
  *)
    echo "unexpected fake apksigner command: $command" >&2
    exit 2
    ;;
esac
'''

FAKE_JARSIGNER = r'''#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == '-verify' ]]; then
  apk="${@: -1}"
  if [[ "${FAKE_JAR_VERIFY_FAIL:-0}" == '1' ]] || ! grep -qx 'v1=true' "$apk"; then
    echo 'jar is unsigned or invalid.'
    exit 1
  fi
  echo 'jar verified.'
  exit 0
fi
output=''
input=''
while (($#)); do
  case "$1" in
    -signedjar)
      output="$2"
      shift 2
      ;;
    -keystore|-storetype|-storepass:env|-keypass:env|-digestalg|-sigalg)
      shift 2
      ;;
    *)
      if [[ -z "$input" ]]; then input="$1"; fi
      shift
      ;;
  esac
done
cp "$input" "$output"
sed -i '/^v1=/d; /^v2=/d; /^fingerprint=/d' "$output"
printf 'v1=true\nv2=false\nfingerprint=%s\n' "${FAKE_CERT_SHA256:?}" >> "$output"
echo 'jar signed'
'''

FAKE_ZIPALIGN = r'''#!/usr/bin/env bash
set -euo pipefail
args=("$@")
input_index=$((${#args[@]} - 2))
cp "${args[$input_index]}" "${args[$((input_index + 1))]}"
echo 'aligned'
'''

FAKE_PYTHON3 = r'''#!/usr/bin/env bash
set -euo pipefail
if [[ "${1##*/}" == 'strip_android_apk_v1.py' ]]; then
  cp "$2" "$3"
else
  exec "${REAL_PYTHON:?}" "$@"
fi
'''


class AndroidApkSigningScriptTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="pishkan-apksigner-test-")
        self.root = Path(self.temp.name)
        self.bin_dir = self.root / "bin"
        self.bin_dir.mkdir()
        for name, contents in (
            ("apksigner", FAKE_APKSIGNER),
            ("jarsigner", FAKE_JARSIGNER),
            ("zipalign", FAKE_ZIPALIGN),
            ("python3", FAKE_PYTHON3),
        ):
            fake = self.bin_dir / name
            fake.write_text(contents, encoding="utf-8")
            fake.chmod(0o755)
        self.apk = self.root / "app-release.apk"
        self.keystore = self.root / "release.p12"
        self.keystore.write_bytes(b"test-only placeholder")
        self.pin_file = self.root / "release-signing-cert.sha256"
        self.pin_file.write_text(PINNED_CERT + "\n", encoding="ascii")
        self.sign_marker = self.root / "sign-called"
        self.env = os.environ.copy()
        self.env.update(
            {
                "PATH": f"{self.bin_dir}{os.pathsep}{self.env.get('PATH', '')}",
                "ANDROID_KEYSTORE_PASSWORD": "test-store-password",
                "ANDROID_KEY_PASSWORD": "test-key-password",
                "ANDROID_KEY_ALIAS": "test-alias",
                "REAL_PYTHON": sys.executable,
                "FAKE_CERT_SHA256": PINNED_CERT,
                "SIGN_MARKER": str(self.sign_marker),
            }
        )

    def tearDown(self) -> None:
        self.temp.cleanup()

    def run_script(self) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["bash", str(SCRIPT), str(self.apk), str(self.keystore), str(self.pin_file)],
            check=False,
            capture_output=True,
            text=True,
            env=self.env,
        )

    def test_adds_v1_then_preserves_it_while_adding_v2(self) -> None:
        self.apk.write_text("payload\nv1=false\nv2=true\nfingerprint=" + PINNED_CERT + "\n", encoding="ascii")

        result = self.run_script()

        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        signed = self.apk.read_text(encoding="ascii")
        self.assertIn("v1=true", signed)
        self.assertIn("v2=true", signed)
        self.assertTrue(self.sign_marker.exists())
        self.assertIn("pinned official certificate", result.stdout)

    def test_leaves_already_valid_pinned_apk_untouched(self) -> None:
        original = "payload\nv1=true\nv2=true\nfingerprint=" + PINNED_CERT + "\n"
        self.apk.write_text(original, encoding="ascii")
        self.env["FAKE_SIGN_FAIL"] = "1"
        self.env["FAKE_CERT_FORMAT"] = "legacy"

        result = self.run_script()

        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        self.assertEqual(self.apk.read_text(encoding="ascii"), original)
        self.assertFalse(self.sign_marker.exists())

    def test_rejects_invalid_intermediate_v1_signature_and_keeps_original_apk(self) -> None:
        original = "payload\nv1=false\nv2=true\nfingerprint=" + PINNED_CERT + "\n"
        self.apk.write_text(original, encoding="ascii")
        self.env["FAKE_JAR_VERIFY_FAIL"] = "1"

        result = self.run_script()

        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.apk.read_text(encoding="ascii"), original)
        self.assertIn("jarsigner verify rejected", result.stdout + result.stderr)
        self.assertFalse(self.sign_marker.exists())

    def test_rejects_wrong_post_signing_certificate_and_keeps_original_apk(self) -> None:
        original = "payload\nv1=false\nv2=true\nfingerprint=" + OTHER_CERT + "\n"
        self.apk.write_text(original, encoding="ascii")
        self.env["FAKE_CERT_SHA256"] = OTHER_CERT

        result = self.run_script()

        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.apk.read_text(encoding="ascii"), original)
        self.assertIn("::error title=Release APK signer is not the pinned official key::", result.stdout)
        self.assertIn(PINNED_CERT, result.stdout)
        self.assertIn(OTHER_CERT, result.stdout)
        self.assertIn("v1=true; v2=true", result.stdout)

    def test_redacts_secrets_from_check_run_diagnostics(self) -> None:
        self.apk.write_text("payload\nv1=false\nv2=true\nfingerprint=" + PINNED_CERT + "\n", encoding="ascii")
        self.env["FAKE_SIGN_FAIL"] = "1"
        self.env["ANDROID_KEYSTORE_PASSWORD"] = "secret-that-must-not-appear"

        result = self.run_script()

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("simulated keystore failure", result.stdout)
        self.assertNotIn("secret-that-must-not-appear", result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
