import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

/// Small JSON cache for public content (catalog, categories, banners) so the
/// app stays browsable on weak connections. Financial/sensitive actions are
/// never served from cache — they always round-trip to the server.
class JsonCache {
  /// A browser can refuse storage outright (sandboxed iframe, private mode, a
  /// full quota). A cache that cannot be written is not an error worth showing:
  /// every one of these calls degrades to "no cache".
  static Future<SharedPreferences?> _prefs() async {
    try {
      return await SharedPreferences.getInstance();
    } catch (_) {
      return null;
    }
  }

  static Future<void> put(String key, Object? value) async {
    try {
      final prefs = await _prefs();
      if (prefs == null) return;
      await prefs.setString(
        'pishkan.cache.$key',
        jsonEncode({'at': DateTime.now().toIso8601String(), 'value': value}),
      );
    } catch (_) {}
  }

  static Future<void> remove(String key) async {
    try {
      final prefs = await _prefs();
      await prefs?.remove('pishkan.cache.$key');
    } catch (_) {}
  }

  /// Drop every cached value whose key starts with [prefix] — used on
  /// sign-out so one customer's instant-display cache never leaks to the next.
  static Future<void> removeByPrefix(String prefix) async {
    try {
      final prefs = await _prefs();
      if (prefs == null) return;
      final full = 'pishkan.cache.$prefix';
      for (final key in prefs.getKeys().where((k) => k.startsWith(full)).toList()) {
        await prefs.remove(key);
      }
    } catch (_) {}
  }

  static Future<CachedValue?> get(String key) async {
    try {
      final prefs = await _prefs();
      final raw = prefs?.getString('pishkan.cache.$key');
      if (raw == null) return null;
      final decoded = jsonDecode(raw) as Map;
      return CachedValue(DateTime.tryParse('${decoded['at']}'), decoded['value']);
    } catch (_) {
      return null;
    }
  }
}

class CachedValue {
  CachedValue(this.at, this.value);
  final DateTime? at;
  final dynamic value;

  bool get isFresh => at != null && DateTime.now().difference(at!) < const Duration(minutes: 15);
}
