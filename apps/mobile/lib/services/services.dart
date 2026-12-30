import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:device_info_plus/device_info_plus.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/api.dart';
import '../core/cache.dart';
import '../core/format.dart';
import '../core/referral.dart';
import '../core/session.dart';
import '../models/models.dart';
import 'experts.dart';
import 'push.dart';

final api = ApiClient.instance;
final session = SessionStore.instance;

/// ---------- App surface (banners / config / device stats feed) ----------

Future<AppConfig?> fetchAppConfig({bool allowCache = true}) async {
  try {
    final data = await api.getData('/api/app/config');
    await JsonCache.put('app-config', data);
    return AppConfig.fromJson(asMap(data));
  } catch (_) {
    if (!allowCache) rethrow;
    final cached = await JsonCache.get('app-config');
    return cached == null ? null : AppConfig.fromJson(asMap(cached.value));
  }
}

/// Same public achievement counters and manager-editable labels as the site.
/// Cache only public statistics, never the customer-specific catalog in bootstrap.
Future<Map<String, dynamic>> fetchPublicAchievements() async {
  try {
    final data = asMap(await api.getData('/api/public/bootstrap'));
    final settings = asMap(data['settings']);
    final result = <String, dynamic>{
      'stats': asMap(data['stats']),
      'show': settings['landing.show_stats'],
      'customersText': settings['landing.stat_customers'],
      'customersLabel': settings['landing.stat_customers_label'],
      'hours': settings['office.working_hours'],
    };
    await JsonCache.put('public-achievements', result);
    return result;
  } catch (_) {
    final cached = await JsonCache.get('public-achievements');
    return cached == null ? <String, dynamic>{} : asMap(cached.value);
  }
}

/// Home-screen banners, newest office order.
///
/// Shaped like the catalogue fetches: a successful call refreshes the cache so
/// the next cold start has something to paint before the network answers, and
/// a failed call falls back to the last good list. That fallback is what keeps
/// the home screen from losing its top third when the office PC is briefly
/// unreachable.
Future<List<AppBanner>> fetchBanners() async {
  try {
    final data = await api.getData('/api/app/banners');
    await JsonCache.put('banners', data);
    return asMapList(asMap(data)['banners']).map(AppBanner.fromJson).toList();
  } catch (_) {
    final cached = await JsonCache.get('banners');
    if (cached == null) return const [];
    return asMapList(asMap(cached.value)['banners']).map(AppBanner.fromJson).toList();
  }
}

/// Public deadline services are content, not app code. The newest list is fetched
/// on home-screen load; cached public content is only a network-failure fallback.
Future<List<TimedService>> fetchTimedServices() async {
  try {
    final data = await api.getData('/api/public/timed-services', query: {'audience': 'app'});
    await JsonCache.put('timed-services', data);
    return asMapList(data).map(TimedService.fromJson).toList();
  } catch (_) {
    final cached = await JsonCache.get('timed-services');
    return cached == null ? const [] : asMapList(cached.value).map(TimedService.fromJson).toList();
  }
}

/// Register this install for the admin usage statistics. Fire-and-forget:
/// any failure is invisible to the customer.
Future<void> registerDevice() async {
  if (!session.hasServer) return;
  try {
    final info = await PackageInfo.fromPlatform();
    String model = '';
    try {
      final android = await DeviceInfoPlugin().androidInfo;
      model = '${android.manufacturer} ${android.model}'.trim();
    } catch (_) {}
    await api.postData('/api/app/device', body: {
      'deviceId': session.deviceId ?? '',
      'platform': 'android',
      'appVersion': info.version,
      'appBuild': info.buildNumber,
      'deviceModel': model,
    });
  } catch (_) {
    // Statistics must never break the app.
  }
}

/// ---------- Customer auth (phone number + six-digit OTP only) ----------

Future<Map<String, dynamic>> _finishAuth(dynamic data) async {
  final map = asMap(data);
  final token = asStr(map['token']);
  final user = asMap(map['user']);
  if (token.isEmpty || user.isEmpty) {
    throw ApiException('پاسخ ورود ناقص بود. دوباره تلاش کنید.');
  }
  // The API identifies the account type with `kind` ('customer' vs staff
  // kinds); the auth payload has no `role` field. Reading the missing field
  // once made this guard reject every real customer.
  final accountKind = asStr(user['kind']);
  if (accountKind != 'customer') {
    throw ApiException('این اپ برای مشتریان است. همکاران و مدیران لطفاً از پنل وب استفاده کنند.');
  }
  await session.signIn(token: token, user: user);
  // Device statistics are nonessential and must not delay sign-in.
  unawaited(registerDevice());
  return user;
}

