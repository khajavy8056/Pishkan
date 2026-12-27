import 'dart:async';
import 'dart:convert';

import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/session.dart';
import '../platform/web_bridge.dart';
import 'notifier.dart';
import 'services.dart';

/// Web Push — the half of notifications that arrives while the app is closed.
///
/// ## What is genuinely different from Android
///
/// On Android the app owns the channel: Firebase delivers, the Kotlin side
/// renders the tray notification, and a token identifies the device. On the web
/// the chain has four links and every one of them can be missing:
///
///   1. the browser must support Push (all current browsers do),
///   2. the page must be a **secure context** (HTTPS — a LAN IP will not work),
///   3. the notification permission must be granted **by a tap**, and
///   4. on iOS the PWA must be **installed on the home screen** and the system
///      must be **iOS 16.4 or newer**; Safari in a tab cannot subscribe at all.
///
/// So this class never claims more than it verified: `available` is only true
/// when the browser answered yes, and every failure is stored as a Persian
/// sentence the notifications screen shows, instead of a switch that silently
/// does nothing.
///
/// ## Subscription ↔ account
///
/// A subscription belongs to a *browser profile*, not to a person. It is bound to
/// the signed-in account on the server (`POST /api/push/subscribe`), re-bound on
/// every sign-in (two accounts, one phone), and retired on sign-out so a shared
/// device stops receiving the previous customer's case updates.
class PushService {
  static const _endpointPref = 'pishkan.push.endpoint';
  static const _registeredFor = 'pishkan.push.registeredFor';
  static const _lastErrorPref = 'pishkan.push.lastError';

  static bool _available = false;
  static String? _endpoint;
  static WebRuntime _runtime = const WebRuntime();
  static String? _pendingLaunchLink;

  /// Set by the shell so a tap can navigate.
  static void Function(String link)? onLink;

  /// True only when this browser passed every capability check.
  static bool get available => _available;
  static String? get token => _endpoint;
  static WebRuntime get runtime => _runtime;

  /// Launched from the home-screen icon rather than a browser tab.
  static bool get installed => _runtime.standalone;

  /// What this device can honestly be offered. Drives the wording on the
  /// notifications screen: an iPhone in Safari gets «افزودن به صفحهٔ اصلی»,
  /// an iPhone 16.3 gets «نسخهٔ iOS»، and Chrome gets a normal on/off card.
  static String get supportSummary {
    if (!_runtime.secure) return 'insecure';
    if (!_runtime.push || !_runtime.serviceWorker) return 'unsupported';
    if (_runtime.isIos && !_runtime.iosPushCapable) return 'ios-version';
    if (_runtime.isIos && !_runtime.standalone) return 'ios-install';
    return 'ready';
  }

  /// First thing in `main()`: collect the browser's answers, wire the tap
  /// channel, and pick up a link that cold-started the PWA.
  static Future<void> init({bool ui = true}) async {
    _runtime = await readRuntimeState();
    _available = _runtime.secure && _runtime.push && _runtime.serviceWorker;
    listenForNotificationLinks((link) {
      final handler = onLink;
      if (handler != null) {
        handler(link);
      } else {
        _pendingLaunchLink = link;
      }
    });
    final launch = takeLaunchLink();
    if (launch.isNotEmpty) _pendingLaunchLink = launch;
    if (session.isSignedIn && _runtime.notifications == 'granted') {
      unawaited(_restoreEndpoint());
    }
  }

  static String? takePendingLaunchLink() {
    final link = _pendingLaunchLink;
    _pendingLaunchLink = null;
    return link;
  }

