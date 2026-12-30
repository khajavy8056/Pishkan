#!/usr/bin/env python3
"""Fetch or install a newer official Pishkan universal APK without touching Git.

GitHub Release assets are only transport. Before publication, the APK must
match the release manifest, the compiled Android package/version, the pinned
certificate, the APK's JAR entry digests, and its cryptographic CMS signature.
The stable server path changes only after every check succeeds.
"""
from __future__ import annotations

import argparse
import base64
import fcntl
import hashlib
import json
import os
import re
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

ASSET_NAME = "pishkan-android-server.zip"
APK_NAME = "app-release.apk"
STABLE_APK_NAME = "pishkan-android-latest.apk"
MANIFEST_NAME = "manifest.json"
MARKER_NAME = "last-android-apk.json"
# Public, world-readable summary published next to the APK. The API reads this to
# keep «آخرین نسخهٔ منتشرشدهٔ اپ» equal to the file a phone would actually
# download; the private marker above is root-only and exists for update safety.
SUMMARY_NAME = "pishkan-android-latest.json"
# Immutable copy of the published APK, named after its own version. A customer
# who pauses a download and resumes it hours later must receive the same bytes;
# the floating `-latest` name is replaced on every release, so a resume that
# straddles a release would splice two builds into one un-installable file. The
# versioned URL is what the API hands to clients, and it is never rewritten.
VERSIONED_APK_TEMPLATE = "pishkan-android-{version}.apk"
KEEP_VERSIONED_APKS = 3
APPLICATION_ID = "ir.takpishkhan.app"
MAX_BUNDLE_BYTES = 512 * 1024 * 1024
MAX_APK_BYTES = 500 * 1024 * 1024
MAX_APK_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024
MAX_MANIFEST_BYTES = 64 * 1024
MAX_ANDROID_MANIFEST_BYTES = 16 * 1024 * 1024
MAX_RELEASE_PAGES = 50
VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")
PUBSPEC_RE = re.compile(r"^\s*version:\s*['\"]?(\d+\.\d+\.\d+)\+(\d+)['\"]?\s*$")
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
COMMIT_RE = re.compile(r"^[a-f0-9]{40}$")
TAG_RE = re.compile(r"^android-v(\d+\.\d+\.\d+)$")
USER_AGENT = "Pishkan-Android-Release-Sync/1.0"
API_ROOT = "https://api.github.com/repos"
ALLOWED_ASSET_HOSTS = {
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
}
DIGESTS = {
    "sha-256": "sha256",
    "sha-384": "sha384",
    "sha-512": "sha512",
    "sha-1": "sha1",
}
STRONG_DIGESTS = {"sha256", "sha384", "sha512"}


class SyncError(Exception):
    """A release existed but could not be trusted or installed."""


def say(message: str) -> None:
    print(message, flush=True)


def normalize_sha256(value: Any, label: str) -> str:
    normalized = str(value or "").strip().lower().replace(":", "")
    if not SHA256_RE.fullmatch(normalized):
        raise SyncError(f"{label} is not a 64-character SHA-256 fingerprint")
    return normalized


def version_tuple(value: Any) -> tuple[int, int, int]:
    text = str(value or "")
    if not VERSION_RE.fullmatch(text):
        raise SyncError(f"invalid Android version name {text!r}; expected x.y.z")
    return tuple(int(part) for part in text.split("."))  # type: ignore[return-value]


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def release_identity(release_dir: Path) -> str:
    pin_path = release_dir / "apps/mobile/android/release-signing-cert.sha256"
    try:
        pin = pin_path.read_text(encoding="ascii")
    except (OSError, UnicodeError) as error:
        raise SyncError(f"cannot read the pinned official signing certificate: {error}") from error
    return normalize_sha256(pin, "pinned official signing certificate")


def _pool_string(data: bytes, offset: int, utf8: bool) -> str:
    def length8(position: int) -> tuple[int, int]:
        if position >= len(data):
            raise SyncError("truncated Android string pool")
        first = data[position]
        if first & 0x80:
            if position + 1 >= len(data):
                raise SyncError("truncated Android string-pool length")
            return ((first & 0x7F) << 8) | data[position + 1], position + 2
        return first, position + 1

    def length16(position: int) -> tuple[int, int]:
        if position + 2 > len(data):
            raise SyncError("truncated Android string pool")
        first = struct.unpack_from("<H", data, position)[0]
        if first & 0x8000:
            if position + 4 > len(data):
                raise SyncError("truncated Android string-pool length")
            second = struct.unpack_from("<H", data, position + 2)[0]
            return ((first & 0x7FFF) << 16) | second, position + 4
        return first, position + 2

    if utf8:
        _characters, offset = length8(offset)
        byte_length, offset = length8(offset)
        end = offset + byte_length
        if end >= len(data):
            raise SyncError("truncated UTF-8 string in Android manifest")
        return data[offset:end].decode("utf-8", errors="strict")

    characters, offset = length16(offset)
    byte_length = characters * 2
    end = offset + byte_length
    if end + 2 > len(data):
        raise SyncError("truncated UTF-16 string in Android manifest")
    return data[offset:end].decode("utf-16le", errors="strict")


def _parse_string_pool(data: bytes, chunk_offset: int, header_size: int, chunk_size: int) -> list[str]:
    if header_size < 28 or chunk_offset + chunk_size > len(data):
        raise SyncError("invalid Android string-pool header")
    string_count, _style_count, flags, strings_start, _styles_start = struct.unpack_from(
        "<IIIII", data, chunk_offset + 8
    )
    if string_count > 1_000_000 or header_size + string_count * 4 > chunk_size:
        raise SyncError("Android manifest string-pool is too large or malformed")
    utf8 = bool(flags & 0x100)
    strings_base = chunk_offset + strings_start
    strings: list[str] = []
    for index in range(string_count):
        relative = struct.unpack_from("<I", data, chunk_offset + header_size + index * 4)[0]
        strings.append(_pool_string(data, strings_base + relative, utf8))
    return strings


