#!/usr/bin/env python3
"""Turn `flutter test --reporter json` output into GitHub annotations.

CI logs are not always readable from where a fix is being written (the log
download can be blocked on a restricted network), but annotations come back
through the API. So every failing test is re-emitted as `::error file=..,line=..`
with its own message, and the script exits non-zero so the step still fails.
"""
import json
import sys
import os

path = sys.argv[1] if len(sys.argv) > 1 else '/tmp/flutter-tests.json'
if not os.path.exists(path):
    print('::error::test output was not produced')
    sys.exit(1)

tests = {}
errors = {}
failures = []
see_stack = False

with open(path, encoding='utf-8', errors='replace') as handle:
    for line in handle:
        line = line.strip()
        if not line.startswith('{'):
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        kind = event.get('type')
        if kind == 'testStart':
            test = event.get('test') or {}
            tests[test.get('id')] = test
        elif kind == 'error':
            errors.setdefault(event.get('testID'), []).append(
                (event.get('error') or '').strip() + '\n' + (event.get('stackTrace') or '').strip()
            )
        elif kind == 'testDone':
            if event.get('result') != 'success' and not event.get('hidden'):
                failures.append(event)

if not failures:
    print(f'::notice::No failing tests ({len(tests)} tests reported).')
    sys.exit(0)

for event in failures:
    test = tests.get(event.get('testID')) or {}
    name = test.get('name') or 'unnamed test'
    url = test.get('url') or ''
    line = test.get('line') or 1
    detail = '\n'.join(errors.get(event.get('testID'), [])) or event.get('result', 'failed')
    message = detail.replace('\n', ' | ')[:1400]
    if url and url.startswith('file://'):
        url = url[len('file://'):]
    print(f'::error file={url},line={line}::{name} — {message}')
print(f'::error::{len(failures)} test(s) failed.')
sys.exit(1)