class OtpRequestResult {
  const OtpRequestResult({required this.codeLength, required this.resendIn, required this.sent, this.expiresIn = 120, this.debugCode = '', this.channel = 'sms', this.flow = 'login'});
  final int codeLength;
  final int resendIn;
  final int expiresIn;
  final bool sent;
  final String debugCode;
  final String channel;
  final String flow;
}

Future<OtpRequestResult> requestOtp(String mobile, {String purpose = 'login', String channel = 'sms'}) async {
  // A provider can answer sent:false while returning a development-only debug
  // code. Keep that local flow usable, but never put a customer into a screen
  // for which neither an SMS nor a debug code exists.
  final data = asMap(await api.postData('/api/auth/otp/request', body: {'mobile': mobile, 'kind': 'customer', 'purpose': purpose, 'channel': channel}));
  final sent = asBool(data['sent']);
  final debugCode = asStr(data['debugCode']);
  if (!sent && debugCode.isEmpty) {
    final reason = asStr(data['error']);
    throw ApiException(reason.isNotEmpty ? reason : 'ارسال کد انجام نشد؛ دوباره تلاش کنید یا با دفتر تماس بگیرید.');
  }
  return OtpRequestResult(
    codeLength: 6,
    resendIn: int.tryParse('${data['resendIn']}') ?? 60,
    expiresIn: int.tryParse('${data['expiresIn']}') ?? 120,
    sent: sent,
    debugCode: debugCode,
    channel: asStr(data['channel']).isEmpty ? channel : asStr(data['channel']),
    flow: asStr(data['flow']).isEmpty ? 'login' : asStr(data['flow']),
  );
}

Future<String> verifyOtpRegistration(String mobile, String code) async {
  final data = asMap(await api.postData('/api/auth/otp/registration/verify', body: {'mobile': mobile, 'code': code}));
  final token = asStr(data['registrationToken']);
  if (token.isEmpty) throw ApiException('تأیید شماره کامل نشد؛ دوباره کد ثبت‌نام درخواست کنید.');
  return token;
}

/// Returns true when registration created an active account and signed the
/// customer in. A false result is the explicit office-approval branch.
Future<bool> completeOtpRegistration({
  required String registrationToken,
  String fullName = '',
  String nationalId = '',
  String email = '',
  String referralCode = '',
}) async {
  final data = await api.postData('/api/auth/otp/registration/complete', body: {
    'registrationToken': registrationToken,
    if (fullName.trim().isNotEmpty) 'fullName': fullName.trim(),
    if (nationalId.trim().isNotEmpty) 'nationalId': enDigits(nationalId.trim()),
    if (email.trim().isNotEmpty) 'email': email.trim(),
    if (referralCode.trim().isNotEmpty) 'referralCode': referralCode.trim(),
  });
  final map = asMap(data);
  if (asBool(map['requiresApproval'])) return false;
  await _finishAuth(data);
  return true;
}

/// Verify the one customer OTP entrance; the server determines login vs signup.
Future<Map<String, dynamic>> verifyCustomerOtp(String mobile, String code) async {
  final result = asMap(await api.postData('/api/auth/otp/customer/verify', body: {'mobile': mobile, 'code': code}));
  final flow = asStr(result['flow']);
  if (flow == 'register') {
    final token = asStr(result['registrationToken']);
    if (token.isEmpty) throw ApiException('تأیید شماره کامل نشد؛ دوباره کد درخواست کنید.');
    final signedIn = await completeOtpRegistration(registrationToken: token);
    return {'flow': 'register', 'requiresApproval': !signedIn};
  }
  if (asBool(result['requiresApproval'])) return {'flow': 'login', 'requiresApproval': true};
  await ReferralStore.clear();
  await _finishAuth(result);
  return {'flow': 'login', 'requiresApproval': false};
}

Future<void> applyReferralCode(String referralCode) async {
  final code = referralCode.trim();
  if (!ReferralStore.matchesServer(code)) throw ApiException('این دعوت متعلق به سرور دیگری است. آدرس دفتر را بررسی کنید.');
  await api.postData('/api/referrals/apply', body: {'referralCode': code});
  await ReferralStore.clear();
}

Future<Map<String, dynamic>> fetchMe() async {
  final data = await api.getData('/api/auth/me');
  final user = asMap(data);
  if (user.isNotEmpty) await session.updateUser(user);
  return user;
}

/* -------------------------------- assistant ------------------------------- */

/// Assistant availability and the onboarding copy the office configured.
Future<Map<String, dynamic>> fetchAssistantInfo() async {
  return asMap(await api.getData('/api/assistant/info'));
}