def _string_at(strings: list[str], index: int) -> str | None:
    if index == 0xFFFFFFFF:
        return None
    if index < 0 or index >= len(strings):
        raise SyncError("Android manifest references an invalid string-pool index")
    return strings[index]


def _parse_binary_android_manifest(data: bytes) -> tuple[str, str, int]:
    if len(data) < 8:
        raise SyncError("AndroidManifest.xml is truncated")
    root_type, root_header_size, root_size = struct.unpack_from("<HHI", data, 0)
    if root_type != 0x0003 or root_header_size < 8 or root_size > len(data) or root_size < root_header_size:
        raise SyncError("AndroidManifest.xml is not a valid binary Android XML document")

    strings: list[str] | None = None
    identity: dict[str, Any] | None = None
    position = root_header_size
    while position + 8 <= root_size:
        chunk_type, header_size, chunk_size = struct.unpack_from("<HHI", data, position)
        if header_size < 8 or chunk_size < header_size or position + chunk_size > root_size:
            raise SyncError("malformed chunk in AndroidManifest.xml")
        if chunk_type == 0x0001:
            strings = _parse_string_pool(data, position, header_size, chunk_size)
        elif chunk_type == 0x0102:
            if strings is None or header_size < 16 or chunk_size < 36:
                raise SyncError("Android manifest element appeared before a valid string pool")
            name_index = struct.unpack_from("<I", data, position + 20)[0]
            element_name = _string_at(strings, name_index)
            if element_name == "manifest":
                if identity is not None:
                    raise SyncError("Android manifest has multiple root elements")
                attribute_start, attribute_size, attribute_count = struct.unpack_from(
                    "<HHH", data, position + 24
                )
                if attribute_size < 20 or attribute_count > 4096:
                    raise SyncError("Android manifest attributes are malformed")
                attrs_position = position + 16 + attribute_start
                attrs_end = attrs_position + attribute_size * attribute_count
                if attrs_position < position + header_size or attrs_end > position + chunk_size:
                    raise SyncError("Android manifest attributes exceed their XML chunk")
                identity = {"package": None, "versionName": None, "versionCode": None, "split": None}
                android_namespace = "http://schemas.android.com/apk/res/android"
                for index in range(attribute_count):
                    attr = attrs_position + index * attribute_size
                    namespace_index, attr_name_index, raw_value_index = struct.unpack_from("<III", data, attr)
                    value_size = struct.unpack_from("<H", data, attr + 12)[0]
                    value_type = data[attr + 15]
                    value_data = struct.unpack_from("<I", data, attr + 16)[0]
                    if value_size < 8:
                        raise SyncError("Android manifest typed attribute is malformed")
                    attr_name = _string_at(strings, attr_name_index)
                    namespace = _string_at(strings, namespace_index)
                    raw_value = _string_at(strings, raw_value_index)
                    if attr_name == "package" and namespace is None:
                        identity["package"] = raw_value if raw_value is not None else (_string_at(strings, value_data) if value_type == 0x03 else None)
                    elif attr_name == "split" and namespace is None:
                        identity["split"] = raw_value if raw_value is not None else (_string_at(strings, value_data) if value_type == 0x03 else None)
                    elif namespace == android_namespace and attr_name == "versionName":
                        if raw_value is not None:
                            identity["versionName"] = raw_value
                        elif value_type == 0x03:
                            identity["versionName"] = _string_at(strings, value_data)
                    elif namespace == android_namespace and attr_name == "versionCode":
                        if raw_value is not None:
                            identity["versionCode"] = raw_value
                        elif value_type in (0x10, 0x11):
                            identity["versionCode"] = value_data
                        elif value_type == 0x03:
                            identity["versionCode"] = _string_at(strings, value_data)
        position += chunk_size

    if not identity or not identity.get("package") or not identity.get("versionName"):
        raise SyncError("Android manifest is missing package or versionName")
    if identity.get("split"):
        raise SyncError("split APKs are not accepted; publish the universal app-release.apk")
    try:
        app_version = str(identity["versionName"]).strip()
        version_tuple(app_version)
        version_code = int(str(identity["versionCode"]).strip(), 0)
    except (SyncError, TypeError, ValueError) as error:
        raise SyncError(f"Android manifest has invalid version metadata: {error}") from error
    if version_code < 1:
        raise SyncError("Android manifest versionCode must be positive")
    return str(identity["package"]), app_version, version_code


def apk_identity(apk_path: Path) -> tuple[str, str, int]:
    try:
        with zipfile.ZipFile(apk_path, "r") as archive:
            infos = [info for info in archive.infolist() if info.filename == "AndroidManifest.xml"]
            if len(infos) != 1 or infos[0].file_size > MAX_ANDROID_MANIFEST_BYTES:
                raise SyncError("APK must contain exactly one reasonably sized AndroidManifest.xml")
            data = archive.read(infos[0])
    except (OSError, zipfile.BadZipFile, RuntimeError) as error:
        raise SyncError(f"APK is not a readable ZIP archive: {error}") from error
    return _parse_binary_android_manifest(data)


def _split_jar_sections(data: bytes) -> list[bytes]:
    sections: list[bytes] = []
    current = bytearray()
    for line in data.splitlines(keepends=True):
        current.extend(line)
        if line in (b"\r\n", b"\n"):
            sections.append(bytes(current))
            current.clear()
    if current:
        sections.append(bytes(current))
    return sections


