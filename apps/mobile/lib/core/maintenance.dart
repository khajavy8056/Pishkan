import 'dart:convert';

import 'package:dio/dio.dart';

import 'bypass.dart';
import 'session.dart';

/// What the server told us about its own maintenance state.
class MaintenanceInfo {
  const MaintenanceInfo({this.since, this.until});

  /// Stamp from the `/maintenance-mode` probe (`{"maintenance":true,"since":…}`).
  final DateTime? since;

  /// Countdown deadline stamped into the holding page at activation time
  /// (`window.__PISHKAN_MAINTENANCE_UNTIL`), when the gate was armed with
  /// `--minutes`. Null when the page carries no stamp; the UI then skips the
  /// timer rather than inventing one.
  final DateTime? until;

  bool get hasCountdown => until != null;
}

enum MaintenanceState { armed, disarmed, unknown }

/// The probe's verdict.
///
/// `disarmed` requires a definitive answer from the server: the gate serves
/// `/maintenance-mode` only while armed, and the file is absent otherwise, so
/// any HTTP status other than a 200-with-the-flag means the gate is off.
/// `unknown` means the request never produced an answer we can trust (network,
/// TLS, captive portal) — callers must NOT navigate away on `unknown`.
class MaintenanceCheck {
  const MaintenanceCheck._(this.state, [this.info]);

  final MaintenanceState state;
  final MaintenanceInfo? info;

  static const disarmed = MaintenanceCheck._(MaintenanceState.disarmed);
  static const unknown = MaintenanceCheck._(MaintenanceState.unknown);
  static MaintenanceCheck armed(MaintenanceInfo info) => MaintenanceCheck._(MaintenanceState.armed, info);
}

/// Probe `GET /maintenance-mode` — the same tiny JSON the web SPA polls.
///
/// While maintenance is armed the gate answers every other URL with the 503
/// holding page, whose HTML carries the activation-time countdown deadline.
/// Fetching it costs one small request and is the only place that value is
/// available to a client that cannot read the server's flag file directly.
Future<MaintenanceCheck> probeMaintenance() async {
  final base = SessionStore.instance.serverUrl;
  if (base.isEmpty) return MaintenanceCheck.disarmed;
  final dio = Dio(BaseOptions(
    connectTimeout: const Duration(seconds: 3),
    receiveTimeout: const Duration(seconds: 3),
    sendTimeout: const Duration(seconds: 3),
    validateStatus: (_) => true,
    responseType: ResponseType.plain,
  ));
  try {
    final probe = await dio.get<String>('$base/maintenance-mode');
    if (probe.statusCode != 200) return MaintenanceCheck.disarmed;
    Map<String, dynamic>? flag;
    try {
      final decoded = jsonDecode(probe.data ?? '');
      if (decoded is Map) {
        flag = decoded.map((key, value) => MapEntry(key.toString(), value));
      }
    } catch (_) {
      flag = null;
    }
    if (flag == null) return MaintenanceCheck.unknown; // Captive portal, HTML error page, …
    if (flag['maintenance'] != true) return MaintenanceCheck.disarmed;

    final since = DateTime.tryParse((flag['since'] ?? '').toString());
    DateTime? until;
    try {
      final page = await dio.get<String>('$base/');
      if (page.statusCode == 503 && page.data is String) {
        final match = RegExp(r"__PISHKAN_MAINTENANCE_UNTIL\s*=\s*'([^']+)'")
            .firstMatch(page.data! as String);
        if (match != null) {
          until = DateTime.tryParse(match.group(1)!)?.toLocal();
        }
      }
    } catch (_) {
      // The countdown is decoration; the gate is the message.
    }
    return MaintenanceCheck.armed(MaintenanceInfo(since: since?.toLocal(), until: until));
  } catch (_) {
    return MaintenanceCheck.unknown;
  } finally {
    dio.close(force: true);
  }
}

/// How the gate treats us when a bypass code is stored.
enum MaintenanceGateAnswer { open, closed, unknown }

/// Ask a gated path what the stored bypass code buys us right now.
///
/// The `/maintenance-mode` flag is never gated, so it cannot distinguish "no
/// bypass" from "a valid bypass"; only a gated URL can. The SPA root answers
/// 503 while the gate holds and anything else once a correct cookie passes.
Future<MaintenanceGateAnswer> verifyMaintenanceBypass() async {
  final code = maintenanceBypass;
  final base = SessionStore.instance.serverUrl;
  if (code == null || code.isEmpty || base.isEmpty) return MaintenanceGateAnswer.closed;
  final dio = Dio(BaseOptions(
    connectTimeout: const Duration(seconds: 4),
    receiveTimeout: const Duration(seconds: 4),
    sendTimeout: const Duration(seconds: 4),
    validateStatus: (_) => true,
    responseType: ResponseType.plain,
  ));
  try {
    final page = await dio.get<String>('$base/', options: Options(headers: {'Cookie': 'pishkan_maintenance_bypass=$code'}));
    return page.statusCode == 503 ? MaintenanceGateAnswer.closed : MaintenanceGateAnswer.open;
  } catch (_) {
    return MaintenanceGateAnswer.unknown;
  } finally {
    dio.close(force: true);
  }
}
