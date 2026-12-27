import 'package:shared_preferences/shared_preferences.dart';

/// The maintenance bypass the office phone keeps — exactly the web holding
/// page's key-FAB mechanism, for the native app: the nginx gate opens for
/// any request carrying the cookie `pishkan_maintenance_bypass=<code>`.
///
/// Stored device-wide (never per account), deliberately surviving sign-out:
/// it is a property of the office's handset, exactly like the cookie an
/// office browser keeps. The customer-facing app never reaches this code
/// path unless the office member taps the key icon on the holding page and
/// types the code — no screen ever advertises it.
const _bypassKey = 'pishkan.pref.maintenanceBypass';

String? _cache;

/// The current bypass code held in memory, or null. Loaded once at boot by
/// `SessionStore.load()`; kept in memory so the API client can attach the
/// cookie synchronously on every request without hitting storage.
String? get maintenanceBypass => _cache;

/// The Cookie the gate understands, or null when there is no bypass.
String? maintenanceBypassCookie() {
  final code = _cache;
  return (code == null || code.isEmpty) ? null : 'pishkan_maintenance_bypass=$code';
}

Future<void> loadMaintenanceBypass() async {
  try {
    final prefs = await SharedPreferences.getInstance();
    _cache = prefs.getString(_bypassKey);
  } catch (_) {
    // No storage in this browser; a bypass simply cannot be remembered.
    _cache = null;
  }
}

Future<void> setMaintenanceBypass(String code) async {
  final trimmed = code.trim();
  _cache = trimmed.isEmpty ? null : trimmed;
  try {
    final prefs = await SharedPreferences.getInstance();
    if (trimmed.isEmpty) {
      await prefs.remove(_bypassKey);
    } else {
      await prefs.setString(_bypassKey, trimmed);
    }
  } catch (_) {}
}

Future<void> clearMaintenanceBypass() async {
  _cache = null;
  try {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_bypassKey);
  } catch (_) {}
}