def _jar_headers(section: bytes) -> dict[str, str]:
    headers: dict[str, str] = {}
    previous: str | None = None
    for raw_line in section.splitlines():
        if not raw_line:
            continue
        if raw_line.startswith(b" "):
            if previous is None:
                raise SyncError("invalid continuation line in APK JAR signature metadata")
            try:
                headers[previous] += raw_line[1:].decode("utf-8")
            except UnicodeDecodeError as error:
                raise SyncError("invalid text in APK JAR signature metadata") from error
            continue
        name, separator, value = raw_line.partition(b": ")
        if not separator:
            raise SyncError("invalid header in APK JAR signature metadata")
        try:
            key = name.decode("ascii").strip().lower()
            text = value.decode("utf-8").strip()
        except UnicodeDecodeError as error:
            raise SyncError("invalid text in APK JAR signature metadata") from error
        if not key or key in headers:
            raise SyncError("duplicate or empty header in APK JAR signature metadata")
        headers[key] = text
        previous = key
    return headers


def _digest_headers(headers: dict[str, str], suffix: str) -> list[tuple[str, str]]:
    result: list[tuple[str, str]] = []
    for key, value in headers.items():
        if key.endswith(suffix):
            algorithm = key[: -len(suffix)].lower()
            if algorithm in DIGESTS:
                result.append((DIGESTS[algorithm], value))
    return result


def _verify_digest_values(data: bytes, values: list[tuple[str, str]], label: str,
                          *, require_strong: bool = True) -> bool:
    if not values:
        return False
    saw_strong = False
    for algorithm, encoded in values:
        try:
            expected = base64.b64decode(encoded, validate=True)
        except (ValueError, base64.binascii.Error) as error:
            raise SyncError(f"invalid base64 {label} digest") from error
        actual = hashlib.new(algorithm, data).digest()
        if actual != expected:
            raise SyncError(f"APK {label} digest does not match")
        saw_strong = saw_strong or algorithm in STRONG_DIGESTS
    if require_strong and not saw_strong:
        raise SyncError(f"APK {label} uses no SHA-256-or-stronger digest")
    return saw_strong


