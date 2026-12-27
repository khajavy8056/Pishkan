/// Build-time configuration.
///
/// The customer-facing app ships with a baked-in production server, so a
/// fresh install connects without ever asking for an address. Only a
/// `--dart-define` at build time overrides it:
///
///   flutter run   --dart-define=APP_ENV=local      --dart-define=API_BASE_URL=http://10.0.2.2:3000
///   flutter build apk --dart-define=APP_ENV=production --dart-define=API_BASE_URL=https://takpishkhan.com
///
/// (CI can override this from the `api_base_url` input or the
/// `ANDROID_API_BASE_URL` repository variable.)
/// Stable APK path on the configured Pishkan server. Customer builds never use an external download host.
const String androidApkDownloadPath = '/downloads/pishkan-android-latest.apk';

class Env {
  static const String appEnv = String.fromEnvironment('APP_ENV', defaultValue: 'local');
  static const String defaultApiBaseUrl = String.fromEnvironment('API_BASE_URL', defaultValue: 'https://takpishkhan.com');

  static bool get isProduction => appEnv == 'production';

  /// The server this build talks to.
  ///
  /// `auto` (the default for the web build) means "the origin this page was
  /// served from": on the web the app and the API are the same site (the
  /// static host proxies `/api`), so a PWA opened from a home-screen icon, a
  /// preview deployment and the production subdomain all reach the right
  /// backend without a rebuild or a server-address screen.
  static String get resolvedApiBaseUrl {
    final raw = defaultApiBaseUrl.trim();
    if (raw.isEmpty || raw == 'auto' || raw == 'same-origin') {
      final base = Uri.base;
      return base.hasAuthority ? '${base.scheme}://${base.authority}' : '';
    }
    return raw;
  }
}

/// Normalise whatever the user typed ("192.168.1.10:3000", "office.local",
/// "https://api.example.ir/") into a clean base URL without a trailing slash.
///
/// Only the *origin* is kept. A path, a query or a trailing `#` in the typed
/// address would otherwise be glued to every API call (`http://host/panel` +
/// `/api/...` → `http://host/api/...` silently losing `/panel`, or with
/// Dio's `queryParameters` fighting a query already in the base URL).
String normalizeBaseUrl(String raw) {
  var value = raw.trim();
  if (value.isEmpty) return value;
  if (!value.startsWith('http://') && !value.startsWith('https://')) {
    value = 'http://$value';
  }
  final uri = Uri.tryParse(value);
  if (uri == null || !uri.hasAuthority || uri.host.isEmpty) return '';
  return '${uri.scheme}://${uri.authority}';
}

/// Credentials must only be sent to the configured server, never a third-party
/// image, banner, or payment host (including another port on the same host).
bool sameServerOrigin(String baseUrl, String targetUrl) {
  final base = Uri.tryParse(baseUrl);
  final target = Uri.tryParse(targetUrl);
  if (base == null || target == null || !base.hasAuthority || !target.hasAuthority) return false;
  if (!['http', 'https'].contains(base.scheme) || !['http', 'https'].contains(target.scheme)) return false;
  return base.origin == target.origin;
}
