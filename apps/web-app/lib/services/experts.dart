import 'package:flutter/services.dart';

import '../core/session.dart';

/// «کارشناسان آنلاین» — the companion notice that keeps a live connection to
/// the office's own notification stream open while the app is closed.
///
/// The socket, the SSE parsing, the tray rendering and the delivery ack all
/// live in Kotlin (`ExpertsOnlineService`), not in Dart: this channel exists
/// so Flutter can flip the one switch the customer sees and hand over the
/// session exactly once per sign-in. Dart never holds the connection itself —
/// when the app is swiped away its engine is destroyed, and a live socket in
/// a destroyed isolate is a dead socket with a live-looking notification.
///
/// The session copy lives in the app's private preferences for the native
/// side to read (it never leaves the device except to the office's own
/// server), is wiped on sign-out, and is never logged.
class ExpertsOnlineService {
  static const _channel = MethodChannel('ir.takpishkhan.app/experts');

  /// The switch state as the customer sees it.
  static Future<ExpertsState> state() async {
    try {
      final result = await _channel.invokeMethod<Map<dynamic, dynamic>>('status');
      return ExpertsState(
        enabled: (result?['enabled'] as bool?) ?? false,
        running: (result?['running'] as bool?) ?? false,
      );
    } on PlatformException {
      return const ExpertsState(enabled: false, running: false);
    } on MissingPluginException {
      return const ExpertsState(enabled: false, running: false);
    }
  }

  /// Flip the switch. `true` re-creates the notice and opens the connection;
  /// `false` tears both down and remembers the choice forever.
  static Future<ExpertsState> setEnabled(bool enabled) async {
    try {
      final result = await _channel
          .invokeMethod<Map<dynamic, dynamic>>('setEnabled', {'enabled': enabled});
      return ExpertsState(
        enabled: (result?['enabled'] as bool?) ?? enabled,
        running: (result?['running'] as bool?) ?? false,
      );
    } on PlatformException {
      return ExpertsState(enabled: enabled, running: false);
    } on MissingPluginException {
      return const ExpertsState(enabled: false, running: false);
    }
  }

  /// Hand the native side the session it needs to open (and re-open) the
  /// stream. Called on every app start and right after sign-in.
  static Future<void> syncSession() async {
    final server = SessionStore.instance.serverUrl;
    final token = SessionStore.instance.token;
    if (server.isEmpty || token == null || token.isEmpty) {
      await clearSession();
      return;
    }
    try {
      await _channel.invokeMethod<void>('setSession', {'serverUrl': server, 'token': token});
    } on PlatformException {
      // The notice stays silent until the next start; polling covers the gap.
    } on MissingPluginException {
      // Not an Android host — the notice does not exist there.
    }
  }

  /// Forget the session (sign-out and wiped installs). The notice goes quiet.
  static Future<void> clearSession() async {
    try {
      await _channel.invokeMethod<void>('clearSession');
    } on PlatformException {
    } on MissingPluginException {
    }
  }
}

class ExpertsState {
  const ExpertsState({required this.enabled, required this.running});

  final bool enabled;
  final bool running;
}

