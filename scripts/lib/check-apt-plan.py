#!/usr/bin/env python3
"""Conservative check of an English apt-get -s upgrade plan (no changes)."""
import re
import sys


def major(version):
    parts = version.split(':', 1)
    epoch = parts[0] if len(parts) == 2 else '0'
    upstream = parts[-1]
    match = re.match(r'^(\d+)', upstream)
    if not epoch.isdigit() or not match:
        return None
    return int(epoch), int(match.group(1))


def check(plan):
    errors = []
    count = 0
    for line in plan.splitlines():
        if line.startswith(('Remv ', 'Purg ')):
            errors.append(f'removal: {line}')
        if line.startswith('Inst '):
            count += 1
            match = re.match(r'^Inst\s+(\S+)\s+\[([^]]+)\]\s+\((\S+)', line)
            if not match:
                errors.append(f'new package or unknown plan: {line}')
                continue
            package, old, new = match.groups()
            old_major, new_major = major(old), major(new)
            if old_major is None or new_major is None or old_major != new_major:
                errors.append(f'possible major/epoch change: {package} {old} -> {new}')
    summary = re.search(r'(?m)^(\d+) upgraded, (\d+) newly installed, (\d+) to remove and (\d+) not upgraded\.', plan)
    if not summary or int(summary.group(1)) != count:
        errors.append('plan is incomplete or unrecognized')
    elif int(summary.group(2)) or int(summary.group(3)):
        errors.append('plan includes new packages or removals')
    return errors


if __name__ == '__main__':
    errors = check(sys.stdin.read())
    if errors:
        print('APT plan requires manual investigation:', *errors, sep='\n  ', file=sys.stderr)
        sys.exit(1)
    print('No removals, new packages, or obvious major/epoch version changes detected. This is not a compatibility guarantee.')
