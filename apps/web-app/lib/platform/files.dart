import 'dart:typed_data';

import '../core/api.dart';
import 'web_bridge.dart';

/// Delivered results and attachments in the browser.
///
/// Android wrote the file to the cache directory and handed it to the system
/// viewer (`OpenFilex`). A browser has neither a writable cache directory nor an
/// "open with" bridge: the honest equivalent is to hand the bytes to the
/// browser, which either opens them in its own viewer (PDF, image) or saves
/// them through the download manager. The bytes still travel with the session
/// token, so a private document never becomes a public URL.

/// Fetch a server file and hand it to the browser.
Future<void> openServerFile(String path, {String name = 'pishkan-file'}) async {
  final bytes = await ApiClient.instance.getBytes(path);
  if (bytes == null || bytes.isEmpty) {
    throw ApiException('دریافت فایل انجام نشد. اتصال را بررسی و دوباره تلاش کنید.');
  }
  downloadBytes(bytes, _safeName(name));
}

/// Same fetch, explicit "save" wording for the delivered-documents action.
Future<void> saveServerFile(String path, {String name = 'pishkan-file'}) => openServerFile(path, name: name);

/// Strip anything a filesystem or header would choke on, and never allow a
/// traversal-looking name to reach the download attribute.
String _safeName(String raw) {
  final base = raw.split(RegExp(r'[/\\]')).last;
  final cleaned = base.replaceAll(RegExp(r'[\x00-\x1f\x7f"]'), '').trim();
  if (cleaned.isEmpty || cleaned == '.' || cleaned == '..') return 'pishkan-file';
  return cleaned.length > 120 ? cleaned.substring(cleaned.length - 120) : cleaned;
}

/// Save bytes the app already holds (a generated receipt, an export).
void saveBytes(Uint8List bytes, String name) => downloadBytes(bytes, _safeName(name));