def _verify_v1_jar_signature(archive: zipfile.ZipFile, infos: list[zipfile.ZipInfo],
                             temp_dir: Path, expected_signer: str) -> None:
    by_name: dict[str, zipfile.ZipInfo] = {}
    total_uncompressed = 0
    for info in infos:
        name = info.filename
        if name in by_name:
            raise SyncError(f"APK contains duplicate ZIP entry {name!r}")
        if name.startswith("/") or "\\" in name or any(part == ".." for part in name.split("/")):
            raise SyncError("APK contains an unsafe ZIP entry name")
        total_uncompressed += info.file_size
        if total_uncompressed > MAX_APK_UNCOMPRESSED_BYTES:
            raise SyncError("APK expands beyond the maximum allowed size")
        if info.flag_bits & 0x1:
            raise SyncError("APK contains an encrypted ZIP entry")
        by_name[name] = info

    manifest_infos = [info for info in infos if info.filename.upper() == "META-INF/MANIFEST.MF"]
    if len(manifest_infos) != 1:
        raise SyncError("APK is not signed: META-INF/MANIFEST.MF is missing or duplicated")
    signature_files = [
        info for info in infos
        if info.filename.upper().startswith("META-INF/") and info.filename.upper().endswith(".SF")
    ]
    certificate_files = [
        info for info in infos
        if info.filename.upper().startswith("META-INF/") and info.filename.upper().endswith((".RSA", ".DSA", ".EC"))
    ]
    if len(signature_files) != 1 or len(certificate_files) != 1:
        raise SyncError("APK must have exactly one JAR signature file and one signer certificate block")
    signature_info = signature_files[0]
    certificate_info = certificate_files[0]
    if signature_info.filename.rsplit(".", 1)[0].casefold() != certificate_info.filename.rsplit(".", 1)[0].casefold():
        raise SyncError("APK JAR signature and certificate filenames do not match")
    if max(signature_info.file_size, certificate_info.file_size, manifest_infos[0].file_size) > 2 * 1024 * 1024:
        raise SyncError("APK JAR signature metadata is unexpectedly large")

    manifest_bytes = archive.read(manifest_infos[0])
    signature_bytes = archive.read(signature_info)
    certificate_bytes = archive.read(certificate_info)
    manifest_sections = _split_jar_sections(manifest_bytes)
    signature_sections = _split_jar_sections(signature_bytes)
    if not manifest_sections or not signature_sections:
        raise SyncError("APK JAR signature metadata is empty")
    manifest_headers = [_jar_headers(section) for section in manifest_sections]
    signature_headers = [_jar_headers(section) for section in signature_sections]

    sf_main = signature_headers[0]
    whole_manifest_values = _digest_headers(sf_main, "-digest-manifest")
    if whole_manifest_values:
        _verify_digest_values(manifest_bytes, whole_manifest_values, "manifest")
        manifest_section_bytes = {
            headers.get("name"): raw
            for raw, headers in zip(manifest_sections[1:], manifest_headers[1:])
            if headers.get("name")
        }
        for sf_headers in signature_headers[1:]:
            name = sf_headers.get("name")
            values = _digest_headers(sf_headers, "-digest")
            if values:
                section = manifest_section_bytes.get(name or "")
                if section is None:
                    raise SyncError("APK .SF references a missing manifest section")
                _verify_digest_values(section, values, f"manifest section {name!r}")
    else:
        # Some JAR signers digest each manifest section instead of the complete
        # manifest. Verify every section, not just the main attributes.
        main_values = _digest_headers(sf_main, "-digest-manifest-main-attributes")
        _verify_digest_values(manifest_sections[0], main_values, "manifest main-attributes")
        sf_by_name: dict[str, dict[str, str]] = {}
        for headers in signature_headers[1:]:
            name = headers.get("name")
            if not name or name in sf_by_name:
                raise SyncError("APK .SF has a missing or duplicate manifest section name")
            sf_by_name[name] = headers
        for raw_section, headers in zip(manifest_sections[1:], manifest_headers[1:]):
            name = headers.get("name")
            sf_headers = sf_by_name.get(name or "")
            if not name or sf_headers is None:
                raise SyncError("APK .SF does not authenticate every manifest section")
            _verify_digest_values(raw_section, _digest_headers(sf_headers, "-digest"), f"manifest section {name!r}")

    entry_headers: dict[str, dict[str, str]] = {}
    for headers in manifest_headers[1:]:
        name = headers.get("name")
        if not name or name in entry_headers:
            raise SyncError("APK manifest has a missing or duplicate entry name")
        entry_headers[name] = headers

    signature_metadata = {
        info.filename.casefold()
        for info in infos
        if info.filename.upper().startswith("META-INF/")
        and (
            info.filename.upper() == "META-INF/MANIFEST.MF"
            or info.filename.upper().endswith((".SF", ".RSA", ".DSA", ".EC"))
            or Path(info.filename).name.upper().startswith("SIG-")
        )
    }
    for info in infos:
        if info.is_dir() or info.filename.casefold() in signature_metadata:
            continue
        headers = entry_headers.get(info.filename)
        if headers is None:
            raise SyncError(f"APK entry {info.filename!r} has no signed manifest digest")
        values = _digest_headers(headers, "-digest")
        if not values:
            raise SyncError(f"APK entry {info.filename!r} has no supported digest")
        computed: dict[str, Any] = {algorithm: hashlib.new(algorithm) for algorithm, _ in values}
        try:
            with archive.open(info, "r") as entry:
                while True:
                    chunk = entry.read(1024 * 1024)
                    if not chunk:
                        break
                    for digest in computed.values():
                        digest.update(chunk)
        except (OSError, RuntimeError, zipfile.BadZipFile) as error:
            raise SyncError(f"could not read signed APK entry {info.filename!r}: {error}") from error
        saw_strong = False
        for (algorithm, encoded), digest in zip(values, computed.values()):
            try:
                expected = base64.b64decode(encoded, validate=True)
            except (ValueError, base64.binascii.Error) as error:
                raise SyncError(f"invalid base64 digest for APK entry {info.filename!r}") from error
            if digest.digest() != expected:
                raise SyncError(f"APK entry {info.filename!r} failed its JAR signature digest")
            saw_strong = saw_strong or algorithm in STRONG_DIGESTS
        if not saw_strong:
            raise SyncError(f"APK entry {info.filename!r} uses no SHA-256-or-stronger digest")

    manifest_path = temp_dir / "apk-manifest.mf"
    signature_path = temp_dir / "apk-signature.sf"
    certificate_path = temp_dir / "apk-signature-block.der"
    signer_path = temp_dir / "apk-signer.pem"
    manifest_path.write_bytes(manifest_bytes)
    signature_path.write_bytes(signature_bytes)
    certificate_path.write_bytes(certificate_bytes)
    try:
        result = subprocess.run(
            [
                "openssl", "cms", "-verify", "-binary", "-inform", "DER",
                "-in", str(certificate_path), "-content", str(signature_path),
                "-noverify", "-signer", str(signer_path), "-out", os.devnull,
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise SyncError(f"OpenSSL could not verify the APK signature: {error}") from error
    if result.returncode != 0 or not signer_path.is_file():
        detail = (result.stderr or result.stdout or "signature verification failed").strip()[:800]
        raise SyncError(f"APK JAR signature is invalid: {detail}")
    signer_pem = signer_path.read_bytes()
    if signer_pem.count(b"-----BEGIN CERTIFICATE-----") != 1:
        raise SyncError("APK has multiple JAR signer certificates; exactly one is required")
    try:
        signer_der = subprocess.run(
            ["openssl", "x509", "-in", str(signer_path), "-outform", "DER"],
            capture_output=True,
            check=False,
            timeout=15,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise SyncError(f"OpenSSL could not read the APK signer certificate: {error}") from error
    if signer_der.returncode != 0 or not signer_der.stdout:
        raise SyncError("OpenSSL could not decode the APK signer certificate")
    actual_signer = hashlib.sha256(signer_der.stdout).hexdigest()
    if actual_signer != expected_signer:
        raise SyncError(
            "APK signer certificate is not the pinned official key "
            f"(observed SHA-256 {actual_signer})"
        )


def verify_official_apk(apk_path: Path, expected_signer: str, state_dir: Path) -> tuple[str, str, int]:
    if not apk_path.is_file() or apk_path.is_symlink():
        raise SyncError("APK candidate is not a regular file")
    size = apk_path.stat().st_size
    if size < 1024 * 1024 or size > MAX_APK_BYTES:
        raise SyncError("APK candidate is outside the allowed file-size range")
    try:
        with zipfile.ZipFile(apk_path, "r") as archive:
            infos = archive.infolist()
            _verify_v1_jar_signature(archive, infos, state_dir, expected_signer)
    except SyncError:
        raise
    except (OSError, zipfile.BadZipFile, RuntimeError, NotImplementedError) as error:
        raise SyncError(f"APK signature or archive validation failed: {error}") from error
    package, version, code = apk_identity(apk_path)
    if package != APPLICATION_ID:
        raise SyncError(f"APK package {package!r} is not {APPLICATION_ID!r}")
    return package, version, code


def inspect_installed_apk(apk_path: Path) -> tuple[str, int] | None:
    if not os.path.lexists(apk_path):
        return None
    if apk_path.is_symlink() or not apk_path.is_file():
        raise SyncError("the current stable APK path is not a regular non-symlink file")
    if apk_path.stat().st_size < 1 or apk_path.stat().st_size > MAX_APK_BYTES:
        raise SyncError("the current stable APK has an invalid file size; it was left untouched")
    package, version, code = apk_identity(apk_path)
    if package != APPLICATION_ID:
        raise SyncError(f"the current stable APK package {package!r} is not {APPLICATION_ID!r}")
    return version, code


def is_newer(version: str, version_code: int, installed: tuple[str, int] | None) -> bool:
    if installed is None:
        return True
    installed_version, installed_code = installed
    return version_tuple(version) > version_tuple(installed_version) and version_code > installed_code


def _github_json(url: str) -> list[dict[str, Any]]:
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": USER_AGENT,
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=25) as response:
            final_url = urllib.parse.urlparse(response.geturl())
            if final_url.scheme != "https" or final_url.hostname != "api.github.com":
                raise SyncError("GitHub API redirected to an unexpected URL")
            body = response.read(16 * 1024 * 1024 + 1)
        if len(body) > 16 * 1024 * 1024:
            raise SyncError("GitHub release listing exceeded the allowed response size")
        data = json.loads(body)
    except urllib.error.HTTPError as error:
        raise SyncError(f"GitHub release lookup failed with HTTP {error.code}") from error
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError) as error:
        if isinstance(error, SyncError):
            raise
        raise SyncError(f"GitHub release lookup failed: {error}") from error
    if not isinstance(data, list) or any(not isinstance(item, dict) for item in data):
        raise SyncError("GitHub returned an invalid release list")
    return data


def _expected_asset_url(owner: str, repo: str, tag: str, value: Any) -> str:
    if not isinstance(value, str):
        raise SyncError("GitHub release asset has no download URL")
    parsed = urllib.parse.urlparse(value)
    path_parts = [urllib.parse.unquote(part) for part in parsed.path.split("/")]
    if (
        parsed.scheme != "https"
        or parsed.hostname != "github.com"
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or len(path_parts) != 7
        or path_parts[1].casefold() != owner.casefold()
        or path_parts[2].casefold() != repo.casefold()
        or path_parts[3:6] != ["releases", "download", tag]
        or path_parts[6] != ASSET_NAME
    ):
        raise SyncError("GitHub asset URL does not match the expected repository, release and filename")
    return value


def _validated_asset(release: dict[str, Any], owner: str, repo: str, tag: str) -> dict[str, Any] | None:
    if release.get("tag_name") != tag:
        raise SyncError("GitHub returned an asset for a different release tag")
    assets = release.get("assets")
    if not isinstance(assets, list):
        raise SyncError("GitHub release has no valid asset list")
    matches = [item for item in assets if isinstance(item, dict) and item.get("name") == ASSET_NAME]
    if not matches:
        return None
    if len(matches) != 1:
        raise SyncError("GitHub release contains duplicate server APK assets")
    asset = matches[0]
    if release.get("draft") or release.get("prerelease"):
        return None
    if asset.get("state") != "uploaded":
        raise SyncError("server APK release asset is not fully uploaded")
    try:
        asset_id = int(asset["id"])
        size = int(asset["size"])
    except (KeyError, TypeError, ValueError) as error:
        raise SyncError("server APK release asset metadata is incomplete") from error
    if asset_id < 1 or size < 1 or size > MAX_BUNDLE_BYTES:
        raise SyncError("server APK bundle size or asset ID is outside the allowed range")
    digest = asset.get("digest")
    if digest is not None and (not isinstance(digest, str) or not re.fullmatch(r"sha256:[a-f0-9]{64}", digest)):
        raise SyncError("GitHub server APK asset digest metadata is malformed")
    return {
        "id": asset_id,
        "size": size,
        "url": _expected_asset_url(owner, repo, tag, asset.get("browser_download_url")),
        "digest": digest,
    }


def latest_server_release(owner: str, repo: str) -> tuple[str, str, dict[str, Any]] | None:
    safe_owner = urllib.parse.quote(owner, safe="")
    safe_repo = urllib.parse.quote(repo, safe="")
    candidates: list[tuple[tuple[int, int, int], str, str, dict[str, Any]]] = []
    for page in range(1, MAX_RELEASE_PAGES + 1):
        url = f"{API_ROOT}/{safe_owner}/{safe_repo}/releases?per_page=100&page={page}"
        releases = _github_json(url)
        for release in releases:
            if release.get("draft") or release.get("prerelease"):
                continue
            tag = release.get("tag_name")
            match = TAG_RE.fullmatch(str(tag or ""))
            if not match:
                continue
            version = match.group(1)
            asset = _validated_asset(release, owner, repo, str(tag))
            if asset is not None:
                candidates.append((version_tuple(version), version, str(tag), asset))
        if len(releases) < 100:
            break
    else:
        raise SyncError(f"GitHub has more than {MAX_RELEASE_PAGES * 100} releases; refusing an incomplete version scan")

    if not candidates:
        say("No GitHub Release contains the official server APK bundle; the current APK stays in place.")
        return None
    _version_key, version, tag, asset = max(candidates, key=lambda item: item[0])
    return tag, version, asset


def download_bundle(asset: dict[str, Any], destination: Path) -> str:
    request = urllib.request.Request(
        asset["url"],
        headers={"Accept": "application/octet-stream", "User-Agent": USER_AGENT},
    )
    total = 0
    digest = hashlib.sha256()
    try:
        with urllib.request.urlopen(request, timeout=60) as response, destination.open("wb") as output:
            final_url = urllib.parse.urlparse(response.geturl())
            if final_url.scheme != "https" or (final_url.hostname or "").lower() not in ALLOWED_ASSET_HOSTS:
                raise SyncError("GitHub redirected the bundle to an unexpected download host")
            content_length = response.headers.get("Content-Length")
            if content_length and int(content_length) != asset["size"]:
                raise SyncError("download size does not match GitHub asset metadata")
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_BUNDLE_BYTES:
                    raise SyncError("server APK bundle exceeded the maximum allowed size")
                digest.update(chunk)
                output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
    except urllib.error.HTTPError as error:
        raise SyncError(f"GitHub bundle download failed with HTTP {error.code}") from error
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
        if isinstance(error, SyncError):
            raise
        raise SyncError(f"GitHub bundle download failed: {error}") from error
    if total != asset["size"]:
        raise SyncError(f"downloaded {total} bytes but GitHub declared {asset['size']}")
    actual_digest = digest.hexdigest()
    if asset.get("digest") is not None and asset["digest"] != f"sha256:{actual_digest}":
        raise SyncError("downloaded server APK bundle does not match GitHub's published SHA-256")
    return actual_digest


def _write_public_summary(apk_path: Path, *, version: str, version_code: int,
                          apk_digest: str, metadata: dict[str, Any]) -> None:
    """Publish the installed version next to the APK, readable by the API.

    The private marker in the state directory is 0600 and root-owned, so the API
    process cannot read it. Without a readable record, "the file was replaced" and
    "the panel advertises the new version" stay two different facts — which is how
    1.0.1273 and 1.0.1274 were published and never announced.

    Nothing secret goes in here: the version of a public download is public.
    """
    try:
        size_bytes: int | None = apk_path.stat().st_size
    except OSError:
        size_bytes = None
    summary = {
        "version": version,
        "versionCode": version_code,
        "applicationId": APPLICATION_ID,
        "apkSha256": apk_digest,
        # The immutable, version-named copy. Clients use this instead of the
        # floating `-latest` name so a paused download always resumes against
        # the same bytes, even if a new release lands in between.
        "downloadPath": f"/downloads/{_versioned_apk_path(apk_path.parent, version).name}",
        "stablePath": f"/downloads/{STABLE_APK_NAME}",
        "sizeBytes": size_bytes,
        "installedAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "source": str(metadata.get("source") or "release"),
    }
    target = apk_path.parent / SUMMARY_NAME
    temp = apk_path.parent / f".{SUMMARY_NAME}.{os.getpid()}.tmp"
    try:
        with temp.open("w", encoding="utf-8") as output:
            json.dump(summary, output, sort_keys=True, separators=(",", ":"))
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temp, 0o644)
        os.replace(temp, target)
        try:
            dir_fd = os.open(target.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
            try:
                os.fsync(dir_fd)
            finally:
                os.close(dir_fd)
        except OSError:
            pass
    except OSError as error:
        # The APK is already in place and valid; a missing summary only means the
        # advertised version has to be set by hand this once.
        say(f"APK installed, but the version summary could not be written ({error.__class__.__name__}).")
        try:
            temp.unlink(missing_ok=True)
        except OSError:
            pass


def _versioned_apk_path(directory: Path, version: str) -> Path:
    return directory / VERSIONED_APK_TEMPLATE.format(version=version)


def _publish_versioned_copy(apk_path: Path, version: str) -> Path | None:
    """Keep an immutable, version-named copy of the APK that is now live.

    A hard link gives the new name the same inode for free (the 30 MB is stored
    once); replacing `-latest.apk` later unlinks that name but leaves the
    versioned one pointing at the old bytes, which is exactly the guarantee a
    resumed download needs. Filesystems without hard links fall back to a copy.

    Old versions are pruned to the newest `KEEP_VERSIONED_APKS` so the drop-box
    cannot grow without bound — but the file just published is never pruned, and
    nothing whose name is not a real `x.y.z` is ever touched.
    """
    target = _versioned_apk_path(apk_path.parent, version)
    try:
        target.unlink(missing_ok=True)
        os.link(apk_path, target)
    except OSError:
        try:
            shutil.copyfile(apk_path, target)
            os.chmod(target, 0o644)
        except OSError as error:
            say(f"Versioned APK copy could not be created ({error.__class__.__name__}); "
                "the stable name still serves the file.")
            return None
    # Prune: newest first, keep the current release plus KEEP_VERSIONED_APKS-1.
    kept: list[tuple[tuple[int, int, int], Path]] = []
    for candidate in apk_path.parent.glob("pishkan-android-*.apk"):
        if candidate == target or candidate == apk_path:
            continue
        stem = candidate.name[len("pishkan-android-"):-len(".apk")]
        try:
            kept.append((version_tuple(stem), candidate))
        except SyncError:
            continue
    kept.sort(key=lambda item: item[0], reverse=True)
    for _, stale in kept[max(0, KEEP_VERSIONED_APKS - 1):]:
        try:
            stale.unlink()
        except OSError:
            pass
    return target


def _atomic_publish(temp_apk: Path, apk_path: Path, state_dir: Path, *, version: str,
                    version_code: int, signer: str, metadata: dict[str, Any]) -> None:
    marker_path = state_dir / MARKER_NAME
    temp_marker = state_dir / f".{MARKER_NAME}.{os.getpid()}.tmp"
    os.chmod(temp_apk, 0o644)
    os.replace(temp_apk, apk_path)
    # Name-preserving copy: the file a resume will still find next week.
    _publish_versioned_copy(apk_path, version)
    try:
        dir_fd = os.open(apk_path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)
    except OSError:
        pass
    marker = {
        **metadata,
        "version": version,
        "versionCode": version_code,
        "applicationId": APPLICATION_ID,
        "signerCertificateSha256": signer,
        "apkSha256": sha256_file(apk_path),
    }
    try:
        with temp_marker.open("x", encoding="utf-8") as output:
            json.dump(marker, output, sort_keys=True, separators=(",", ":"))
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temp_marker, 0o600)
        os.replace(temp_marker, marker_path)
    except OSError:
        try:
            temp_marker.unlink(missing_ok=True)
        except OSError:
            pass
        say("APK replaced successfully; private metadata could not be refreshed, so the next update will re-check it.")
    _write_public_summary(apk_path, version=version, version_code=version_code,
                          apk_digest=marker["apkSha256"], metadata=metadata)


