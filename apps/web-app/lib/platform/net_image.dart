import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';

import '../core/api.dart';

/// Network image for the browser.
///
/// `CachedNetworkImage` sends its `httpHeaders` through the platform HTTP
/// client. On the web there is no such client — it falls back to
/// `Image.network`, which uses an `<img>` element, and an `<img>` element
/// cannot carry an `Authorization` header. Every gated picture (a document
/// thumbnail, a case photo, an uploaded avatar) would therefore render as a
/// broken image even though the customer is signed in.
///
/// So the bytes are fetched with the same Dio client the API uses, token and
/// all, and drawn with [Image.memory]. The cache is small, bounded and only
/// ever holds pictures for this session; it is cleared on sign-out.
final Map<String, Uint8List> _cache = <String, Uint8List>{};

/// Whether this widget may actually reach the network.
///
/// `flutter test` runs the real widget tree against a mocked HTTP client: a fetch
/// there either fails or leaves a connect-timeout timer behind, which fails the
/// test for a reason that has nothing to do with what it asserts. The shared test
/// bootstrap (`test/flutter_test_config.dart`) turns this off; the running app
/// never does.
bool netImageFetching = true;
const int _cacheLimit = 80;

void clearImageCache() {
  _cache.clear();
  imageCache.clear();
  imageCache.clearLiveImages();
}

class NetImage extends StatelessWidget {
  const NetImage({
    super.key,
    required this.url,
    this.fit = BoxFit.cover,
    this.width,
    this.height,
    this.placeholder,
    this.errorWidget,
  });

  final String url;
  final BoxFit fit;
  final double? width;
  final double? height;
  final WidgetBuilder? placeholder;
  final WidgetBuilder? errorWidget;

  @override
  Widget build(BuildContext context) {
    if (url.isEmpty) return errorWidget?.call(context) ?? const SizedBox.shrink();
    final absolute = ApiClient.instance.absolute(url);
    final cached = _cache[absolute];
    if (cached != null) return _image(cached);
    return FutureBuilder<Uint8List?>(
      future: _fetch(absolute),
      builder: (context, snapshot) {
        if (snapshot.connectionState == ConnectionState.done && snapshot.data != null) {
          return _image(snapshot.data!);
        }
        if (snapshot.hasError) return errorWidget?.call(context) ?? const SizedBox.shrink();
        return placeholder?.call(context) ?? _box(loading: true);
      },
    );
  }

  Widget _image(Uint8List bytes) => Image.memory(
        bytes,
        fit: fit,
        width: width,
        height: height,
        gaplessPlayback: true,
        filterQuality: FilterQuality.medium,
        errorBuilder: (context, _, _) => errorWidget?.call(context) ?? const SizedBox.shrink(),
      );

  Widget _box({bool loading = false}) => Container(
        width: width,
        height: height,
        color: const Color(0xFFEEF2F8),
        alignment: Alignment.center,
        child: loading ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : null,
      );

  Future<Uint8List?> _fetch(String absolute) async {
    if (!netImageFetching) return null;
    final headers = <String, String>{...ApiClient.instance.authHeaders(url)};
    try {
      final bytes = await ApiClient.instance.getBytes(absolute, headers: headers);
      if (bytes != null && bytes.isNotEmpty) {
        if (_cache.length >= _cacheLimit) _cache.remove(_cache.keys.first);
        _cache[absolute] = bytes;
        return bytes;
      }
    } on DioException {
      // Falls through to the widget's own error state.
    } catch (_) {}
    return null;
  }
}
