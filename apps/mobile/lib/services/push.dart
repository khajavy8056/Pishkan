import 'dart:async';
import 'dart:io';
import 'dart:math';

import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter/services.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/session.dart';
import 'notifier.dart';
import 'services.dart';

/// Native push delivery (FCM) — the half that works when the app is closed.
///
/// ## Why this exists next to [NotifierService]
///
/// [NotifierService] polls the notification feed. That is the only option that
/// works on a LAN-only install with no internet at all, and it is kept as the
/// fallback. But polling is at the mercy of Android: Doze, vendor battery
/// managers and the "restricted" app state stretch a 15-minute job into hours,
/// or stop it. A push message is delivered by the system over a connection the
/// app does not own, so it arrives while the app is closed, killed, or has never
/// been opened since boot.
///
/// The two are combined, not swapped: the native channel is used when the
/// server has it configured, and polling silently covers the rest. A customer
/// never has to know which one produced their notification.
///
/// ## What the app must do and cannot avoid
///
///  1. Register the FCM token with the server whenever it changes. A reinstall
///     or an app-data clear issues a new token; the old one dies silently, and
///     that is the single most common "notifications stopped working" cause.
///  2. Re-register on every sign-in, because the token is bound to the *user*
///     on the server (two accounts, one phone).
///  3. Hand the tapped deep link to the navigation stack, including from a cold
///     start where the app was not running when the notification arrived.
///
/// ## When Firebase gives this phone no token at all
///
/// On many phones in Iran it never will: Google Play services can be absent
/// (vendor ROMs), and the FCM endpoints are frequently unreachable without a
/// VPN, which is what Firebase reports as `SERVICE_NOT_INTERNAL` /
/// `SERVICE_NOT_AVAILABLE`. The phone is not broken and the account is not
/// unregistered — the notices still arrive through the feed poll.
///
/// So registration has three transports. With a Firebase token the installation
/// is registered as `fcm`. Without one it tries the **Pushy** network (`pushy`),
/// whose connection is not Google's, and only if that also fails is it registered
/// as `feed` under `feed:<install id>` — an honest statement of the same thing. Registering *nothing* is what produced the contradiction
/// this fixes: the panel showed «گوشی ثبت‌شده: ۱» while every notice came back
/// `NO_DEVICE`, and the customer was told their phone was not registered while
/// it was sitting there receiving notifications.
class PushService {
  static const _channel = MethodChannel('ir.takpishkhan.app/push');
  static const _tokenPref = 'pishkan.push.token';
  static const _pushyTokenPref = 'pishkan.push.pushyToken';
  static const _registeredFor = 'pishkan.push.registeredFor';
  static const _lastErrorPref = 'pishkan.push.lastError';
  static const _installIdPref = 'pishkan.push.installId';

  /// The prefix the server uses for a phone that receives notices from the feed.
  static const feedTokenPrefix = 'feed:';

  static bool _available = false;
  static String? _token;
  static bool _requesting = false;
  static Timer? _retryTimer;
  static int _retryStep = 0;

  /// Set by the shell so a tap can navigate.
  static void Function(String link)? onLink;

  /// True when the platform side reports a working Firebase configuration.
  /// False on a build with blank firebase.xml — the app then relies on polling,
  /// and the profile screen says so instead of showing a switch that does
  /// nothing.
  static bool get available => _available;
  static String? get token => _token;