def install_local_apk(source: Path, expected_signer: str, destination: Path, state_dir: Path) -> int:
    if source.is_symlink() or not source.is_file():
        raise SyncError("uploaded APK source is not a regular non-symlink file")
    if source.stat().st_size > MAX_APK_BYTES:
        raise SyncError("uploaded APK exceeds the maximum allowed size")
    package, version, code = verify_official_apk(source, expected_signer, state_dir)
    if package != APPLICATION_ID:
        raise SyncError("uploaded APK has the wrong Android application ID")
    apk_path = destination / STABLE_APK_NAME
    installed = inspect_installed_apk(apk_path)
    if installed is not None and version_tuple(version) <= version_tuple(installed[0]):
        say(f"Uploaded official APK {version} is not newer than the installed {installed[0]}; the current file stays in place.")
        return 0
    if installed is not None and code <= installed[1]:
        raise SyncError("uploaded APK versionCode is not newer; the current file was kept")

    fd, temp_name = tempfile.mkstemp(prefix=".pishkan-android-", suffix=".apk.part", dir=destination)
    temp_apk = Path(temp_name)
    digest = hashlib.sha256()
    total = 0
    try:
        with os.fdopen(fd, "wb") as output, source.open("rb") as input_file:
            while True:
                chunk = input_file.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_APK_BYTES:
                    raise SyncError("uploaded APK exceeded the maximum allowed size while copying")
                digest.update(chunk)
                output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
        if total != source.stat().st_size or digest.hexdigest() != sha256_file(source):
            raise SyncError("uploaded APK changed while it was being copied")
        copied_identity = verify_official_apk(temp_apk, expected_signer, state_dir)
        if copied_identity != (package, version, code):
            raise SyncError("uploaded APK changed after signature validation")
        _atomic_publish(
            temp_apk,
            apk_path,
            state_dir,
            version=version,
            version_code=code,
            signer=expected_signer,
            metadata={"source": "manual-upload"},
        )
    except Exception:
        try:
            temp_apk.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    say(f"Installed official universal APK {version} at {apk_path}.")
    return 0


