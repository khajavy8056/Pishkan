import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// The PWA shell is not Dart, so nothing else in the suite covers it — and every
/// mistake here is invisible until it is on a phone: a manifest that points at a
/// missing icon, an iOS build with no touch icon, a service worker that forgets
/// the push handler. These checks read the real files the build ships.
void main() {
  final manifestFile = File('web/manifest.webmanifest');
  final indexFile = File('web/index.html');
  final swFile = File('web/sw.js');
  final bridgeFile = File('web/pishkan-bridge.js');

  test('manifest declares a standalone, RTL, Persian app with real icons', () {
    expect(manifestFile.existsSync(), isTrue, reason: 'web/manifest.webmanifest is missing');
    final manifest = jsonDecode(manifestFile.readAsStringSync()) as Map<String, dynamic>;
    expect(manifest['name'], contains('پیشخوان'));
    expect(manifest['short_name'], isNotEmpty);
    expect(manifest['display'], 'standalone');
    expect(manifest['dir'], 'rtl');
    expect(manifest['lang'], 'fa');
    expect(manifest['start_url'], startsWith('/'));
    expect(manifest['scope'], '/');
    expect(manifest['theme_color'], isNotEmpty);
    expect(manifest['background_color'], isNotEmpty);

    final icons = (manifest['icons'] as List).cast<Map<String, dynamic>>();
    final sizes = icons.map((icon) => icon['sizes']).toList();
    expect(sizes, contains('192x192'));
    expect(sizes, contains('512x512'));
    expect(icons.any((icon) => '${icon['purpose']}'.contains('maskable')), isTrue,
        reason: 'Android crops a non-maskable icon in the launcher');
    for (final icon in icons) {
      final src = '${icon['src']}';
      final file = File('web$src');
      expect(file.existsSync(), isTrue, reason: 'manifest icon $src does not exist in web/');
    }
  });

  test('iOS gets the tags Safari actually reads', () {
    final html = indexFile.readAsStringSync();
    expect(html, contains('apple-mobile-web-app-capable'));
    expect(html, contains('apple-mobile-web-app-status-bar-style'));
    expect(html, contains('apple-mobile-web-app-title'));
    expect(html, contains('rel="apple-touch-icon"'));
    expect(html, contains('rel="manifest"'));
    expect(html, contains('viewport-fit=cover'));
    // A startup image that points at a file nobody generated is a white launch
    // screen on that exact device, which is worse than no tag at all.
    final startup = RegExp(r'href="(/splash/[^"]+)"').allMatches(html).map((m) => m.group(1)!).toSet();
    expect(startup, isNotEmpty);
    for (final path in startup) {
      expect(File('web$path').existsSync(), isTrue, reason: 'launch image $path is missing');
    }
  });

  test('the service worker is the only one registered and it handles push', () {
    final sw = swFile.readAsStringSync();
    // Comments explain the bug, so the assertions read the code with comments
    // stripped — otherwise the explanation itself looks like the defect.
    final code = sw
        .replaceAll(RegExp(r'/\*[\s\S]*?\*/'), '')
        .replaceAll(RegExp(r'^\s*//.*$', multiLine: true), '');
    // Flutter's generated worker is a tombstone in current releases: it calls
    // self.registration.unregister() on activate, so importing it silently threw
    // this app's worker (and push with it) away. The worker stays self-contained.
    expect(code.contains('importScripts') && code.contains('flutter_service_worker.js'), isFalse,
        reason: "importing Flutter's tombstone worker unregisters this one");
    expect(code.contains('self.registration.unregister'), isFalse,
        reason: 'the worker must not unregister itself');
    expect(sw, contains("addEventListener('push'"));
    expect(sw, contains("addEventListener('notificationclick'"));
    expect(sw, contains('/api/notifications/ack'));
    // Flutter's bootstrap would register its own worker and fight for the scope.
    final html = indexFile.readAsStringSync();
    expect(html, contains("register('/sw.js'"));
    expect(html.contains('flutter_bootstrap.js'), isFalse,
        reason: 'the default bootstrap registers a second worker for the same scope');
    expect(bridgeFile.existsSync(), isTrue);
    // Offline start is the worker's other job: the shell must be precached and
    // navigations must fall back to it instead of a white page.
    expect(sw, contains('SHELL_CACHE'));
    expect(sw, contains('navigationResponse'));
    expect(sw, contains('assetResponse'));
    // A cached main.dart.js is yesterday's app; the entry scripts go to the
    // network first so a deploy is visible on the next load.
    expect(sw, contains('entryResponse'));
  });

  test('the link published next to the APK explains the iPhone install', () {
    final page = File('web/install/index.html');
    expect(page.existsSync(), isTrue, reason: 'web/install/index.html is missing');
    final html = page.readAsStringSync();
    // The four Safari steps, the iOS version floor for push, and the escape
    // hatch for a link opened inside Instagram/Telegram — where no share sheet
    // exists and «Add to Home Screen» is unreachable.
    expect(html, contains('Add to Home Screen'));
    expect(html, contains('16.4'));
    expect(html, contains('Instagram'));
    expect(html, contains('کپی لینک'));
    expect(html, contains("id=\"android\""), reason: 'Android additionally gets the APK path');
    expect(html, contains('apple-touch-icon'));
    // What gets *installed* is decided by the manifest: without it «Add to Home
    // Screen» on this page added the guide itself, with a screenshot for an icon.
    expect(html, contains('rel="manifest"'));
    expect(html, contains('manifest.webmanifest'));
    // And the one-tap path the office asked for: a button that opens Safari's
    // share sheet, which is where «Add to Home Screen» lives.
    expect(html, contains('navigator.share'));
    expect(html, contains('id="ios-add"'));
    // An icon added before this fix still has to land in the app, not the guide.
    expect(html, contains('location.replace('));
    // The manifest served *from the install path* declares the app as the thing
    // that gets installed: `start_url` and `id` are both the root, so the icon
    // is the application and not this guide.
    final manifest = File('web/install/manifest.webmanifest');
    expect(manifest.existsSync(), isTrue, reason: 'web/install/manifest.webmanifest is missing');
    final json = manifest.readAsStringSync();
    expect(json, contains('"start_url": "/"'));
    expect(json, contains('"scope": "/"'));
    expect(json, contains('"id": "/"'));
    expect(json, contains('/icons/icon-192.png'));
    // Before the sheet opens, the address is moved onto the app root — older
    // Safari ignores start_url and would otherwise save /install.
    expect(html, contains('history.replaceState'));
  });

  test('the install page gives Android its own way in', () {
    final html = File('web/install/index.html').readAsStringSync();
    // The direct download, at the stable address the server replaces in place.
    expect(html, contains('/downloads/pishkan-android-latest.apk'));
    expect(html, contains('دانلود مستقیم اپلیکیشن اندروید'));
    // …and the short "what now" steps, revealed after the download starts.
    expect(html, contains('id="android-after"'));
    expect(html, contains('Install unknown apps'));
    // Detection is by device, with a manual escape hatch; the iPhone steps must
    // not be shown to an Android phone.
    expect(html, contains("params.get('platform')"));
    expect(html, contains('data-platform="android"'));
    expect(html, contains('کاربر اندروید هستید؟'));
  });

  test('the bridge tells the app which in-app browser it is inside', () {
    final bridge = bridgeFile.readAsStringSync();
    expect(bridge, contains('inAppBrowser'));
    expect(bridge, contains('webview: inAppBrowser()'));
    // A browser that cannot be named must not be guessed at: SFSafariViewController
    // is indistinguishable from Safari, so the step wording covers it instead.
    expect(bridge, contains('اینستاگرام'));
  });

  test('an installed launch never caches API responses', () {
    final sw = swFile.readAsStringSync();
    // An installed launch must never answer an API call or a file download with the app shell.
    for (final prefix in const ['/api', '/uploads', '/downloads']) {
      expect(sw, contains(prefix), reason: 'a navigation to $prefix must not resolve to the app shell');
    }
  });
}
