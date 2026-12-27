import 'dart:async';

import 'package:flutter/material.dart';

import 'app.dart';
import 'core/session.dart';
import 'core/theme_mode.dart';
import 'services/notifier.dart';
import 'services/push.dart';
import 'services/services.dart';
import 'services/experts.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Surface every framework error in the console with its stack, instead of
  // swallowing it or dying on the native splash — and report it to the
  // server, which is where the office (and this fix) will see it. The tag
  // separates tour-layer failures, which on a phone look like a white
  // «خطایی رخ داد» page, from anything else.
  final previousOnError = FlutterError.onError;
  FlutterError.onError = (details) {
    final message = details.exceptionAsString();
    final stack = details.stack?.toString() ?? '';
    final context = details.context?.toString() ?? '';
    debugPrint('FlutterError: $message');
    debugPrint(stack);
    final fromTour = context.toLowerCase().contains('tour') ||
        stack.toLowerCase().contains('tour.dart') ||
        context.contains('_Spotlight') ||
        context.contains('_ScrimPainter');
    unawaited(reportClientCrash(
      tag: fromTour ? 'android.tour.crash' : 'android.crash',
      message: message,
      stack: stack,
      context: context,
    ));
    previousOnError?.call(details);
  };
  // The first frame must never wait for storage or platform plugins. Load
  // the session behind a hard cap, put the UI on screen, and only then
  // start the notification plumbing — a slow KeyStore, a restricted vendor
  // ROM or a plugin hiccup must never leave the user on the native splash.
  try {
    await Future.wait([
      SessionStore.instance.load(),
      // Reading one preference is cheap, but it still races the same 3s cap:
      // a cold start must never wait on storage, dark preference or not.
      ThemeController.instance.load(),
    ]).timeout(const Duration(seconds: 3));
  } catch (_) {}
  // Native push must be listening before the first frame: a tap that
  // cold-started the app is already waiting on the platform channel, and a
  // token that rotated while the app was closed is uploaded from here.
  try {
    await PushService.init().timeout(const Duration(seconds: 2));
  } catch (_) {}
  runApp(const PishkanApp());
  unawaited(() async {
    try {
      await NotifierService.init();
    } catch (_) {}
    await ensureBackgroundPolling();
    // Bind this installation to the account if a session already exists; the
    // sign-in path calls this again, which is what handles switching accounts
    // on a shared phone. Every start re-asks the platform for the token: a
    // build whose token never arrived (no Google reachable on first run) gets
    // its chance again, and a stale server-side binding heals itself.
    try {
      await PushService.refreshToken();
    } catch (_) {}
    // The experts-online channel: hand the native side this session once per
    // start. The foreground service (or nothing, if the customer swiped the
    // notice away) takes it from there; no Google involved on this path.
    try {
      await ExpertsOnlineService.syncSession();
    } catch (_) {}
  }());
}

/// Kept for source parity with the Android build, and deliberately inert.
///
/// On Android a headless engine wakes up for a push message. On the web there is
/// no such entry point: the service worker (`web/sw.js`) receives the push and
/// shows the notification without ever starting Dart, and a tapped notification
/// brings the customer back with `?link=` — which `PushService.init()` reads.
/// The function stays so the two code bases keep the same shape; nothing calls
/// it in this build.
@pragma('vm:entry-point')
void pushBackgroundMain() {
  WidgetsFlutterBinding.ensureInitialized();
}