def _extract_and_install(bundle_path: Path, destination: Path, state_dir: Path,
                         asset: dict[str, Any], tag: str, version: str,
                         expected_signer: str) -> tuple[bool, str]:
    apk_path = destination / STABLE_APK_NAME
    try:
        archive = zipfile.ZipFile(bundle_path, "r")
    except (OSError, zipfile.BadZipFile) as error:
        raise SyncError(f"server APK bundle is not a valid ZIP: {error}") from error

    with archive:
        infos = archive.infolist()
        names = [info.filename for info in infos]
        if sorted(names) != sorted([APK_NAME, MANIFEST_NAME]) or any("/" in name or "\\" in name for name in names):
            raise SyncError("server APK ZIP must contain only app-release.apk and manifest.json at its root")
        if any(info.flag_bits & 0x1 for info in infos):
            raise SyncError("server APK bundle contains encrypted entries")
        apk_info = archive.getinfo(APK_NAME)
        manifest_info = archive.getinfo(MANIFEST_NAME)
        if apk_info.is_dir() or manifest_info.is_dir() or apk_info.file_size < 1024 * 1024 or apk_info.file_size > MAX_APK_BYTES:
            raise SyncError("APK entry is not a plausible universal APK size")
        if manifest_info.file_size > MAX_MANIFEST_BYTES:
            raise SyncError("server APK manifest is unexpectedly large")
        try:
            manifest = json.loads(archive.read(MANIFEST_NAME))
        except (json.JSONDecodeError, UnicodeDecodeError, OSError, RuntimeError) as error:
            raise SyncError(f"server APK manifest is invalid: {error}") from error
        if not isinstance(manifest, dict):
            raise SyncError("server APK manifest must be a JSON object")
        try:
            manifest_signer = normalize_sha256(manifest.get("signerCertificateSha256"), "bundle signer certificate")
            manifest_hash = normalize_sha256(manifest.get("apkSha256"), "bundle APK checksum")
            if type(manifest.get("versionCode")) is not int:
                raise ValueError("versionCode must be a JSON integer")
            manifest_code = manifest["versionCode"]
        except (TypeError, ValueError) as error:
            raise SyncError(f"server APK manifest has invalid fields: {error}") from error
        if (
            type(manifest.get("schemaVersion")) is not int
            or manifest.get("schemaVersion") != 1
            or manifest.get("version") != version
            or manifest_code < 1
            or manifest.get("releaseTag") != tag
            or manifest.get("applicationId") != APPLICATION_ID
            or manifest.get("apk") != APK_NAME
            or manifest_signer != expected_signer
            or not COMMIT_RE.fullmatch(str(manifest.get("commit", "")).lower())
        ):
            raise SyncError("server APK manifest does not match the release, application or pinned signer")

        fd, temp_name = tempfile.mkstemp(prefix=".pishkan-android-", suffix=".apk.part", dir=destination)
        temp_apk = Path(temp_name)
        digest = hashlib.sha256()
        total = 0
        try:
            with os.fdopen(fd, "wb") as output, archive.open(APK_NAME, "r") as source:
                while True:
                    chunk = source.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > MAX_APK_BYTES:
                        raise SyncError("extracted APK exceeded the maximum allowed size")
                    digest.update(chunk)
                    output.write(chunk)
                output.flush()
                os.fsync(output.fileno())
            if total != apk_info.file_size or digest.hexdigest() != manifest_hash:
                raise SyncError("APK checksum or uncompressed size does not match its release manifest")
            package, actual_version, actual_code = verify_official_apk(temp_apk, expected_signer, state_dir)
            if (
                package != APPLICATION_ID
                or actual_version != version
                or actual_code != manifest_code
                or actual_version != manifest.get("version")
            ):
                raise SyncError("APK's compiled Android package/version does not match its release manifest")
            installed = inspect_installed_apk(apk_path)
            if installed is not None and version_tuple(actual_version) <= version_tuple(installed[0]):
                return False, f"Release APK {actual_version} is not newer than the installed {installed[0]}; the current file stays in place."
            if installed is not None and actual_code <= installed[1]:
                raise SyncError("newer versionName has a non-increasing versionCode; the current file was kept")
            _atomic_publish(
                temp_apk,
                apk_path,
                state_dir,
                version=actual_version,
                version_code=actual_code,
                signer=expected_signer,
                metadata={"source": "github-release", "releaseTag": tag, "releaseAssetId": int(asset["id"])},
            )
        except Exception:
            try:
                temp_apk.unlink(missing_ok=True)
            except OSError:
                pass
            raise
    return True, f"Installed official universal APK {version} at {apk_path}."


