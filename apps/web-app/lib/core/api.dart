import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

import '../platform/picked_document.dart';
import 'bypass.dart';
import 'env.dart';
import 'session.dart';

class ApiException implements Exception {
  ApiException(this.message, {this.statusCode, this.code = ''});
  final String message;
  final int? statusCode;
  final String code;

  @override
  String toString() => message;
}

/// Thin typed layer over the existing backend. Every response follows the
/// `{ ok, data, meta, error }` envelope; this class unwraps it and turns
/// failures into [ApiException] with a Persian, user-facing message.
class ApiClient {
  ApiClient._();
  static final ApiClient instance = ApiClient._();

  Dio? _dio;
  String _dioBase = '';

  Dio get _client {
    final base = SessionStore.instance.serverUrl;
    if (_dio == null || _dioBase != base) {
      _dio?.close(force: true);
      _dioBase = base;
      _dio = Dio(BaseOptions(
        baseUrl: base,
        connectTimeout: const Duration(seconds: 15),
        receiveTimeout: const Duration(seconds: 30),
        sendTimeout: const Duration(seconds: 60),
        validateStatus: (code) => code != null && code < 600,
      ));
      _dio!.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) {
        final token = SessionStore.instance.token;
        if (token != null && token.isNotEmpty && sameServerOrigin(SessionStore.instance.serverUrl, options.uri.toString())) {
          options.headers['Authorization'] = 'Bearer $token';
        }
        // The maintenance bypass travels as the same cookie the web gate
        // understands — the gate cannot tell a handset from a browser.
        final bypass = maintenanceBypassCookie();
        if (bypass != null && sameServerOrigin(SessionStore.instance.serverUrl, options.uri.toString())) {
          options.headers['Cookie'] = bypass;
        }
        options.headers['X-Pishkan-Client'] = 'web-pwa';
        handler.next(options);
      }));
    }
    return _dio!;
  }

  /// The cached client is bound to one base URL. A draft saved to secure
  /// storage while this instance was still using another server would otherwise
  /// be sent to the *old* address (the client is only rebuilt when a public
  /// request reads `_client` after the switch, and downloads/streams can slip
  /// in before that).
  void forgetServer() {
    _dio?.close(force: true);
    _dio = null;
    _dioBase = '';
  }

  Map<String, String> authHeaders(String url) {
    final headers = <String, String>{};
    if (!sameServerOrigin(SessionStore.instance.serverUrl, absolute(url))) return const {};
    final token = SessionStore.instance.token;
    if (token != null && token.isNotEmpty) headers['Authorization'] = 'Bearer $token';
    // Gated assets (catalogue images, banners) need the same bypass cookie
    // as the API calls while maintenance is armed.
    final bypass = maintenanceBypassCookie();
    if (bypass != null) headers['Cookie'] = bypass;
    return headers;
  }

  /// Resolve a server-relative path (`/api/files/x?v=preview`) to a URL.
  String absolute(String path) {
    if (path.isEmpty) return path;
    if (path.startsWith('http://') || path.startsWith('https://')) return path;
    final base = SessionStore.instance.serverUrl;
    return path.startsWith('/') ? '$base$path' : '$base/$path';
  }

  Future<dynamic> getData(String path, {Map<String, dynamic>? query}) async {
    final response = await _send(() => _client.get(path, queryParameters: query));
    return response['data'];
  }

  Future<Map<String, dynamic>> getEnvelope(String path, {Map<String, dynamic>? query}) async {
    return _send(() => _client.get(path, queryParameters: query));
  }

  Future<dynamic> postData(String path, {Map<String, dynamic>? body, Map<String, dynamic>? query, Map<String, String>? headers}) async {
    final response = await _send(() => _client.post(path, data: body ?? {}, queryParameters: query, options: Options(headers: headers)));
    return response['data'];
  }

  Future<dynamic> patchData(String path, {Map<String, dynamic>? body}) async {
    final response = await _send(() => _client.patch(path, data: body ?? {}));
    return response['data'];
  }

  Future<dynamic> putData(String path, {Map<String, dynamic>? body}) async {
    final response = await _send(() => _client.put(path, data: body ?? {}));
    return response['data'];
  }

  Future<void> deleteData(String path) async {
    await _send(() => _client.delete(path));
  }

  /// DELETE that keeps the payload: several endpoints answer with the new
  /// state (clearing an avatar returns the avatar it fell back to).
  Future<dynamic> deletePayload(String path) async {
    final response = await _send(() => _client.delete(path));
    return response['data'];
  }

  /// Upload one picked file to the central secure file store. Returns the file
  /// row. The bytes are sent from memory because a browser cannot hand the app
  /// a readable path (iOS Safari never does).
  Future<Map<String, dynamic>> uploadFile(PickedDocument file, {String purpose = 'document', bool documentQuality = false}) async {
    if (file.lengthInBytes == 0) throw ApiException('فایل انتخاب‌شده خالی است.');
    if (file.lengthInBytes > kMaxDocumentBytes) throw ApiException('حجم فایل بیش از حد مجاز (۱۲ مگابایت) است.');
    final form = FormData.fromMap({
      'file': MultipartFile.fromBytes(file.bytes, filename: file.name.isEmpty ? 'upload' : file.name, contentType: file.mime.isEmpty ? null : DioMediaType.parse(file.mime)),
    });
    final response = await _send(() => _client.post('/api/files/upload', data: form, queryParameters: {'purpose': purpose, if (documentQuality) 'documentQuality': 'true'}));
    final data = response['data'];
    if (data is Map) return Map<String, dynamic>.from(data);
    throw ApiException('پاسخ نامعتبر هنگام بارگذاری فایل');
  }

  /// Upload bytes the app already has in memory (a cropped avatar, a picked
  /// gallery image) without writing a cache file first.
  Future<Map<String, dynamic>> uploadBytes(Uint8List bytes, String filename, {String purpose = 'document'}) async {
    final form = FormData.fromMap({
      'file': MultipartFile.fromBytes(bytes, filename: filename),
    });
    final response = await _send(() => _client.post('/api/files/upload',
        data: form, queryParameters: {'purpose': purpose}));
    final data = response['data'];
    if (data is Map) return Map<String, dynamic>.from(data);
    throw ApiException('پاسخ نامعتبر هنگام بارگذاری فایل');
  }

  /// One server file as bytes.
  ///
  /// Used by the browser side for "open the attachment" and for gated images:
  /// an `<img>` element cannot send the bearer token, a fetch can.
  Future<Uint8List?> getBytes(String path, {Map<String, String>? headers, CancelToken? cancelToken}) async {
    try {
      final response = await _client.get<List<int>>(
        path,
        options: Options(responseType: ResponseType.bytes, headers: headers, validateStatus: (code) => code != null && code < 600),
        cancelToken: cancelToken,
      );
      if ((response.statusCode ?? 500) >= 400) return null;
      final data = response.data;
      return data == null ? null : Uint8List.fromList(data);
    } on DioException {
      return null;
    }
  }

  Future<bool> ping(String baseUrl) async {
    try {
      final dio = Dio(BaseOptions(connectTimeout: const Duration(seconds: 8), receiveTimeout: const Duration(seconds: 8)));
      final response = await dio.get('$baseUrl/api/health');
      final data = response.data;
      return response.statusCode == 200 && data is Map && data['ok'] == true && data['status'] == 'ok' && data['database'] is Map;
    } catch (_) {
      return false;
    }
  }

  Future<Map<String, dynamic>> _send(Future<Response<dynamic>> Function() run) async {
    if (!SessionStore.instance.hasServer) {
      throw ApiException('آدرس سرور تنظیم نشده است.');
    }
    Response<dynamic> response;
    try {
      response = await run();
    } on DioException catch (error) {
      throw _dioToApi(error);
    }
    final status = response.statusCode ?? 0;
    final body = response.data;
    if (status == 401) {
      if (SessionStore.instance.isSignedIn) {
        await SessionStore.instance.signOut();
      }
      throw ApiException('نشست شما پایان یافته است. لطفاً دوباره وارد شوید.', statusCode: 401, code: 'UNAUTHORIZED');
    }
    if (body is Map && body['ok'] == true) {
      return Map<String, dynamic>.from(body);
    }
    String message = 'خطایی در ارتباط با سرور رخ داد.';
    String code = '';
    if (body is Map && body['error'] is Map) {
      final error = Map<String, dynamic>.from(body['error'] as Map);
      message = (error['message'] ?? message).toString();
      code = (error['code'] ?? '').toString();
    } else if (status >= 500) {
      message = 'سرور موقتاً در دسترس نیست. لطفاً کمی بعد تلاش کنید.';
    }
    if (kDebugMode) debugPrint('API $status $code $message');
    throw ApiException(message, statusCode: status, code: code);
  }

  ApiException _dioToApi(DioException error) {
    switch (error.type) {
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.receiveTimeout:
      case DioExceptionType.sendTimeout:
        return ApiException('ارتباط با سرور طولانی شد. اتصال اینترنت یا Wi‑Fi دفتر را بررسی کنید.');
      case DioExceptionType.connectionError:
        return ApiException('اتصال به سرور ممکن نیست. اگر سامانه روی کامپیوتر دفتر است، مطمئن شوید گوشی به همان Wi‑Fi وصل است.');
      default:
        final data = error.response?.data;
        if (data is Map && data['error'] is Map) {
          final err = Map<String, dynamic>.from(data['error'] as Map);
          return ApiException((err['message'] ?? 'خطا در ارتباط با سرور').toString(), statusCode: error.response?.statusCode, code: (err['code'] ?? '').toString());
        }
        return ApiException('خطا در ارتباط با سرور. لطفاً دوباره تلاش کنید.');
    }
  }
}
