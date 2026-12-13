#!/usr/bin/env python3
"""Focused tests for the official Android APK release handoff."""
from __future__ import annotations

import base64
import hashlib
import importlib.util
import json
import struct
import subprocess
import tempfile
import unittest
import zipfile
from unittest.mock import patch
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MODULE_PATH = ROOT / "scripts/lib/sync_android_release.py"
SPEC = importlib.util.spec_from_file_location("sync_android_release", MODULE_PATH)
assert SPEC and SPEC.loader
sync_android = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sync_android)


def _utf8_length(value: int) -> bytes:
    if value < 0x80:
        return bytes([value])
    return bytes([(value >> 8) | 0x80, value & 0xFF])


def binary_android_manifest(version: str, version_code: int, *, split: str | None = None) -> bytes:
    strings = [
        "manifest", "package", "versionName", "versionCode",
        "http://schemas.android.com/apk/res/android",
        "ir.takpishkhan.app", version,
    ]
    if split is not None:
        strings.extend(["split", split])
    encoded: list[bytes] = []
    for value in strings:
        text = value.encode("utf-8")
        encoded.append(_utf8_length(len(value)) + _utf8_length(len(text)) + text + b"\0")
    offsets: list[int] = []
    joined = bytearray()
    for value in encoded:
        offsets.append(len(joined))
        joined.extend(value)
    strings_start = 28 + 4 * len(strings)
    pool_size = strings_start + len(joined)
    pool = (
        struct.pack("<HHI", 0x0001, 28, pool_size)
        + struct.pack("<IIIII", len(strings), 0, 0x100, strings_start, 0)
        + struct.pack(f"<{len(offsets)}I", *offsets)
        + bytes(joined)
    )
    index = {value: position for position, value in enumerate(strings)}

    def attribute(namespace: int, name: str, raw_value: int, data_type: int, value: int) -> bytes:
        return struct.pack("<IIIHBBI", namespace, index[name], raw_value, 8, 0, data_type, value)

    no_index = 0xFFFFFFFF
    attributes_list = [
        attribute(no_index, "package", index["ir.takpishkhan.app"], 0x03, index["ir.takpishkhan.app"]),
        attribute(index["http://schemas.android.com/apk/res/android"], "versionName", index[version], 0x03, index[version]),
        attribute(index["http://schemas.android.com/apk/res/android"], "versionCode", no_index, 0x10, version_code),
    ]
    if split is not None:
        attributes_list.append(attribute(no_index, "split", index[split], 0x03, index[split]))
    attributes = b"".join(attributes_list)
    element_size = 16 + 20 + len(attributes)
    start_element = (
        struct.pack("<HHI", 0x0102, 16, element_size)
        + struct.pack("<II", 1, no_index)
        + struct.pack("<IIHHHHHH", no_index, index["manifest"], 20, 20, len(attributes_list), 0, 0, 0)
        + attributes
    )
    total_size = 8 + len(pool) + len(start_element)
    return struct.pack("<HHI", 0x0003, 8, total_size) + pool + start_element


class AndroidReleaseSyncTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.temp_root = tempfile.TemporaryDirectory(prefix="pishkan-apk-tests-")
        cls.root = Path(cls.temp_root.name)
        cls.key = cls.root / "test-key.pem"
        cls.certificate = cls.root / "test-certificate.pem"
        subprocess.run(
            [
                "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                "-keyout", str(cls.key), "-out", str(cls.certificate),
                "-subj", "/CN=Pishkan APK verifier test", "-days", "2",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        der = subprocess.run(
            ["openssl", "x509", "-in", str(cls.certificate), "-outform", "DER"],
            check=True,
            capture_output=True,
        ).stdout
        cls.signer_pin = hashlib.sha256(der).hexdigest()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.temp_root.cleanup()

    def make_apk(self, version: str, code: int, *, tamper_after_signing: bool = False) -> Path:
        apk = self.root / f"pishkan-{version}-{code}-{len(list(self.root.glob('pishkan-*.apk')))}.apk"
        contents = {
            "AndroidManifest.xml": binary_android_manifest(version, code),
            "classes.dex": b"dex\n035\0" + bytes((i % 251 for i in range(1_100_000))),
        }
        sections = [b"Manifest-Version: 1.0\r\n\r\n"]
        for name, value in contents.items():
            digest = base64.b64encode(hashlib.sha256(value).digest()).decode("ascii")
            sections.append(f"Name: {name}\r\nSHA-256-Digest: {digest}\r\n\r\n".encode("ascii"))
        manifest = b"".join(sections)
        signature_file = (
            b"Signature-Version: 1.0\r\n"
            + b"SHA-256-Digest-Manifest: "
            + base64.b64encode(hashlib.sha256(manifest).digest())
            + b"\r\n\r\n"
        )
        signature_block = self.root / f"signature-{version}-{code}.der"
        signature_input = self.root / f"signature-{version}-{code}.sf"
        signature_input.write_bytes(signature_file)
        subprocess.run(
            [
                "openssl", "cms", "-sign", "-binary", "-in", str(signature_input),
                "-signer", str(self.certificate), "-inkey", str(self.key),
                "-outform", "DER", "-out", str(signature_block), "-nosmimecap",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        with zipfile.ZipFile(apk, "w", compression=zipfile.ZIP_STORED) as archive:
            for name, value in contents.items():
                archive.writestr(name, value)
            archive.writestr("META-INF/MANIFEST.MF", manifest)
            archive.writestr("META-INF/PISHKAN.SF", signature_file)
            archive.write(signature_block, "META-INF/PISHKAN.RSA")

        if tamper_after_signing:
            tampered = self.root / f"tampered-{version}-{code}.apk"
            with zipfile.ZipFile(apk, "r") as source, zipfile.ZipFile(tampered, "w", compression=zipfile.ZIP_STORED) as target:
                for info in source.infolist():
                    value = source.read(info.filename)
                    if info.filename == "classes.dex":
                        value = b"tampered" + value[8:]
                    target.writestr(info.filename, value)
            return tampered
        return apk

    def test_android_manifest_binary_parser_reads_package_and_versions(self) -> None:
        self.assertEqual(
            sync_android._parse_binary_android_manifest(binary_android_manifest("1.2.345", 12345)),
            ("ir.takpishkhan.app", "1.2.345", 12345),
        )

    def test_split_manifest_is_rejected(self) -> None:
        with self.assertRaisesRegex(sync_android.SyncError, "split APKs are not accepted"):
            sync_android._parse_binary_android_manifest(
                binary_android_manifest("1.2.345", 12345, split="config.arm64_v8a")
            )

    def test_semantic_version_and_build_code_must_both_increase(self) -> None:
        current = ("1.0.10", 10)
        self.assertTrue(sync_android.is_newer("1.0.11", 11, current))
        self.assertFalse(sync_android.is_newer("1.0.9", 99, current))
        self.assertFalse(sync_android.is_newer("1.0.11", 10, current))
        self.assertFalse(sync_android.is_newer("1.0.10", 11, current))

    def test_latest_release_scan_uses_numeric_versions_and_only_published_bundles(self) -> None:
        def release(version: str, asset_id: int) -> dict[str, object]:
            tag = f"android-v{version}"
            return {
                "tag_name": tag,
                "assets": [
                    {
                        "id": asset_id,
                        "name": sync_android.ASSET_NAME,
                        "state": "uploaded",
                        "size": 12,
                        "browser_download_url": (
                            f"https://github.com/khajavy8056/Pishkan/releases/download/{tag}/"
                            f"{sync_android.ASSET_NAME}"
                        ),
                    }
                ],
            }

        releases = [release("1.0.9", 9), release("1.0.10", 10)]
        releases.append({"tag_name": "android-v1.0.11", "assets": []})
        with patch.object(sync_android, "_github_json", return_value=releases):
            selected = sync_android.latest_server_release("khajavy8056", "Pishkan")
        self.assertIsNotNone(selected)
        assert selected is not None
        self.assertEqual(selected[:2], ("android-v1.0.10", "1.0.10"))
        self.assertEqual(selected[2]["id"], 10)

    def test_signed_official_apk_is_verified_and_metadata_matches(self) -> None:
        apk = self.make_apk("1.0.1234", 1234)
        with tempfile.TemporaryDirectory() as state:
            self.assertEqual(
                sync_android.verify_official_apk(apk, self.signer_pin, Path(state)),
                ("ir.takpishkhan.app", "1.0.1234", 1234),
            )

    def test_local_install_replaces_only_after_verification_and_only_when_newer(self) -> None:
        destination = self.root / "downloads"
        state = self.root / ".state"
        destination.mkdir(exist_ok=True)
        state.mkdir(exist_ok=True)
        stable = destination / sync_android.STABLE_APK_NAME
        first = self.make_apk("1.0.10", 10)
        second = self.make_apk("1.0.11", 11)
        same = self.make_apk("1.0.11", 11)
        sync_android.install_local_apk(first, self.signer_pin, destination, state)
        first_bytes = stable.read_bytes()
        self.assertNotEqual(first_bytes, b"")
        sync_android.install_local_apk(second, self.signer_pin, destination, state)
        installed_bytes = stable.read_bytes()
        self.assertNotEqual(installed_bytes, first_bytes)
        sync_android.install_local_apk(same, self.signer_pin, destination, state)
        self.assertEqual(stable.read_bytes(), installed_bytes)

        invalid = self.make_apk("1.0.12", 12, tamper_after_signing=True)
        with self.assertRaises(sync_android.SyncError):
            sync_android.install_local_apk(invalid, self.signer_pin, destination, state)
        self.assertEqual(stable.read_bytes(), installed_bytes)

    def test_release_bundle_is_checked_before_atomic_publication(self) -> None:
        destination = self.root / "bundle-downloads"
        state = self.root / ".bundle-state"
        destination.mkdir(exist_ok=True)
        state.mkdir(exist_ok=True)
        apk = self.make_apk("1.0.20", 20)
        manifest = {
            "schemaVersion": 1,
            "version": "1.0.20",
            "versionCode": 20,
            "releaseTag": "android-v1.0.20",
            "commit": "a" * 40,
            "applicationId": "ir.takpishkhan.app",
            "apk": "app-release.apk",
            "apkSha256": hashlib.sha256(apk.read_bytes()).hexdigest(),
            "signerCertificateSha256": self.signer_pin,
        }
        bundle = self.root / "server-apk.zip"
        with zipfile.ZipFile(bundle, "w", compression=zipfile.ZIP_STORED) as archive:
            archive.write(apk, "app-release.apk")
            archive.writestr("manifest.json", json.dumps(manifest))
        asset = {"id": 42}
        changed, _ = sync_android._extract_and_install(
            bundle, destination, state, asset, "android-v1.0.20", "1.0.20", self.signer_pin
        )
        stable = destination / sync_android.STABLE_APK_NAME
        self.assertTrue(changed)
        installed_bytes = stable.read_bytes()
        self.assertNotEqual(installed_bytes, b"")

        manifest["signerCertificateSha256"] = "0" * 64
        with zipfile.ZipFile(bundle, "w", compression=zipfile.ZIP_STORED) as archive:
            archive.write(apk, "app-release.apk")
            archive.writestr("manifest.json", json.dumps(manifest))
        with self.assertRaises(sync_android.SyncError):
            sync_android._extract_and_install(
                bundle, destination, state, asset, "android-v1.0.20", "1.0.20", self.signer_pin
            )
        self.assertEqual(stable.read_bytes(), installed_bytes)

    def test_unpinned_signer_is_rejected(self) -> None:
        apk = self.make_apk("1.0.1235", 1235)
        with tempfile.TemporaryDirectory() as state:
            with self.assertRaisesRegex(sync_android.SyncError, "pinned official key"):
                sync_android.verify_official_apk(apk, "0" * 64, Path(state))


if __name__ == "__main__":
    unittest.main()