def _state_directory(destination: Path) -> Path:
    state_dir = destination.parent / ".pishkan-android-state"
    if state_dir.is_symlink():
        raise SyncError("private Android updater state directory must not be a symlink")
    state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    if not state_dir.is_dir():
        raise SyncError("private Android updater state path is not a directory")
    os.chmod(state_dir, 0o700)
    return state_dir


def _exclusive_update_lock(state_dir: Path) -> int:
    lock_path = state_dir / "sync.lock"
    flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(lock_path, flags, 0o600)
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            os.close(fd)
            raise SyncError("Android updater lock path is not a regular file")
        fcntl.flock(fd, fcntl.LOCK_EX)
        return fd
    except OSError as error:
        raise SyncError(f"could not lock Android APK updates: {error}") from error


def _sync_github(release_dir: Path, owner: str, repo: str, destination: Path, state_dir: Path) -> int:
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", owner) or not re.fullmatch(r"[A-Za-z0-9_.-]+", repo):
        raise SyncError("GitHub repository owner/name contains unsupported characters")
    expected_signer = release_identity(release_dir)
    apk_path = destination / STABLE_APK_NAME
    installed = inspect_installed_apk(apk_path)
    latest = latest_server_release(owner, repo)
    if latest is None:
        return 0
    tag, version, asset = latest
    if installed is not None and version_tuple(version) <= version_tuple(installed[0]):
        say(f"Latest official APK {version} is not newer than installed {installed[0]}; no download needed.")
        return 0

    with tempfile.TemporaryDirectory(prefix="android-release-", dir=state_dir) as temporary_dir:
        bundle_path = Path(temporary_dir) / ASSET_NAME
        download_bundle(asset, bundle_path)
        _changed, message = _extract_and_install(
            bundle_path, destination, state_dir, asset, tag, version, expected_signer
        )
        say(message)
    return 0


