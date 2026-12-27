import 'dart:convert';
import 'dart:js_interop';
import 'dart:typed_data';

import 'web_bridge.dart';

/// Browser-side implementations. Every function here is a thin wrapper over
/// `window.PishkanBridge` (see `web/pishkan-bridge.js`); the JavaScript owns
/// the DOM, this file owns the Dart surface. Nothing in the app calls
/// `window` directly.

@JS('PishkanBridge.stateJson')
external JSString _stateJson();

@JS('PishkanBridge.requestNotificationPermission')
external JSPromise<JSString> _requestPermission();

@JS('PishkanBridge.subscribePush')
external JSPromise<JSString> _subscribePush(JSString vapidKey);

@JS('PishkanBridge.unsubscribePush')
external JSPromise<JSString> _unsubscribePush();

@JS('PishkanBridge.pushEndpoint')
external JSPromise<JSString> _pushEndpoint();

@JS('PishkanBridge.showNotification')
external JSPromise<JSString> _showNotification(JSString title, JSString body, JSString url, JSString tag);

@JS('PishkanBridge.setNotificationLinkHandler')
external void _setNotificationLinkHandler(JSFunction handler);

@JS('PishkanBridge.takeLaunchLink')
external JSString _takeLaunchLink();

@JS('PishkanBridge.downloadBytes')
external void _downloadBytes(JSString name, JSUint8Array bytes);

@JS('PishkanBridge.openUrl')
external void _openUrl(JSString url);

@JS('PishkanBridge.promptInstall')
external JSPromise<JSString> _promptInstall();

@JS('PishkanBridge.registerSessionToken')
external void _registerSessionToken(JSString token);

@JS('PishkanBridge.reload')
external void _reload();

@JS('PishkanBridge.applyUpdate')
external JSPromise<JSString> _applyUpdate();

Future<WebRuntime> readRuntimeState() async {
  try {
    final raw = _stateJson().toDart;
    final decoded = jsonDecode(raw);
    if (decoded is Map) return WebRuntime.fromJson(Map<String, dynamic>.from(decoded));
  } catch (_) {
    // A stripped or blocked bridge must not break the app: report the
    // conservative state (no standalone, no push) and carry on.
  }
  return const WebRuntime();
}

Future<String> requestNotificationPermission() async {
  try {
    return (await _requestPermission().toDart).toDart;
  } catch (_) {
    return 'unsupported';
  }
}

/// Returns `ok`, `denied`, `permission`, `unsupported`, `unavailable` or
/// `error:<message>`; the Dart caller turns it into a Persian sentence.
Future<String> subscribePush(String vapidPublicKey) async {
  try {
    return (await _subscribePush(vapidPublicKey.toJS).toDart).toDart;
  } catch (error) {
    return 'error:$error';
  }
}

Future<String> unsubscribePush() async {
  try {
    return (await _unsubscribePush().toDart).toDart;
  } catch (error) {
    return 'error:$error';
  }
}

Future<String> pushEndpoint() async {
  try {
    return (await _pushEndpoint().toDart).toDart;
  } catch (_) {
    return '';
  }
}

Future<bool> showWebNotification({required String title, required String body, String url = '/', String tag = ''}) async {
  try {
    return (await _showNotification(title.toJS, body.toJS, url.toJS, tag.toJS).toDart).toDart == 'shown';
  } catch (_) {
    return false;
  }
}

/// The service worker (or a cold start with `?link=`) hands tapped links here.
void listenForNotificationLinks(void Function(String link) onLink) {
  try {
    _setNotificationLinkHandler(((JSString link) {
      final value = link.toDart;
      if (value.isNotEmpty) onLink(value);
    }).toJS);
  } catch (_) {
    // Without the bridge there is nothing to listen to; in-app notices still work.
  }
}

String takeLaunchLink() {
  try {
    return _takeLaunchLink().toDart;
  } catch (_) {
    return '';
  }
}

/// Hand bytes to the browser's download manager (a document, an invoice PDF).
void downloadBytes(Uint8List bytes, String name) {
  try {
    _downloadBytes(name.toJS, bytes.toJS);
  } catch (_) {
    // Nothing to do; the caller's UI already reports the action.
  }
}

void openExternalUrl(String url) {
  try {
    _openUrl(url.toJS);
  } catch (_) {}
}

/// Android/Chrome: opens the real install sheet. iOS returns `manual`.
Future<String> promptInstall() async {
  try {
    return (await _promptInstall().toDart).toDart;
  } catch (_) {
    return 'manual';
  }
}

/// The service worker acks a delivered notice over the API, and it has no
/// cookie session — hand it the bearer token it needs. Called on every app
/// start and right after sign-in.
void registerSessionToken(String? token) {
  try {
    _registerSessionToken((token ?? '').toJS);
  } catch (_) {}
}

void reloadApp() {
  try {
    _reload();
  } catch (_) {}
}

/// Activate the waiting service worker and reload into the new build.
///
/// This is the PWA's whole update mechanism: the browser downloads a new build
/// in the background, the worker waits, and this hands it the cue. Resolves
/// `strongly` when the page is about to reload, so the UI can hold its spinner.
Future<void> applyServiceWorkerUpdate() async {
  try {
    await _applyUpdate().toDart;
  } catch (_) {
    reloadApp();
  }
}
