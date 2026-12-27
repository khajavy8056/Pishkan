import 'dart:typed_data';

import 'web_bridge.dart';

/// Non-browser fallback (VM, `flutter test`, a build for an unsupported
/// platform). Every capability answers "not available", which is the same
/// answer a browser without support gives — so the UI's fallbacks are the ones
/// that get exercised.

Future<WebRuntime> readRuntimeState() async => const WebRuntime();

Future<String> requestNotificationPermission() async => 'unsupported';

Future<String> subscribePush(String vapidPublicKey) async => 'unsupported';

Future<String> unsubscribePush() async => 'ok';

Future<String> pushEndpoint() async => '';

Future<bool> showWebNotification({required String title, required String body, String url = '/', String tag = ''}) async => false;

void listenForNotificationLinks(void Function(String link) onLink) {}

String takeLaunchLink() => '';

void downloadBytes(Uint8List bytes, String name) {}

void openExternalUrl(String url) {}

Future<String> promptInstall() async => 'manual';

void registerSessionToken(String? token) {}

void reloadApp() {}

Future<void> applyServiceWorkerUpdate() async {}