/// Ask the assistant. The server decides what a customer may know: answers come
/// from the catalogue and from this customer's own cases, never from others.
///
/// `action` is normally `'message'`; the draft lifecycle can also be driven
/// through the same endpoint (`'preview'`, `'confirm'`, `'cancel'`), which the
/// dedicated helpers below use so both clients share one contract.
Future<Map<String, dynamic>> askAssistant(
  String message, {
  List<Map<String, dynamic>> history = const [],
  String action = 'message',
  String draftId = '',
  Map<String, dynamic>? context,
  String conversationId = '',
}) async {
  // The device key is what the server remembers a guest conversation by when
  // the app has no stored conversation id yet (first launch, reinstall).
  final deviceId = session.deviceId ?? '';
  final data = await api.postData('/api/assistant/chat', body: {
    'message': message,
    'history': history.take(12).toList(),
    'action': action,
    if (draftId.isNotEmpty) 'draftId': draftId,
    if (conversationId.isNotEmpty) 'conversationId': conversationId,
    if (deviceId.isNotEmpty) 'deviceId': deviceId,
    if (context != null && context.isNotEmpty) 'context': context,
  });
  return asMap(data);
}

/// The conversation key kept in preferences so the server remembers the last
/// service discussed even after the app restarts. Best-effort: a missing
/// preferences store simply means no cross-session memory.
Future<String> assistantConversationId() async {
  try {
    final prefs = await SharedPreferences.getInstance();
    final existing = prefs.getString('pishkan.assistant.conversation') ?? '';
    if (existing.isNotEmpty) return existing;
    final fresh = 'android-${DateTime.now().microsecondsSinceEpoch.toRadixString(36)}';
    await prefs.setString('pishkan.assistant.conversation', fresh);
    return fresh;
  } catch (_) {
    return '';
  }
}

/* ---------------------------- assistant draft ----------------------------- */
/* Every call below is customer-only on the server. A guest who taps «شروع
   درخواست» is routed to login first, exactly like the website. */

Future<Map<String, dynamic>?> fetchAssistantDraft() async {
  final data = await api.getData('/api/assistant/draft');
  final map = asMap(data);
  return map['draft'] is Map ? asMap(map['draft']) : null;
}

/// Begin a guided request for one published service. This creates a *draft*,
/// never a request: the real submission happens only in `confirmAssistantDraft`.
Future<Map<String, dynamic>> startAssistantDraft(String serviceSlug, {bool useProfile = false}) async {
  final data = await api.postData('/api/assistant/draft', body: {'serviceSlug': serviceSlug, 'useProfile': useProfile});
  return asMap(data);
}

Future<Map<String, dynamic>> updateAssistantDraftField(String key, String value) async {
  final data = await api.patchData('/api/assistant/draft', body: {'key': key, 'value': value});
  return asMap(data);
}

Future<Map<String, dynamic>> attachAssistantDraftFile(String requirementKey, String fileId) async {
  final data = await api.postData('/api/assistant/draft/documents', body: {'requirementKey': requirementKey, 'fileId': fileId});
  return asMap(data);
}

Future<Map<String, dynamic>> attachAssistantDraftProfileDocument(String requirementKey, String customerDocumentId) async {
  final data = await api.postData('/api/assistant/draft/documents', body: {
    'requirementKey': requirementKey,
    'customerDocumentId': customerDocumentId,
  });
  return asMap(data);
}

/// Refresh the preview. The server moves the draft to `awaiting_confirmation`
/// only when every required field and document is satisfied; otherwise it
/// reports exactly what is still missing.
Future<Map<String, dynamic>> previewAssistantDraft() async {
  final data = await api.postData('/api/assistant/draft/preview', body: const <String, dynamic>{});
  return asMap(data);
}

/// The only path that creates a real request. `confirm: true` is required by
/// the server *in addition to* the stored `awaiting_confirmation` stage.
Future<Map<String, dynamic>> confirmAssistantDraft() async {
  final data = await api.postData('/api/assistant/draft/confirm', body: {'confirm': true});
  return asMap(data);
}

Future<Map<String, dynamic>> cancelAssistantDraft() async {
  final data = await api.postData('/api/assistant/draft/cancel', body: const <String, dynamic>{});
  return asMap(data);
}

/* --------------------------------- avatars -------------------------------- */

/// The picker catalogue plus the current choice.
Future<Map<String, dynamic>> fetchAvatarCatalogue() async {
  return asMap(await api.getData('/api/customers/me/avatar'));
}

/// Persist a preset choice server-side (survives reinstall and other devices).
Future<Map<String, dynamic>> chooseAvatarPreset(int preset, {String gender = ''}) async {
  // The picker has three tabs — `female`, `male` and `unspecified` for "show
  // both". The server accepts `'male' | 'female' | ''` and rejects anything
  // else, so passing the third tab's own name through made every pick from the
  // "همه" tab fail with «داده‌های ارسالی معتبر نیست» — a 400 that never
  // mentioned which field was wrong. The tab is a *view filter*, not a gender;
  // it maps to "no opinion", which the wire format spells as empty.
  final wire = gender == 'unspecified' ? '' : gender;
  final data = await api.putData('/api/customers/me/avatar/preset', body: {
    'preset': preset,
    if (wire.isNotEmpty) 'gender': wire,
  });
  await fetchMe().catchError((_) => <String, dynamic>{});
  return asMap(data);
}

