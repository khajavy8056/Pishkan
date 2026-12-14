#!/usr/bin/env python3
"""Check server version agreement and the independent published mobile line.

A server-only release increments the shared 1.0.x release counter without
changing pubspec, triggering an Android build, or advertising a nonexistent
APK. Android's versionName/versionCode must agree, app.latest_version must
match that mobile version, and mobile cannot be ahead of the server release.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# (label, path, how to extract the version)
TEXT_SITES = {
    'root package.json': ('package.json', r'"version":\s*"([^"]+)"'),
    'api package.json': ('apps/api/package.json', r'"version":\s*"([^"]+)"'),
    'web package.json': ('apps/web/package.json', r'"version":\s*"([^"]+)"'),
    'root package-lock': ('package-lock.json', r'"name":\s*"pishkan",\s*"version":\s*"([^"]+)"'),
    'root package-lock workspace record': ('package-lock.json', r'"packages":\s*\{\s*"":\s*\{\s*"name":\s*"pishkan",\s*"version":\s*"([^"]+)"'),
    'api package-lock': ('package-lock.json', r'"apps/api":\s*\{\s*"name":\s*"@pishkan/api",\s*"version":\s*"([^"]+)"'),
    'web package-lock': ('package-lock.json', r'"apps/web":\s*\{\s*"name":\s*"@pishkan/web",\s*"version":\s*"([^"]+)"'),
    'API APP_VERSION default': ('apps/api/src/env.ts', r"str\('APP_VERSION',\s*'([^']+)'\)"),
    'admin shell fallback': ('apps/web/src/components/shell.tsx', r"VITE_APP_VERSION \?\? '([^']+)'"),
    'windows appVersion': ('windows/manifest/windows.manifest.json', r'"appVersion":\s*"([^"]+)"'),
    'windows installerVersion': ('windows/manifest/windows.manifest.json', r'"installerVersion":\s*"([^"]+)"'),
    'windows UI fallback': ('windows/lib/ui.ps1', r"return '([0-9][^']*)'"),
}


def read(rel: str) -> str:
    return (ROOT / rel).read_text(encoding='utf-8')


def main() -> int:
    problems: list[str] = []
    found: dict[str, str] = {}

    # The mobile pubspec carries both halves: `1.0.1217+1217`.
    m = re.search(r'^version:\s*([0-9]+\.[0-9]+\.[0-9]+)\+(\d+)\s*$', read('apps/mobile/pubspec.yaml'), re.M)
    if not m:
        print('pubspec.yaml: expected `version: 1.0.<build>+<build>`')
        return 1
    app_name, app_code = m.group(1), int(m.group(2))
    if app_code != int(app_name.rsplit('.', 1)[1]):
        problems.append(
            f'pubspec versionCode is {app_code} but versionName says {app_name} — the two '
            'halves must be the same build number, or Android and the update banner disagree '
            'about what is installed')

    for label, (rel, pattern) in TEXT_SITES.items():
        hit = re.search(pattern, read(rel), re.S)
        if not hit:
            problems.append(f'{label}: could not read a version from {rel} (pattern moved? update this check)')
            continue
        found[label] = hit.group(1)

    for label, value in found.items():
        if not re.fullmatch(r'1\.0\.\d+', value):
            problems.append(
                f'{label} is "{value}" — the scheme is 1.0.<build> and only the owner may '
                'change the 1.0 part')

    mobile_setting = re.search(r"key: 'app\.latest_version'.*?default: '([0-9][^']*)'", read('apps/api/src/modules/settings/definitions.ts'), re.S)
    if not re.fullmatch(r'1\.0\.\d+', app_name):
        problems.append(f'mobile version is "{app_name}" — expected 1.0.<build>')
    if not mobile_setting or mobile_setting.group(1) != app_name:
        problems.append('app.latest_version default must match the mobile pubspec, not a server-only release')
    server_version = found.get('root package.json', '')
    if re.fullmatch(r'1\.0\.\d+', server_version) and re.fullmatch(r'1\.0\.\d+', app_name) and int(app_name.rsplit('.', 1)[1]) > int(server_version.rsplit('.', 1)[1]):
        problems.append('mobile version cannot be ahead of the server release counter')

    distinct = set(found.values())
    if len(distinct) > 1:
        listing = '\n'.join(f'    {k}: {v}' for k, v in sorted(found.items()))
        problems.append(f'versions disagree across the system:\n{listing}')

    if problems:
        for line in problems:
            print(line)
        return 1

    version = server_version
    tag = f'android-v{version}'
    print(f'--- server: {version}, {len(found)} sites in agreement; mobile metadata: {app_name}; mobile tag if built: android-v{app_name}')
    print('    note: a tag is only correct once it is pushed — see docs/UPDATING-FOR-DEVELOPERS.md')
    return 0


if __name__ == '__main__':
    sys.exit(main())