  /// The reason the last attempt failed, in Persian and fit for showing to the
  /// customer, or null when the last attempt worked (or none has run).
  static Future<String?> lastError() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_lastErrorPref);
      return (raw == null || raw.isEmpty) ? null : raw;
    } catch (_) {
      return null;
    }
  }

  static Future<void> _rememberError(String message) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final clipped = message.length > 180 ? '${message.substring(0, 179)}…' : message;
      await prefs.setString(_lastErrorPref, clipped);
    } catch (_) {}
  }

  static Future<void> _clearError() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_lastErrorPref);
    } catch (_) {}
  }

  static Future<void> _restoreEndpoint() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getString(_endpointPref);
      if (saved != null && saved.isNotEmpty) _endpoint = saved;
      final current = await pushEndpoint();
      if (current.isNotEmpty) _endpoint = current;
    } catch (_) {}
  }

  /// Ask for permission. MUST be called from a tap on iOS.
  static Future<String> requestPermission() => requestNotificationPermission();

  /// Subscribe this browser and bind the subscription to the signed-in account.
  ///
  /// Idempotent and safe to call on every start: the server keys the row by
  /// endpoint and reassigns the owner.
  static Future<bool> registerWithServer({bool force = false}) async {
    if (!session.isSignedIn) return false;
    if (!_available) {
      await _rememberError(_unavailableReason());
      return false;
    }
    if (_runtime.notifications != 'granted') {
      // Nothing to register: the browser has not been asked yet. Not an error —
      // the notifications screen asks, from a tap.
      return false;
    }
    final prefs = await SharedPreferences.getInstance();
    String? endpoint = _endpoint ?? prefs.getString(_endpointPref);
    final marker = '${session.serverUrl}|${session.userId}|$endpoint';
    if (!force && endpoint != null && endpoint.isNotEmpty && prefs.getString(_registeredFor) == marker) {
      await _clearError();
      return true;
    }

    try {
      final key = await fetchPushPublicKey();
      if (key.isEmpty) {
        await _rememberError('ارسال اعلان لحظه‌ای در تنظیمات دفتر خاموش است؛ اعلان‌ها داخل اپ نمایش داده می‌شوند.');
        return false;
      }
      final raw = await subscribePush(key);
      if (raw.isEmpty) {
        await _rememberError('ثبت اشتراک اعلان در مرورگر انجام نشد؛ دوباره تلاش کنید.');
        return false;
      }
      final decoded = jsonDecode(raw);
      if (decoded is! Map || decoded['ok'] != true) {
        await _rememberError(_subscribeFailureMessage(decoded));
        return false;
      }
      final subscribed = Map<String, dynamic>.from(decoded);
      endpoint = (subscribed['endpoint'] ?? '').toString();
      final p256dh = (subscribed['p256dh'] ?? '').toString();
      final auth = (subscribed['auth'] ?? '').toString();
      if (endpoint.isEmpty || p256dh.isEmpty || auth.isEmpty) {
        await _rememberError('مرورگر اشتراک اعلان معتبری برنگرداند؛ صفحه را دوباره باز کنید.');
        return false;
      }
      _endpoint = endpoint;
      await prefs.setString(_endpointPref, endpoint);
      String appVersion = '';
      try {
        final info = await PackageInfo.fromPlatform();
        appVersion = '${info.version}+${info.buildNumber}';
      } catch (_) {}
      await subscribeWebPush(
        endpoint: endpoint,
        p256dh: p256dh,
        auth: auth,
        appVersion: appVersion,
        deviceName: _runtime.isIos ? 'iPhone/iPad (PWA)' : 'مرورگر (PWA)',
      );
      await prefs.setString(_registeredFor, '${session.serverUrl}|${session.userId}|$endpoint');
      await _clearError();
      return true;
    } catch (error) {
      await _rememberError(_friendly(error));
      return false;
    }
  }

  /// Called right after sign-in and on every resume: re-binds the device to the
  /// account, and re-reads the endpoint if the browser rotated it.
  static Future<void> refreshToken() async {
    if (!session.isSignedIn) return;
    await _restoreEndpoint();
    await registerWithServer(force: true);
  }

  /// Retire this device before signing out.
  static Future<void> unregisterFromServer() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      var endpoint = _endpoint ?? prefs.getString(_endpointPref) ?? '';
      if (endpoint.isEmpty) endpoint = await pushEndpoint();
      if (endpoint.isNotEmpty) {
        try {
          await unsubscribeWebPush(endpoint);
        } catch (_) {
          // The server row is the one that matters; the browser subscription is
          // dropped below either way.
        }
      }
      await unsubscribePush();
      await prefs.remove(_registeredFor);
      await prefs.remove(_endpointPref);
      _endpoint = null;
      await _clearError();
    } catch (_) {}
  }

  static String _unavailableReason() {
    if (!_runtime.secure) return 'اعلان لحظه‌ای فقط روی نشانی امن (HTTPS) کار می‌کند.';
    if (_runtime.isIos && !_runtime.iosPushCapable) return 'این نسخهٔ iOS از اعلان وب پشتیبانی نمی‌کند (نیازمند iOS 16.4 یا بالاتر).';
    if (_runtime.isIos && !_runtime.standalone) return 'در آیفون، اعلان فقط پس از «افزودن به صفحهٔ اصلی» و بازکردن اپ از آیکن کار می‌کند.';
    return 'این مرورگر از اعلان لحظه‌ای پشتیبانی نمی‌کند؛ اعلان‌ها داخل اپ نمایش داده می‌شوند.';
  }

  static String _subscribeFailureMessage(Object? decoded) {
    final reason = decoded is Map ? (decoded['reason'] ?? '').toString() : '';
    return switch (reason) {
      'denied' => 'اجازهٔ اعلان رد شده است. از تنظیمات مرورگر یا تنظیمات iOS آن را برای این اپ فعال کنید.',
      'permission' => 'برای ثبت اعلان، اجازهٔ اعلان را تأیید کنید.',
      'unsupported' => _unavailableReason(),
      _ => 'ثبت اشتراک اعلان انجام نشد؛ دوباره تلاش کنید.',
    };
  }

  static String _friendly(Object error) {
    final text = error.toString().replaceAll('\n', ' ').trim();
    if (text.contains('401')) return 'نشست شما پایان یافته است؛ دوباره وارد شوید.';
    if (text.contains('SocketException') || text.contains('connection')) return 'ارتباط با سرور برقرار نشد؛ اتصال اینترنت را بررسی کنید.';
    return text.isEmpty ? 'ثبت اعلان انجام نشد.' : text;
  }
}