/// Use an uploaded image as the face; `fileId` comes from the upload endpoint.
Future<Map<String, dynamic>> setAvatarPhoto(String fileId) async {
  final data = await api.putData('/api/customers/me/avatar/photo', body: {'fileId': fileId});
  await fetchMe().catchError((_) => <String, dynamic>{});
  return asMap(data);
}

/// Drop the photo and fall back to the preset. The server answers with the
/// new avatar state, which is what the picker redraws from.
Future<Map<String, dynamic>> clearAvatarPhoto() async {
  final data = await api.deletePayload('/api/customers/me/avatar/photo');
  await fetchMe().catchError((_) => <String, dynamic>{});
  return asMap(data);
}

Future<void> logoutServer() async {
  // Retire this phone for this account *before* the session is gone: the call
  // needs the auth header, and a shared phone that keeps receiving the previous
  // customer's case updates after they signed out is a privacy failure, not
  // just a nuisance.
  try {
    await PushService.unregisterFromServer();
  } catch (_) {}
  try {
    await api.postData('/api/auth/logout');
  } catch (_) {}
  // The next person on this phone must never see this customer's cached
  // requests/notifications, even for a split second.
  final uid = session.userId;
  if (uid.isNotEmpty) {
    try {
      await JsonCache.removeByPrefix('my-requests:$uid');
      await JsonCache.removeByPrefix('notifications:$uid');
      await JsonCache.removeByPrefix('services:');
    } catch (_) {}
  }
  // The experts-online notice goes quiet with the session; the private copy
  // of the token is wiped too, so the next person on this phone starts clean.
  try {
    await ExpertsOnlineService.clearSession();
  } catch (_) {}
  await session.signOut();
}

/// ---------- Catalog (cached for weak connections) ----------

Future<List<ServiceCategory>> fetchCategories() async {
  try {
    final data = await api.getData('/api/public/categories');
    await JsonCache.put('categories', data);
    return asMapList(data).map(ServiceCategory.fromJson).toList();
  } catch (_) {
    final cached = await JsonCache.get('categories');
    if (cached == null) rethrow;
    return asMapList(cached.value).map(ServiceCategory.fromJson).toList();
  }
}

Future<List<CatalogService>> fetchServices({String category = '', String search = ''}) async {
  // Catalog responses can include a customer's private custom services.
  // Never reuse one customer's cached list for another account.
  final cacheKey = 'services:${session.userId}:$category:-';
  try {
    // The server caps each page at 100. Load every page rather than silently
    // hiding services beyond the first page; cache only a complete response.
    final all = <Map<String, dynamic>>[];
    var page = 1;
    while (true) {
      final query = <String, dynamic>{'page': page, 'pageSize': 100};
      if (category.isNotEmpty) query['category'] = category;
      if (search.isNotEmpty) query['q'] = search;
      final envelope = await api.getEnvelope('/api/public/services', query: query);
      final items = asMapList(envelope['data']);
      all.addAll(items);
      final total = asNum(asMap(envelope['meta'])['total']).toInt();
      if (items.isEmpty || all.length >= total || items.length < 100) break;
      page++;
    }
    if (search.isEmpty) await JsonCache.put(cacheKey, all);
    return all.map(CatalogService.fromJson).toList();
  } catch (_) {
    if (search.isNotEmpty) rethrow;
    final cached = await JsonCache.get(cacheKey);
    if (cached == null) rethrow;
    return parseList(cached.value, CatalogService.fromJson).items;
  }
}

Future<CatalogService> fetchServiceDetail(String slug) async {
  try {
    final data = await api.getData('/api/public/services/$slug');
    final record = asMap(data);
    // Private custom offers must never survive sign-out in the public cache.
    if (!asBool(record['isCustom'])) await JsonCache.put('service:$slug', data);
    return CatalogService.fromJson(record);
  } on ApiException catch (error) {
    // Never resurrect a deleted or unauthorized service from stale cache.
    if (error.statusCode == 401 || error.statusCode == 403 || error.statusCode == 404) rethrow;
    final cached = await JsonCache.get('service:$slug');
    if (cached == null) rethrow;
    return CatalogService.fromJson(asMap(cached.value));
  }
}

/// «خبرم کن»: keep a customer's interest in a closed deadline so the next
/// window can announce itself with an in-app push. Server-side, one row per
/// (service, customer) — repeating the call is a no-op, not a duplicate.
Future<bool> watchTimedService(String serviceId) async {
  final data = await api.postData('/api/public/timed-services/$serviceId/watch');
  return asBool(asMap(data)['watching']);
}

