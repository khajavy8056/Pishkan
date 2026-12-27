import 'dart:typed_data';

/// One file the customer chose — held in memory instead of a path.
///
/// The Android app passes `File` around because every picker lands on disk.
/// A browser has no path it may read back: `<input type="file">` hands the page
/// a `File` object whose bytes are read once, and iOS Safari never exposes a
/// filesystem path at all. Keeping the bytes is therefore the portable shape,
/// and it is also what the upload API already accepts
/// (`MultipartFile.fromBytes`).
class PickedDocument {
  const PickedDocument({required this.name, required this.bytes, this.mime = ''});

  /// File name as the picker reported it (`IMG_0042.HEIC`, `scan.pdf`).
  final String name;
  final Uint8List bytes;

  /// Best-effort MIME type. Empty when the platform did not supply one; the
  /// server sniffs the real type from the bytes and rejects mismatches.
  final String mime;

  int get lengthInBytes => bytes.length;

  bool get isImage => mime.startsWith('image/') || RegExp(r'\.(jpe?g|png|webp|gif|heic|heif)$', caseSensitive: false).hasMatch(name);
}

/// Guard for the server's upload limit (the API rejects bigger files anyway;
/// refusing them here saves the customer a wasted upload on a mobile network).
const int kMaxDocumentBytes = 12 * 1024 * 1024;