  /// First thing in `main()`, before the first frame: a tap that cold-started
  /// the app is waiting in the platform channel and must not be lost.
  static Future<void> init({bool ui = true}) async {
    if (!Platform.isAndroid) return;
    _channel.setMethodCallHandler((call) async {
      switch (call.method) {
        case 'onPushLink':
          final link = (call.arguments as String?) ?? '';
          if (link.isNotEmpty) {
            final handler = onLink;
            if (handler != null) {
              handler(link);
            } else {
              // The shell is not mounted yet; keep it for the first build.
              _pendingLaunchLink = link;
            }
          }
          break;
        case 'registerToken':
          final token = (call.arguments as String?) ?? '';
          if (token.isNotEmpty) {
            _token = token;
            // The app may not be signed in yet (notification arrived before
            // sign-in, or the token rotated in the background). Persist it and
            // upload at the next sign-in.
            await _remember(token);
            unawaited(registerWithServer());
          }
          break;
        case 'registerPushyToken':
          // The Pushy SDK answered with a token. Same handling as a Firebase
          // token: remember it, then register, because the app may not be signed
          // in yet and the token must survive that.
          final pushyToken = (call.arguments as String?) ?? '';
          if (pushyToken.isNotEmpty) {
            _pushyToken = pushyToken;
            await _rememberPushy(pushyToken);
            unawaited(registerWithServer(force: true));
          }
          break;
        case 'synchronisePushy':
          // Same as `synchronise`, on the other network: report what the tray
          // actually showed, on the channel it came through.
          final shownPushy = ((call.arguments as String?) ?? '').trim();
          if (shownPushy.isNotEmpty) {
            await NotifierService.ackShown([shownPushy], channel: 'pushy');
          }
          unawaited(_syncFeed());
          break;
        case 'synchronise':
          // A message arrived while the app was closed. Kotlin already built the
          // tray notification, so this device can confirm it — the argument is
          // the notice it actually showed ('' when the OS refused to show it,
          // which must stay unconfirmed so the server keeps trying).
          final shown = ((call.arguments as String?) ?? '').trim();
          if (shown.isNotEmpty) {
            await NotifierService.ackShown([shown], channel: 'fcm');
          }
          // Refresh the feed so the in-app list matches the tray.
          unawaited(_syncFeed());
          break;
      }
      return null;
    });
    try {
      _available = true;
      // Tell the platform side which isolate this is before asking for a
      // pending link. The headless entrypoint calls init(ui: false): it must
      // never be handed a tap, because it has no navigator to act on it, and
      // taking one would silently swallow the tap that opened the app.
      if (ui) await _channel.invokeMethod<void>('ready');
      final initial = await _channel.invokeMethod<String>('takeInitialLink');
      if ((initial ?? '').isNotEmpty) _pendingLaunchLink = initial;
    } catch (_) {
      // No platform implementation (iOS, tests, a build without the plugin):
      // polling remains the only channel and that is a supported mode.
      _available = false;
    }
  }

  static String? _pendingLaunchLink;

  /// The Pushy token for this installation, if the SDK issued one.
  static String? _pushyToken;

  /// The link that launched the app from a notification, once.
  static String? takePendingLaunchLink() {
    final link = _pendingLaunchLink;
    _pendingLaunchLink = null;
    return link;
  }