def sync(release_dir: Path, owner: str, repo: str, destination: Path, local_apk: Path | None = None) -> int:
    if destination.is_symlink():
        raise SyncError("APK destination directory must not be a symlink")
    destination.mkdir(parents=True, exist_ok=True, mode=0o755)
    if not destination.is_dir():
        raise SyncError("APK destination is not a directory")
    state_dir = _state_directory(destination)
    lock_fd = _exclusive_update_lock(state_dir)
    try:
        if local_apk is not None:
            return install_local_apk(local_apk.absolute(), release_identity(release_dir), destination, state_dir)
        return _sync_github(release_dir, owner, repo, destination, state_dir)
    finally:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_UN)
        finally:
            os.close(lock_fd)


def refresh_links(destination: Path) -> int:
    """Make the immutable download link exist for the APK that is already live.

    Publication only happens on a *new* release, so a server that has been
    running for months has a stable `-latest.apk` and nothing else — which means
    the versioned URL a client would prefer is missing until the next APK lands.
    Running this after every `pishkan update` keeps those two facts in sync: the
    file that is live now gets its version-named twin and a refreshed summary,
    without re-downloading or re-verifying anything over the network.
    """
    apk_path = destination / STABLE_APK_NAME
    try:
        installed = inspect_installed_apk(apk_path)
    except SyncError as error:
        say(f"Skipping the versioned download link: {error}")
        return 0
    if installed is None:
        say("No published APK yet; nothing to link.")
        return 0
    version, code = installed
    kept = _publish_versioned_copy(apk_path, version)
    previous_source = "refresh"
    try:
        with (destination / SUMMARY_NAME).open(encoding="utf-8") as handle:
            previous_source = str(json.load(handle).get("source") or previous_source)
    except (OSError, ValueError):
        pass
    _write_public_summary(
        apk_path,
        version=version,
        version_code=code,
        apk_digest=sha256_file(apk_path),
        metadata={"source": previous_source},
    )
    say(f"Published the immutable download link for {version} ({kept.name if kept else 'copy failed'}).")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release-dir", required=True, type=Path, help="active Pishkan code release")
    parser.add_argument("--owner", default="khajavy8056", help="GitHub repository owner")
    parser.add_argument("--repo", default="Pishkan", help="GitHub repository name")
    parser.add_argument("--destination", required=True, type=Path, help="stable APK directory outside Git releases")
    parser.add_argument("--local-apk", type=Path, help="install a directly uploaded APK instead of looking up GitHub")
    parser.add_argument(
        "--refresh-links",
        action="store_true",
        help="only publish the immutable / versioned download link for the APK that is already installed",
    )
    args = parser.parse_args()
    try:
        if args.refresh_links:
            return refresh_links(args.destination.absolute())
        return sync(args.release_dir.resolve(), args.owner, args.repo, args.destination.absolute(), args.local_apk)
    except SyncError as error:
        print(f"Android APK update failed; the previous APK was kept: {error}", file=sys.stderr, flush=True)
        return 1
    except Exception as error:  # defensive boundary for the root update command
        print(f"Android APK update failed; the previous APK was kept: {error}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