Future<bool> unwatchTimedService(String serviceId) async {
  final data = await api.deletePayload('/api/public/timed-services/$serviceId/watch');
  return asBool(asMap(data)['watching']);
}

/// Server is the source of truth for the final payable amount.
Future<Map<String, dynamic>> fetchQuote(String serviceId, {String priority = 'normal', String discountCode = ''}) async {
  final data = await api.postData('/api/requests/quote', body: {
    'serviceId': serviceId,
    'priority': priority,
    if (discountCode.isNotEmpty) 'discountCode': discountCode,
  });
  return asMap(data);
}

/// ---------- Requests ----------

/// Instant-display cache for the first page of the customer's own requests:
/// tabs paint immediately (even offline) and silently refresh after. Only
/// lists are cached — every action (pay, upload, cancel) still hits the API.
String _myRequestsCacheKey(String workBucket) => 'my-requests:${session.userId}:${workBucket.isEmpty ? '-' : workBucket}';

Future<ParsedList<ServiceRequestSummary>> fetchMyRequests({int page = 1, String workBucket = ''}) async {
  final query = <String, dynamic>{'page': page, 'pageSize': 20};
  if (workBucket.isNotEmpty) query['bucket'] = workBucket;
  final envelope = await api.getEnvelope('/api/requests', query: query);
  final data = envelope['data'];
  if (page == 1 && session.isSignedIn) {
    try {
      await JsonCache.put(_myRequestsCacheKey(workBucket), data);
    } catch (_) {}
  }
  final parsed = parseList(data, ServiceRequestSummary.fromJson);
  final total = asNum(asMap(envelope['meta'])['total']).toInt();
  return ParsedList(parsed.items, total);
}

/// Last good first page of my requests (this device, this user) or null.
Future<ParsedList<ServiceRequestSummary>?> cachedMyRequests({String workBucket = ''}) async {
  if (!session.isSignedIn) return null;
  try {
    final cached = await JsonCache.get(_myRequestsCacheKey(workBucket));
    if (cached == null) return null;
    return parseList(cached.value, ServiceRequestSummary.fromJson);
  } catch (_) {
    return null;
  }
}

Future<RequestDetail> fetchRequestDetail(String id) async {
  final data = await api.getData('/api/requests/$id');
  return RequestDetail.fromJson(asMap(data));
}

Future<List<Map<String, dynamic>>> fetchPendingRequestVerificationCodes() async {
  final data = await api.getData('/api/requests/verification-code/pending');
  return asMapList(data);
}

Future<void> submitRequestVerificationCode(String requestId, String challengeId, String code) async {
  await api.postData('/api/requests/${Uri.encodeComponent(requestId)}/verification-code/${Uri.encodeComponent(challengeId)}/submit', body: {
    'code': code,
    'consent': true,
  });
}

Future<Map<String, dynamic>> createRequest({
  required String serviceId,
  required Map<String, dynamic> formData,
  required String paymentMethod,
  required String priority,
  String discountCode = '',
  required List<Map<String, dynamic>> documentIds,
  required String idempotencyKey,
}) async {
  final data = await api.postData('/api/requests', body: {
    'serviceId': serviceId,
    'formData': formData,
    'paymentMethod': paymentMethod,
    'priority': priority,
    if (discountCode.isNotEmpty) 'discountCode': discountCode,
    'documentIds': documentIds,
  }, headers: {'Idempotency-Key': idempotencyKey});
  return asMap(data);
}

Future<void> addRequestDocument(String requestId, {required String fileId, required String title, String requirementKey = ''}) async {
  await api.postData('/api/requests/$requestId/documents', body: {
    'fileId': fileId,
    'title': title,
    if (requirementKey.isNotEmpty) 'requirementKey': requirementKey,
  });
}

/// Attach an existing verified profile document to a request (customer
/// confirms explicitly; the profile copy stays untouched).
Future<void> reuseProfileDocument(String requestId, {required String customerDocumentId, String requirementKey = ''}) async {
  await api.postData('/api/requests/$requestId/documents', body: {
    'customerDocumentId': customerDocumentId,
    'confirmReuse': true,
    if (requirementKey.isNotEmpty) 'requirementKey': requirementKey,
  });
}

Future<void> cancelRequest(String requestId, String reason) async {
  await api.postData('/api/requests/$requestId/cancel', body: {'reason': reason});
}

Future<String> uploadOne(File file, {bool documentQuality = false}) async {
  final result = await api.uploadFile(file, documentQuality: documentQuality);
  return asStr(result['id']);
}