  static Future<void> _remember(String token) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_tokenPref, token);
  }

  static Future<String?> _rememberedToken() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_tokenPref);
  }

  static Future<void> _rememberPushy(String token) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_pushyTokenPref, token);
  }

  static Future<String?> _rememberedPushy() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_pushyTokenPref);
  }

  /// A stable id for this installation, created once and kept.
  ///
  /// It is the identity of the phone itself, independent of any Firebase token —
  /// which is exactly what is needed when Firebase refuses to issue one. Signed,
  /// it is 36 characters, so `feed:<id>` clears the server's minimum length and
  /// can never be confused with a real token.
  static Future<String> installId() async {
    final prefs = await SharedPreferences.getInstance();
    final existing = prefs.getString(_installIdPref);
    if (existing != null && existing.length >= 18) return existing;
    final random = Random.secure();
    final buffer = StringBuffer('and-');
    for (var i = 0; i < 24; i++) {
      buffer.write('0123456789abcdef'[random.nextInt(16)]);
      if (i == 11) buffer.write('-');
    }
    final value = buffer.toString();
    await prefs.setString(_installIdPref, value);
    return value;
  }

  /// The reason the last registration attempt failed, in Persian and fit for
  /// showing to the customer, or null when the last attempt worked (or none
  /// has run). Kept across app restarts so the «اعلان‌ها» screen can show it:
  /// «هیچ گوشی ثبت‌شده‌ای ندارد» was unexplainable when the reason stayed in
  /// a swallowed exception.
  static Future<String?> lastError() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_lastErrorPref);
      if (raw == null || raw.isEmpty) return null;
      // A reason written by an older build can be the platform exception itself.
      // It is re-read through the same filter, so a phone that upgrades stops
      // showing a stack trace without waiting for a successful registration to
      // clear the stored text.
      return _looksTechnical(raw) ? humanise(Exception(raw)) : raw;
    } catch (_) {
      return null;
    }
  }

  static Future<void> _rememberError(String message) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      var text = message.trim().replaceAll('\n', ' ');
      if (text.isEmpty) return;
      if (text.length > 200) text = '${text.substring(0, 199)}…';
      await prefs.setString(_lastErrorPref, text);
    } catch (_) {}
  }

  static Future<void> _clearError() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_lastErrorPref);
    } catch (_) {}
  }

  /// Turn any failure into the one sentence a customer can act on.
  ///
  /// Never the raw object. A `java.util.concurrent.ExecutionException:
  /// SERVICE_NOT_INTERNAL` in the notification card is not information, it is a
  /// stack trace in a place where a person is looking for a reason — and it
  /// hides the actual finding, which is almost always "Google is unreachable
  /// from this phone, so notifications arrive a few minutes later instead".
  static String humanise(Object error) {
    final text = error.toString().replaceAll('\n', ' ').trim();
    final persian = RegExp(r'[\u0600-\u06FF]');
    if (error is TimeoutException) {
      return 'سرویس اعلان گوگل پاسخ نداد. اتصال اینترنت/VPN گوشی و Google Play services را بررسی کنید و «ثبت دوباره» را بزنید.';
    }
    if (error is PlatformException) {
      switch (error.code) {
        case 'TOKEN_TIMEOUT':
          return 'دریافت توکن اعلان از گوگل بیش از حد طول کشید. اتصال اینترنت/VPN گوشی را بررسی کنید و دوباره تلاش کنید.';
        case 'TOKEN_FAILED':
        case 'TOKEN_EMPTY':
        case 'NOT_INITIALISED':
          return 'سرویس اعلان گوگل (Firebase) روی این گوشی در دسترس نیست؛ اعلان‌ها با کمی تأخیر داخل برنامه می‌رسند. با اتصال VPN یا به‌روزرسانی Google Play services می‌توانید اعلان فوری هم بگیرید.';
        case 'FIREBASE_NOT_CONFIGURED':
          final native = (error.message ?? '').trim();
          return persian.hasMatch(native)
              ? native
              : 'تنظیمات اعلان در این نسخهٔ برنامه کامل نیست؛ نسخهٔ رسمی تازه را نصب کنید.';
      }
      final message = (error.message ?? '').trim();
      if (persian.hasMatch(message) && !_looksTechnical(message)) return message;
      return 'ارتباط با سرویس اعلان برقرار نشد. اینترنت/VPN گوشی را بررسی کنید و «ثبت دوباره» را بزنید.';
    }
    if (_looksTechnical(text)) {
      return 'ارتباط با سرویس اعلان برقرار نشد. اینترنت/VPN گوشی را بررسی کنید و «ثبت دوباره» را بزنید.';
    }
    if (persian.hasMatch(text)) return text;
    return 'ثبت گوشی برای اعلان انجام نشد. اینترنت را بررسی کنید و «ثبت دوباره» را بزنید.';
  }

  /// Does this string smell like an exception rather than a sentence?
  static bool _looksTechnical(String value) {
    final lower = value.toLowerCase();
    const markers = [
      'exception', 'java.', 'ioexception', 'service_', 'stack', 'errno',
      'socketexception', 'handshake', 'platformexception', 'unsupported',
      'null check', 'http 5', 'http 4', 'errno =',
    ];
    return markers.any(lower.contains);
  }

  /// Upload this installation for the signed-in account.
  ///
  /// Registers the Firebase token when there is one, and the feed identity when
  /// there is not, so the server never sees an installation it does not know
  /// about. Idempotent and safe to call repeatedly: the server keys the row by
  /// token and reassigns the owner, so calling it on every app start is the
  /// cheapest way to survive reinstalls, account switches and server-side
  /// pruning.
  static Future<bool> registerWithServer({bool force = false}) async {
    if (!Platform.isAndroid) return false;
    if (!session.isSignedIn) return false;
    final token = _token ?? await _rememberedToken();
    final id = await installId();
    // Three ways to reach this phone, in the order that decides the transport:
    //  1. a Firebase token — the fastest path, used whenever it exists;
    //  2. no Firebase token, but a Pushy one — the same instant delivery over a
    //     connection Google does not run, which is the only way a phone without
    //     Play services (or behind a filtered network) is woken at all;
    //  3. neither — still registered, as `feed:<install id>`, because "nothing"
    //     is the state that told the customer their phone was not registered.
    final isFcm = token != null && token.isNotEmpty;
    // Only asked for when Firebase gave nothing — two live transports for one
    // phone would duplicate every notice.
    final pushyToken = isFcm ? null : (_pushyToken ?? await _rememberedPushy());
    final isPushy = pushyToken != null && pushyToken.isNotEmpty;
    final uploadToken = isFcm
        ? token!
        : (isPushy ? pushyToken! : '$feedTokenPrefix$id');
    final transport = isFcm ? 'fcm' : (isPushy ? 'pushy' : 'feed');

    final prefs = await SharedPreferences.getInstance();
    final marker = '${session.serverUrl}|${session.userId}|$uploadToken';
    if (!force && prefs.getString(_registeredFor) == marker) {
      await _clearError();
      return true;
    }

    String appVersion = '';
    String deviceName = '';
    String maker = '';
    try {
      final info = await PackageInfo.fromPlatform();
      appVersion = info.version;
    } catch (_) {}
    try {
      final android = await DeviceInfoPlugin().androidInfo;
      deviceName = '${android.brand} ${android.model}'.trim();
      maker = android.manufacturer;
    } catch (_) {}

    try {
      await registerPushDevice(
        token: uploadToken,
        transport: transport,
        installId: id,
        appVersion: appVersion,
        deviceName: deviceName,
        deviceMaker: maker,
      );
      await prefs.setString(_registeredFor, marker);
      await _clearError();
      if (isFcm || isPushy) {
        // The phone has a real instant transport now, so the feed row for this
        // same installation is retired: one physical phone must never count as
        // two devices. The server also does this on registration with an install
        // id; this covers a server that predates that.
        unawaited(_retireFeedRow(id));
      }
      return true;
    } catch (error) {
      // Kept, not swallowed: the «اعلان‌ها» screen shows this line, which is
      // the difference between «no device registered» being a mystery and
      // being a fixable sentence. The marker is NOT written, so nothing here
      // can mask a failed attempt as a registered device.
      await _rememberError(humanise(error));
      return false;
    }
  }

  static Future<void> _retireFeedRow(String installId) async {
    try {
      await unregisterPushDevice('$feedTokenPrefix$installId');
    } catch (_) {
      // Harmless: the server retires it itself when an fcm row arrives with the
      // same install id, and a stale feed row only adds a duplicate log line.
    }
  }

  /// Ask the platform for the current token, then register.
  ///
  /// Retries by itself while the app is alive. A single attempt at sign-in is
  /// how a phone that was behind a VPN-less network for one minute ended up
  /// registered nowhere until the next manual «ثبت دوباره»; the notice is that
  /// Firebase legitimately answers `SERVICE_NOT_AVAILABLE` and succeeds a minute
  /// later.
  static Future<void> refreshToken() async {
    if (!Platform.isAndroid) return;
    // Register whatever is provable right now — the feed identity needs no
    // Google round trip — *before* asking Firebase. The token fetch can take up
    // to 25 seconds and usually fails on a filtered network; if the app is
    // closed in between, the phone must still be registered, not invisible.
    await registerWithServer();
    // Firebase first. Only when it gives nothing does Pushy get asked — two
    // live transports for one phone would only duplicate every notice.
    final fcmOk = await _fetchAndRegister();
    if (!fcmOk) await _fetchPushyToken();
    if (!session.isSignedIn) return;
    final token = _token ?? await _rememberedToken();
    if (token == null || token.isEmpty) _scheduleRetries();
  }

  /// Delays between automatic token attempts, while the process is alive.
  ///
  /// Short enough to catch the end of a VPN hiccup, sparse enough that a phone
  /// without Google Play services costs nothing: five attempts, then it stops
  /// until the next start, sign-in or manual retry.
  static const _retryDelays = [
    Duration(seconds: 5),
    Duration(seconds: 20),
    Duration(seconds: 60),
    Duration(minutes: 3),
    Duration(minutes: 10),
  ];

  static void _scheduleRetries() {
    if (_retryTimer != null) return;
    if (_retryStep >= _retryDelays.length) return;
    final delay = _retryDelays[_retryStep];
    _retryTimer = Timer(delay, () async {
      _retryTimer = null;
      _retryStep += 1;
      if (!session.isSignedIn) return;
      final token = _token ?? await _rememberedToken();
      if (token != null && token.isNotEmpty) return;
      final gotFcm = await _fetchAndRegister();
      if (!gotFcm) {
        // Firebase keeps refusing: try the other network before waiting again.
        await _fetchPushyToken();
        final pushy = _pushyToken ?? await _rememberedPushy();
        if (pushy != null && pushy.isNotEmpty) return;
        _scheduleRetries();
      }
    });
  }

  /// Ask for a Firebase token and register. Returns true when this phone now has
  /// one — the caller uses that to decide whether the Pushy network is needed.
  static Future<bool> _fetchAndRegister() async {
    if (_requesting) {
      // Another attempt is in flight; answer from what is already known instead
      // of starting a second one (two concurrent registrations were the reason
      // for the guard in the first place).
      final known = _token ?? await _rememberedToken();
      return known != null && known.isNotEmpty;
    }
    _requesting = true;
    try {
      String? fetched;
      var fetchFailed = false;
      try {
        // The native side has its own 20s watchdog; this cap is the Dart-side
        // backstop so a stranded platform call can never freeze registration.
        fetched = await _channel
            .invokeMethod<String>('getToken')
            .timeout(const Duration(seconds: 25));
      } catch (error) {
        // A broken platform channel is itself a finding; keep going with the
        // remembered token, but remember why the fresh fetch failed — as the
        // sentence the customer will see, not a stack string.
        fetchFailed = true;
        await _rememberError(humanise(error));
      }
      if (fetched != null && fetched.isNotEmpty) {
        _token = fetched;
        await _remember(fetched);
      }
      final ok = await registerWithServer(force: true);
      if (ok) {
        _retryStep = 0;
        _retryTimer?.cancel();
        _retryTimer = null;
      } else if (!fetchFailed && session.isSignedIn) {
        final tokenNow = _token ?? await _rememberedToken();
        if (tokenNow == null || tokenNow.isEmpty) {
          // The honest head of the «no registered device» trail: Firebase has
          // not given this phone a token, and the server call that registers the
          // feed identity failed too.
          await _rememberError(
            'گوگل هنوز توکن اعلان نداده است؛ اعلان‌ها با کمی تأخیر داخل برنامه می‌رسند. برای اعلان فوری، دسترسی Google Play services به اینترنت/VPN را بررسی و «ثبت دوباره» را بزنید.',
          );
        }
      }
      final have = _token ?? await _rememberedToken();
      return have != null && have.isNotEmpty;
    } finally {
      _requesting = false;
    }
  }

  /// Ask the native side for the Pushy token, and register with it if present.
  ///
  /// The SDK registers itself in the background (a blocking network call) and
  /// invokes `registerPushyToken` when it has an answer, so this call usually
  /// returns nothing the first time — that is expected, and it is why the phone is
  /// registered as `feed` in the meantime instead of being left unregistered. The
  /// Pushy token never rotates, so asking once per app run is enough.
  static Future<void> _fetchPushyToken() async {
    if (!Platform.isAndroid) return;
    try {
      final token = await _channel
          .invokeMethod<String>('getPushyToken')
          .timeout(const Duration(seconds: 5));
      if (token != null && token.isNotEmpty) {
        _pushyToken = token;
        await _rememberPushy(token);
      }
    } catch (_) {
      // No platform implementation, or Pushy not in this build: the feed covers
      // delivery and the status screen names that honestly.
    }
    await registerWithServer(force: true);
  }

  /// Retire this device before signing out, so a shared phone does not keep
  /// receiving the previous customer's case updates.
  static Future<void> unregisterFromServer() async {
    final token = _token ?? await _rememberedToken();
    final id = await installId();
    final pushy = _pushyToken ?? await _rememberedPushy();
    for (final candidate in [token, pushy, '$feedTokenPrefix$id']) {
      if (candidate == null || candidate.isEmpty) continue;
      try {
        await unregisterPushDevice(candidate);
      } catch (_) {}
    }
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_registeredFor);
  }

  static Future<void> _syncFeed() async {
    try {
      await NotifierService.checkForUpdates(systemNotifications: false);
    } catch (_) {}
  }
}
