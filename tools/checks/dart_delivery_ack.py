#!/usr/bin/env python3
"""Guard the loop that turns «the phone showed it» into «the server knows».

The delivery ledger (`notification_acks` → `notifications.delivered_at`) is the
only thing that ends a retry chain and cancels the SMS escalation. Each client
closes its own half of that loop by acking whatever it displayed, and the mobile
app is the client that can *display without being opened* — the tray entry is
built by Kotlin while the app is closed, and by the WorkManager job with no UI at
all. So the app has two ack paths, and both are invisible when they break: no
error, no crash, just a notice that stays "undelivered" forever and gets pushed
again and again.

There is no Dart toolchain here, and no Android runtime, so the only way to keep
this from regressing is to assert the wiring exists in the sources it lives in —
Dart, Kotlin, and the endpoints they call. Each failure message names the user
outcome, not the missing string.

Usage:
    python3 tools/checks/dart_delivery_ack.py
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
MOBILE = ROOT / 'apps' / 'mobile'
API = ROOT / 'apps' / 'api'

NOTIFIER = MOBILE / 'lib' / 'services' / 'notifier.dart'
PUSH_DART = MOBILE / 'lib' / 'services' / 'push.dart'
PUSH_KT = MOBILE / 'android' / 'app' / 'src' / 'main' / 'kotlin' / 'ir' / 'pishkan' / 'app' / 'push' / 'PishkanPushService.kt'
RENDER_KT = MOBILE / 'android' / 'app' / 'src' / 'main' / 'kotlin' / 'ir' / 'pishkan' / 'app' / 'push' / 'PushRenderer.kt'
ROUTES = API / 'src' / 'routes' / 'notifications.ts'
DELIVERY = API / 'src' / 'modules' / 'notifications' / 'delivery.ts'
MANIFEST = MOBILE / 'android' / 'app' / 'src' / 'main' / 'AndroidManifest.xml'
SERVICE_KT = MOBILE / 'android' / 'app' / 'src' / 'main' / 'kotlin' / 'ir' / 'pishkan' / 'app' / 'push' / 'KeepAliveService.kt'
KEEPALIVE_DART = MOBILE / 'lib' / 'services' / 'keepalive.dart'
MAIN_ACTIVITY = MOBILE / 'android' / 'app' / 'src' / 'main' / 'kotlin' / 'ir' / 'pishkan' / 'app' / 'MainActivity.kt'
SHELL = MOBILE / 'lib' / 'screens' / 'home_shell.dart'
LOGOUT = MOBILE / 'lib' / 'services' / 'services.dart'
SETTINGS = MOBILE / 'lib' / 'screens' / 'profile.dart'
LIVE_EVENT = DELIVERY

# (file, required substrings, what the customer loses if any is gone)
CHAIN: list[tuple[Path, tuple[str, ...], str]] = [
    (
        NOTIFIER,
        ("'/api/notifications/ack'", "await ackShown(events.map((event) => event.id), channel: 'poll')"),
        'notifications the app itself placed in the tray are never acknowledged; the server '
        'counts them as undelivered, retries, and may send a fallback SMS',
    ),
    (
        PUSH_DART,
        ("case 'synchronise':", "channel: 'fcm'"),
        'a Firebase notification received while the app was closed is not acknowledged; the same retry loop stays open',
    ),
    (
        PUSH_KT,
        ('val shown = PushRenderer.show(', '.invokeMethod("synchronise", shown)'),
        'Kotlin builds the notification but never tells Dart which one; delivery acknowledgement is lost',
    ),
    (
        RENDER_KT,
        ('): String {', 'areNotificationsEnabled()', 'return ""'),
        'a refused display (notifications disabled) counts as delivered, and the retry stops for no reason',
    ),
    (
        ROUTES,
        ("notificationsRouter.post('/ack'", 'markDelivered(req.auth!.user.id'),
        'there is no acknowledge endpoint; no client can report delivery',
    ),
    (
        DELIVERY,
        ("'poll'", "'fcm'", 'UPDATE notifications SET delivered_at'),
        'the app channels mean nothing in the delivery ledger and `delivered_at` is never filled',
    ),
]


# -------------------------------------------------------------------------- */
#  The fourth path: the app's own live connection (foreground service).
#
#  It is the only instant channel that needs neither Google nor a purchased push
#  provider, and it is made of five pieces in three languages: the manifest
#  declaration, the service, the bridge that arms it, the setting that turns it on,
#  and the sign-out that tears it down. Any one of them disappearing does not break
#  the build — it silently reduces the app to "poll every three minutes", which is
#  exactly the kind of regression nobody notices until a customer complains.  */
# --------------------------------------------------------------------------
KEEP_ALIVE: list[tuple[Path, tuple[str, ...], str]] = [
    (
        MANIFEST,
        (
            'android:name=".push.KeepAliveService"',
            'android:foregroundServiceType="specialUse"',
            'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
        ),
        'the live-connection service is not in the manifest; Android never runs it and '
        '“live connection without Firebase” in settings is just an empty switch',
    ),
    (
        SERVICE_KT,
        (
            '/api/notifications/stream',
            '"channel", "live"',
            'PushRenderer.show(',
            'quietWhileForeground',
        ),
        'the service opens the socket or reports delivery; both are needed, '
        'otherwise either there is no notification or a ledger full of “never arrived”',
    ),
    (
        KEEPALIVE_DART,
        (
            "'ir.pishkan.app/keepalive'",
            "invokeMethod<void>('start'",
            "invokeMethod<void>('stop'",
            'AppPrefs.keepAliveEnabled()',
            'class KeepAliveLink {',
        ),
        'the Dart bridge is broken: the setting stays on but nothing wakes the service',
    ),
    (
        MAIN_ACTIVITY,
        (
            '"ir.pishkan.app/keepalive"',
            'KeepAliveService.start(this, base, token)',
            'KeepAliveState.quietWhileForeground = quiet',
        ),
        'the Android side never registers the bridge: Dart issues start and nothing listens, '
        'so the “live connection” switch stays on and does nothing',
    ),
    (
        SHELL,
        ('unawaited(KeepAliveLink.sync())', 'KeepAliveLink.setQuiet(true)', 'KeepAliveLink.setQuiet(false)'),
        'the app places duplicate notifications in the tray while foregrounded, or replays nothing '
        'when backgrounded — the same “notification arrived late” bug',
    ),
    (
        LOGOUT,
        ('await KeepAliveLink.stop();',),
        'the connection with the previous customer’s token stays live on a shared phone; '
        'a data leak, not just a stray notification',
    ),
    (
        SETTINGS,
        ('اعلان آزمایشی', "'اتصال زندهٔ بدون فایربیس'"),
        'the fourth path has nowhere to be turned on/off; the customer gets the always-on notification '
        'they did not agree to',
    ),
    (
        LIVE_EVENT,
        ('tag: string;', 'row.dedupe_key'),
        'the live frame has no collapse tag; one file produces two rows in the phone’s tray at once '
        '(one from Firebase, one from our own connection)',
    ),
]


def _without_comments_or_strings(text: str) -> str:
    """The file with comments and string literals emptied out, line count intact.

    Enough to count braces honestly: `"}"` inside a message and a commented-out
    block both throw off a naive count, and a naive count is what let a broken
    file look balanced once already.
    """
    out: list[str] = []
    i, n = 0, len(text)
    while i < n:
        char = text[i]
        if char == '/' and i + 1 < n and text[i + 1] == '/':
            while i < n and text[i] != '\n':
                i += 1
            continue
        if char == '/' and i + 1 < n and text[i + 1] == '*':
            i += 2
            while i + 1 < n and not (text[i] == '*' and text[i + 1] == '/'):
                if text[i] == '\n':
                    out.append('\n')
                i += 1
            i += 2
            continue
        if char == '"':
            i += 1
            while i < n:
                if text[i] == '\\':
                    i += 2
                    continue
                if text[i] == '"':
                    i += 1
                    break
                if text[i] == '\n':
                    out.append('\n')
                i += 1
            continue
        out.append(char)
        i += 1
    return ''.join(out)


def main() -> int:
    failures: list[str] = []
    for path, needles, why in CHAIN + KEEP_ALIVE:
        try:
            text = path.read_text(encoding='utf-8')
        except OSError as exc:  # a moved file is also a broken chain
            failures.append(f'{path.relative_to(ROOT)}: unreadable ({exc}) — {why}')
            continue
        for needle in needles:
            if needle not in text:
                failures.append(f'{path.relative_to(ROOT)}: needle {needle!r} not found — {why}')

    # The local test notification must NOT be acked: it has no row in
    # `notifications`, and a client reporting an id it invented is exactly the
    # noise the ownership guard exists for.
    notifier = NOTIFIER.read_text(encoding='utf-8')
    test_body = notifier.split('static Future<bool> showTestNotification()')[-1].split('static Future<void> _showSystem')[0]
    if 'ackShown' in test_body:
        failures.append(
            f'{NOTIFIER.relative_to(ROOT)}: the trial notification also sends a delivery acknowledgement — '
            'it has no row in the table, so the delivery report fills with bogus errors',
        )

    # `KeepAlive` is a widget class of Flutter's own (package:flutter/widgets,
    # re-exported by material.dart). A screen importing both it and keepalive.dart
    # resolves `KeepAlive.foo` to neither, and the analyzer calls that an error — in
    # a repo where nothing but CI can see it. Comments are exempt: a sentence about
    # the old name is not a compile error, and making the prose dodge it would only
    # make the docs worse.
    for path in (KEEPALIVE_DART, SHELL, SETTINGS, LOGOUT, MAIN_ACTIVITY):
        code = '\n'.join(line.split('//')[0] for line in path.read_text(encoding='utf-8').splitlines())
        if 'KeepAlive.' in code:
            failures.append(
                f'{path.relative_to(ROOT)}: “KeepAlive.” is still written — that is Flutter’s own name '
                '(a widget in package:flutter/widgets) which collides with material.dart in one file '
                'and only blows up in CI; the Dart name is KeepAliveLink'
            )

    # Nothing in this environment compiles Kotlin, so the *shape* of the bridge is
    # checked rather than trusting that it parses. One `}` too early pushed the
    # keep-alive handler out of `configureFlutterEngine` and CI answered with five
    # "Expecting member declaration" errors — after a release tag had been pushed.
    depth = 0
    for line in _without_comments_or_strings(MAIN_ACTIVITY.read_text(encoding='utf-8')).splitlines():
        opened_at = depth
        depth += line.count('{') - line.count('}')
        code = line.strip()
        if code.startswith('MethodChannel(flutterEngine') and opened_at < 2:
            failures.append(
                f'{MAIN_ACTIVITY.relative_to(ROOT)}: the MethodChannel registration fell outside the '
                f'configureFlutterEngine body (depth {opened_at}, not 2); Kotlin reads this as '
                '“Expecting member declaration” and the APK build breaks'
            )
        if code.startswith('override fun ') and opened_at != 1:
            failures.append(
                f'{MAIN_ACTIVITY.relative_to(ROOT)}: “{code[:40]}” is at depth {opened_at}, not 1 — '
                'meaning an extra brace before it closed the class body early'
            )
    if depth != 0:
        failures.append(
            f'{MAIN_ACTIVITY.relative_to(ROOT)}: brace depth at end of file is {depth}, not zero — '
            'the file structure is broken'
        )

    if failures:
        print(f'delivery ack chain: {len(failures)} problem(s)')
        for failure in failures:
            print(f'  ✗ {failure}')
        return 1
    checked = sum(len(needles) for _, needles, _ in CHAIN + KEEP_ALIVE) + 5
    print(f'delivery ack chain: ok ({checked} invariant(s) checked)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