/// Upload an image held in memory (avatar selection) and return its file id.
Future<String> uploadImageBytes(List<int> bytes, String filename, {String purpose = 'avatar'}) async {
  final result = await api.uploadBytes(Uint8List.fromList(bytes), filename, purpose: purpose);
  return asStr(result['id']);
}

/// ---------- Money: invoices, payments, wallet ----------

Future<List<Map<String, dynamic>>> fetchMyInvoices() async {
  final envelope = await api.getEnvelope('/api/accounting/my/invoices', query: {'pageSize': 50});
  return asMapList(envelope['data']);
}

Future<List<Map<String, dynamic>>> fetchMyPayments() async {
  final envelope = await api.getEnvelope('/api/accounting/my/payments', query: {'pageSize': 50});
  return asMapList(envelope['data']);
}

/// Verify the callback result against the authenticated customer's own payment row.
Future<Map<String, dynamic>> fetchPaymentStatus(String paymentId) async {
  return asMap(await api.getData('/api/accounting/my/payments/$paymentId'));
}

/// Start an invoice payment and identify this app for the verified return deep link.
Future<Map<String, dynamic>> payInvoiceOnline(String invoiceId, {String? provider}) async {
  final data = await api.postData('/api/accounting/my/invoices/$invoiceId/pay', body: {
    'clientPlatform': 'android', if (provider != null) 'provider': provider,
  });
  return asMap(data);
}

Future<void> payInvoiceWithWallet(String invoiceId) async {
  await api.postData('/api/wallet/my/invoices/$invoiceId/pay');
}

Future<Map<String, dynamic>> fetchWallet() async {
  return asMap(await api.getData('/api/wallet/my'));
}

Future<List<Map<String, dynamic>>> fetchWalletTransactions({int page = 1}) async {
  final data = await api.getData('/api/wallet/my/transactions', query: {'page': page, 'pageSize': 30});
  return asMapList(data);
}

Future<Map<String, dynamic>> topupWallet(num amountRials, {String? provider}) async {
  final data = await api.postData('/api/wallet/my/topup', body: {
    'amount': amountRials, 'clientPlatform': 'android', if (provider != null) 'provider': provider,
  });
  return asMap(data);
}

/// ---------- Notifications / support / chat ----------

/// The customer notification centre lives under /customers/me (same feed
/// the web bell reads): data = items[], meta.unread = unread count.
String _notificationsCacheKey() => 'notifications:${session.userId}';

Future<Map<String, dynamic>> fetchNotifications({int limit = 50}) async {
  final envelope = await api.getEnvelope('/api/customers/me/notifications', query: {'limit': limit});
  final result = {
    'items': asMapList(envelope['data']),
    'unreadCount': asNum(asMap(envelope['meta'])['unread']).toInt(),
  };
  if (limit >= 50 && session.isSignedIn) {
    try {
      await JsonCache.put(_notificationsCacheKey(), result);
    } catch (_) {}
  }
  return result;
}

/// Bind this installation to the signed-in account.
///
/// Two transports are registered, and the difference matters to the customer:
///
///   * `fcm` — the app has a Firebase token, so the server can push to this
///     phone while the app is closed.
///   * `feed` — the app could not obtain a token (no Google Play services, a
///     filtered network, Firebase answering SERVICE_NOT_INTERNAL). The phone is
///     *still* an installation that receives notices: the feed poll fetches them
///     and raises the tray notification. Registering it is what stops the server
///     from reporting «این حساب هیچ گوشی ثبت‌شده‌ای ندارد» for a phone that is
///     installed, signed in and working.
///
/// The server keys the row by token and reassigns the owner on conflict, so
/// calling this on every start is both safe and the cheapest way to survive a
/// reinstall, an account switch on a shared phone, and server-side pruning of a
/// token that had gone stale.
Future<void> registerPushDevice({
  required String token,
  String transport = 'fcm',
  String installId = '',
  String appVersion = '',
  String deviceName = '',
  String deviceMaker = '',
  String platform = '',
}) async {
  // The platform is derived, never assumed: the same code now runs in the iOS
  // build and in the web app added to the home screen, and a row labelled
  // «android» for an iPhone is a row the panel can never explain.
  final resolvedPlatform = platform.isNotEmpty
      ? platform
      : (Platform.isAndroid
          ? 'android'
          : (Platform.isIOS ? 'ios' : 'web'));
  await api.postData('/api/push/devices', body: {
    'token': token,
    'platform': resolvedPlatform,
    'transport': transport,
    if (installId.isNotEmpty) 'installId': installId,
    if (appVersion.isNotEmpty) 'appVersion': appVersion,
    if (deviceName.isNotEmpty) 'deviceName': deviceName,
    if (deviceMaker.isNotEmpty) 'deviceMaker': deviceMaker,
  });
}

