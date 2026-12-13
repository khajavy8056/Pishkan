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

Two channels beyond FCM and the poll are gated here, both from explicit office
decisions on 2026-12-01:

* The undeletable companion notice from earlier the same day was removed, and
  its machinery stays banned — a permanent line nobody agreed to, with the wrong
  icon and no way out, is not allowed to sneak back in.
* Later the same day the office, after the customer app registered no device
  («هیچ گوشی ثبت‌شده‌ای ندارد») and closed-app notices arrived for nobody,
  decided the opposite for a *dismissible* companion: «تک پیشخوان — کارشناسان
  آنلاین پاسخگوی سوالات شما هستند», with the app icon, a LOW-importance silent
  channel, a tap that opens the support tab, and a swipe-away that dismisses it
  forever unless the customer re-enables it in the notifications screen. That is
  `ExpertsOnlineService.kt`. It is allowed exactly as written and gated below —
  anything beyond that (another permanent notice, a battery-optimization request,
  a different icon, dev-only controls) is not.

Closed-app delivery goes through FCM (Kotlin renders, Dart acks) and the
WorkManager poll; the experts-online notice adds the office's live connection:
an SSE stream to `/api/notifications/stream` held by the foreground service
itself (no Flutter engine, so a swiped-away app still receives), rendering
through the same PushRenderer and acking with the `live` channel.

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
PUSH_KT = MOBILE / 'android' / 'app' / 'src' / 'main' / 'kotlin' / 'ir' / 'takpishkhan' / 'app' / 'push' / 'PishkanPushService.kt'
RENDER_KT = MOBILE / 'android' / 'app' / 'src' / 'main' / 'kotlin' / 'ir' / 'takpishkhan' / 'app' / 'push' / 'PushRenderer.kt'
ROUTES = API / 'src' / 'routes' / 'notifications.ts'
DELIVERY = API / 'src' / 'modules' / 'notifications' / 'delivery.ts'
MANIFEST = MOBILE / 'android' / 'app' / 'src' / 'main' / 'AndroidManifest.xml'
MAIN_ACTIVITY = MOBILE / 'android' / 'app' / 'src' / 'main' / 'kotlin' / 'ir' / 'takpishkhan' / 'app' / 'MainActivity.kt'
EXPERTS_KT = MOBILE / 'android' / 'app' / 'src' / 'main' / 'kotlin' / 'ir' / 'takpishkhan' / 'app' / 'push' / 'ExpertsOnlineService.kt'
EXPERTS_BRIDGE = MOBILE / 'lib' / 'services' / 'experts.dart'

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
        MANIFEST,
        ('.push.PishkanPushService', 'com.google.firebase.MESSAGING_EVENT', 'android:exported="false"'),
        'the FCM receiver is gone from the manifest; a closed app receives nothing at all, and no ack is ever missed because nothing ever arrives',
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
    (
        EXPERTS_BRIDGE,
        ('ir.takpishkhan.app/experts', 'setSession', 'clearSession'),
        'the Dart side has no way to hand the session to the native socket, or to wipe it on sign-out — the notice then either never connects or keeps a dead session forever',
    ),
    (
        EXPERTS_KT,
        ('pishkan_online_v1',
         'ic_stat_pishkan',
         'کارشناسان آنلاین پاسخگوی سوالات شما',
         'setDeleteIntent',
         'setOngoing(false)',
         'ACTION_DISMISS',
         '/api/notifications/stream',
         'text/event-stream',
         '"channel", "live"'),
        'the one companion notice the office approved lost its contract: app icon, the promised text, a swipe-to-dismiss that sticks, a delivery ack on the live channel (it lives in the foreground service now — the Dart renderer was the path a swiped-away app cannot run), or no dismiss handling at all',
    ),
    (
        MANIFEST,
        ('.push.ExpertsOnlineService', 'android:foregroundServiceType="specialUse"', 'FOREGROUND_SERVICE_SPECIAL_USE'),
        'the experts-online notice is not declared as the foreground service it is; Android 14+ refuses to run it and the process dies with the app',
    ),
]


# -------------------------------------------------------------------------- */
#  The undeletable companion notice that was removed on 2026-12-01 stays
#  banned. The experts-online notice above is the one explicitly approved
#  exception, and it is gated by presence checks, not by these bans.  */
# --------------------------------------------------------------------------
MOBILE_TREE = MOBILE


ABSENT_NEEDLES = (
    'KeepAliveService',
    'KeepAliveLink',
    'ir.pishkan.app/keepalive',  # legacy channel name stays banned after the package migration
    'ir.takpishkhan.app/keepalive',
    'pishkan_keepalive_v1',
    'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
    'ic_dialog_info',
    'اتصال زندهٔ بدون فایربیس',
    'ارسال اعلان آزمایشی',
    'اعلان آزمایشی',
)


def absent_failures() -> list[str]:
    needles = ABSENT_NEEDLES
    failures: list[str] = []
    for path in MOBILE_TREE.rglob('*'):
        if not path.is_file() or path.suffix not in {'.dart', '.kt', '.xml', '.gradle'}:
            continue
        if 'build' in path.parts or '.dart_tool' in path.parts:
            continue
        try:
            text = path.read_text(encoding='utf-8')
        except OSError:
            continue
        for needle in needles:
            if needle in text:
                failures.append(f'{path.relative_to(ROOT)}: {needle!r} is back — the customer app must not grow a permanent tray line or dev-only controls')
    return failures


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
    for path, needles, why in CHAIN:
        try:
            text = path.read_text(encoding='utf-8')
        except OSError as exc:  # a moved file is also a broken chain
            failures.append(f'{path.relative_to(ROOT)}: unreadable ({exc}) — {why}')
            continue
        for needle in needles:
            if needle not in text:
                failures.append(f'{path.relative_to(ROOT)}: needle {needle!r} not found — {why}')

    failures.extend(absent_failures())

    # Nothing in this environment compiles Kotlin, so the *shape* of the bridge is
    # checked rather than trusting that it parses. One `}` too early pushed a
    # MethodChannel handler out of `configureFlutterEngine` once and CI answered
    # with five "Expecting member declaration" errors — after a release tag had
    # been pushed.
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
    checked = sum(len(needles) for _, needles, _ in CHAIN) + len(ABSENT_NEEDLES)
    print(f'delivery ack chain: ok ({checked} invariant(s) checked)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
