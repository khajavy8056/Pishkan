/// Everything the browser knows and Flutter does not.
///
/// The app was written for Android, where a plugin (or a Kotlin channel) sat
/// behind every one of these questions: is this an installed app, may I show a
/// notification, is there a push subscription, may I offer "add to home
/// screen". On the web there is no plugin — the answers live in `window`, the
/// service worker and the Notification API — so the questions are asked once,
/// here, through `web/pishkan-bridge.js`.
///
/// The conditional export keeps `flutter test` (which runs on the Dart VM, with
/// no DOM) compiling: the stub answers every question with the honest "no" a
/// browser without support would give.
export 'web_bridge_stub.dart' if (dart.library.js_interop) 'web_bridge_web.dart';

/// What the browser reports about how this app is being run.
class WebRuntime {
  const WebRuntime({
    this.standalone = false,
    this.platform = 'other',
    this.iosMajor = 0,
    this.canPromptInstall = false,
    this.secure = false,
    this.serviceWorker = false,
    this.notifications = 'unsupported',
    this.push = false,
    this.webview = '',
  });

  /// True when launched from the home-screen icon (`display-mode: standalone`
  /// or iOS's `navigator.standalone`), not inside a browser tab.
  final bool standalone;

  /// `ios` | `android` | `other`.
  final String platform;

  /// 0 when not iOS or not detectable.
  final int iosMajor;

  /// Chrome/Android can open the native install sheet; Safari cannot.
  final bool canPromptInstall;

  /// `window.isSecureContext` — push and service workers require HTTPS.
  final bool secure;
  final bool serviceWorker;

  /// Notification.permission as the browser reports it: `granted`, `denied`,
  /// `default` or `unsupported`.
  final String notifications;

  /// `PushManager` exists and the browser is not known to lack a push service.
  final bool push;

  /// The app whose embedded browser opened this page (اینستاگرام، تلگرام, …),
  /// or an empty string for a real browser. iOS in-app browsers have no share
  /// sheet, so a home-screen install is impossible from inside them.
  final String webview;

  bool get isIos => platform == 'ios';
  bool get inAppBrowser => webview.isNotEmpty;

  /// iOS delivers Web Push only from 16.4, and only to an installed PWA.
  bool get iosPushCapable => !isIos || iosMajor >= 16 || iosMajor == 0;

  static WebRuntime fromJson(Map<String, dynamic> json) => WebRuntime(
        standalone: json['standalone'] == true,
        platform: (json['platform'] ?? 'other').toString(),
        iosMajor: (json['iosMajor'] as num?)?.toInt() ?? 0,
        canPromptInstall: json['canPromptInstall'] == true,
        secure: json['secure'] == true,
        serviceWorker: json['serviceWorker'] == true,
        notifications: (json['notifications'] ?? 'unsupported').toString(),
        push: json['push'] == true,
        webview: (json['webview'] ?? '').toString(),
      );
}