/// What the server knows about this account's phones.
///
/// `fcm` counts the installations that can be pushed to instantly; `feed` counts
/// the ones that receive notices from the feed (in the app and, through the
/// background poll, in the notification shade). Both are registered devices.
class PushDeviceStatus {
  const PushDeviceStatus({
    required this.total,
    required this.fcm,
    required this.pushy,
    required this.feed,
    required this.message,
  });

  final int total;
  final int fcm;

  /// Installations reachable over the Pushy network instead of Google's —
  /// still instant, just a different road to the same phone.
  final int pushy;
  final int feed;
  final String message;

  bool get registered => total > 0;

  /// At least one installation can be woken instantly, on either network.
  bool get instant => fcm > 0 || pushy > 0;
}

/// How many devices are registered for the current account (0 = this phone
/// never made it, or the server pruned the row).
Future<int> fetchPushDeviceCount() async => (await fetchPushDeviceStatus()).total;

Future<PushDeviceStatus> fetchPushDeviceStatus() async {
  final data = await api.getData('/api/push/devices/status');
  final total = (data['devices'] as num?)?.toInt() ?? 0;
  final fcm = (data['fcmDevices'] as num?)?.toInt();
  final pushy = (data['pushyDevices'] as num?)?.toInt();
  final feed = (data['feedDevices'] as num?)?.toInt();
  return PushDeviceStatus(
    total: total,
    // An older server does not split the count; assume it is the fast channel
    // rather than inventing a delay that may not exist.
    fcm: fcm ?? total,
    pushy: pushy ?? 0,
    feed: feed ?? 0,
    message: (data['message'] as String?)?.trim() ?? '',
  );
}

/// Stop pushing to this device for the current account (called on sign-out).
Future<void> unregisterPushDevice(String token) async {
  // Token goes in the query string: the app's DELETE helper cannot carry a body.
  await api.deletePayload('/api/push/devices?token=${Uri.encodeQueryComponent(token)}');
}

/// Last good notification feed on this device (instant paint), or null.
Future<Map<String, dynamic>?> cachedNotifications() async {
  if (!session.isSignedIn) return null;
  try {
    final cached = await JsonCache.get(_notificationsCacheKey());
    if (cached == null) return null;
    return asMap(cached.value);
  } catch (_) {
    return null;
  }
}

Future<void> markNotificationRead(String id) async {
  await api.postData('/api/customers/me/notifications/read', body: {'id': id});
}

Future<void> markAllNotificationsRead() async {
  await api.postData('/api/customers/me/notifications/read', body: {});
}

Future<List<Map<String, dynamic>>> fetchTickets() async {
  final data = await api.getData('/api/support/tickets');
  return asMapList(data);
}

Future<Map<String, dynamic>> fetchTicket(String id) async {
  return asMap(await api.getData('/api/support/tickets/$id'));
}

Future<List<Map<String, dynamic>>> fetchChatThreads() async {
  final data = await api.getData('/api/messages/threads');
  return asMapList(data);
}

/// One call returns {thread, messages} and marks the other side read.
Future<Map<String, dynamic>> fetchThread(String threadId) async {
  return asMap(await api.getData('/api/messages/threads/$threadId'));
}

/// Get-or-create a conversation (per-request or general). Returns thread id.
Future<String> openThread({String requestId = '', String subject = '', String message = ''}) async {
  final data = await api.postData('/api/messages/threads', body: {
    if (requestId.isNotEmpty) 'requestId': requestId,
    if (subject.isNotEmpty) 'subject': subject,
    if (message.isNotEmpty) 'message': message,
  });
  return asStr(asMap(data)['id']);
}

/// Incremental sync: new messages after [after], the other side's last read
/// time, and whether they are typing. One small request per few seconds only
/// while the conversation is on screen.
Future<Map<String, dynamic>> syncThread(String threadId, {String after = ''}) async {
  return asMap(await api.getData('/api/messages/threads/$threadId/sync', query: {
    if (after.isNotEmpty) 'after': after,
  }));
}

/// Best-effort typing presence. Failures are ignored by the caller.
Future<void> setTyping(String threadId, bool typing) async {
  await api.postData('/api/messages/threads/$threadId/typing', body: {'typing': typing});
}

Future<void> sendChatMessage(String threadId, {String body = '', String fileId = ''}) async {
  await api.postData('/api/messages/threads/$threadId/messages', body: {
    'body': body.isEmpty ? '📎 پیوست ارسال شد' : body,
    if (fileId.isNotEmpty) 'fileId': fileId,
  });
}

/// ---------- Guided tour ----------

/// The tour catalogue for this person, with their place in it.
///
/// One call per sign-in rather than one per screen: a tour that has to be
/// fetched when the wizard opens is a tour that appears a beat late, and the
/// server already filtered out the ones this person finished or skipped.
Future<Map<String, dynamic>> fetchTours() async {
  return asMap(await api.getData('/api/tours'));
}

/// Progress, dismissal, completion, replay — best-effort by design.
Future<void> recordTourProgress(String code, String action, {int step = 0}) async {
  try {
    await api.postData('/api/tours/$code', body: {'action': action, 'step': step});
  } catch (_) {
    // The tour must never fail a screen it is only decorating.
  }
}

/// Reports a recognised wrong action and returns whether a tip may be shown.
///
/// The answer is the server's: the count lives with the account, so the same
/// pattern on the web and on the phone is one pattern, and the office's caps
/// apply to both clients at once.
Future<Map<String, dynamic>> postTourHint(String key) async {
  try {
    return asMap(await api.postData('/api/tours/hint', body: {'key': key}));
  } catch (_) {
    return const {'show': false};
  }
}

/// ---------- Profile documents ----------

Future<Map<String, dynamic>> fetchMyDocuments() async {
  final envelope = await api.getEnvelope('/api/documents/mine');
  return {
    'items': asMapList(envelope['data']),
    'types': asMapList(asMap(envelope['meta'])['types']),
  };
}

/// ---------- Version helpers ----------

/// Version order, segment by segment. General purpose, and deliberately *not*
/// what the update banner uses — see [compareAppVersions] for why.
int compareVersions(String a, String b) {
  List<int> parts(String v) => v.split('.').map((p) => int.tryParse(p.replaceAll(RegExp(r'[^0-9]'), '')) ?? 0).toList();
  final pa = parts(a);
  final pb = parts(b);
  for (var i = 0; i < 3; i++) {
    final x = i < pa.length ? pa[i] : 0;
    final y = i < pb.length ? pb[i] : 0;
    if (x != y) return x.compareTo(y);
  }
  return 0;
}

/// The last number of a release string — the build, under the `1.0.x` scheme.
int _buildOf(String version) {
  final parts = version.split('.').map((p) => int.tryParse(p.replaceAll(RegExp(r'[^0-9]'), '')) ?? 0).toList();
  return parts.isEmpty ? 0 : parts.last;
}

/// Whether an installed app is older than the published one, in the office's
/// numbering (docs/UPDATING-FOR-DEVELOPERS.md): `1.0.<build>`, where **only** the
/// build moves and every older release was folded into it (`1.21.7` → `1.0.1217`).
///
/// The plain segment compare cannot answer this question during the transition, and
/// the failure is silent in the worst direction: an install on `1.21.7` reads
/// `21 > 0`, decides it is *newer* than `1.0.1217`, and never shows the update
/// banner — the one group of users who must be told. So the build decides here,
/// with [compareVersions] only breaking ties.
///
/// Two pre-scheme releases compared to each other is not a question the app asks;
/// if it ever becomes one, use [compareVersions] instead and say why.
int compareAppVersions(String installed, String published) {
  final a = _buildOf(installed);
  final b = _buildOf(published);
  if (a != b) return a.compareTo(b);
  return compareVersions(installed, published);
}

/// True when a newer APK is available, whether or not the office has made it mandatory.
bool isAppUpdateAvailable(String installed, String latest) =>
    latest.isNotEmpty && compareAppVersions(installed, latest) < 0;

Future<String> currentAppVersion() async {
  try {
    final info = await PackageInfo.fromPlatform();
    return info.version;
  } catch (_) {
    return '1.0.0';
  }
}

/// ---------- Client crash diagnostics ----------

/// Reports a framework error from the app to the server, fire-and-forget.
///
/// The report lands in the office's monitoring stream as an ordinary log row
/// (`action = client_error`, the tag in `error_code`), which is what the
/// monitoring worker counts as `android.tour.crash`. That is the difference
/// between «the white screen appeared» and «the exception was X, while
/// building Y, at file Z»: the first cannot be fixed, the second can.
///
/// Never throws: a crash reporter that can itself crash is worse than none.
Future<void> reportClientCrash({required String tag, required String message, String? stack, String? context}) async {
  try {
    if (!session.hasServer) return;
    String? appVersion;
    try {
      final info = await PackageInfo.fromPlatform();
      appVersion = '${info.version}+${info.buildNumber}';
    } catch (_) {
      appVersion = null;
    }
    String cap(String value, int max) => value.length > max ? value.substring(0, max) : value;
    await api.postData('/api/app/client-error', body: {
      'tag': tag,
      'message': cap(message, 1800),
      if (stack != null) 'stack': cap(stack, 7900),
      if (context != null) 'context': cap(context, 380),
      if (appVersion != null) 'appVersion': appVersion,
      'platform': Platform.isAndroid ? 'android' : (Platform.isIOS ? 'ios' : 'other'),
    });
  } catch (_) {
    // Diagnostics must never break the app they diagnose.
  }
}
