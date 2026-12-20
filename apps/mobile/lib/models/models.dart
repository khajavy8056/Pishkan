/// Lightweight models mapping the existing backend DTOs one-to-one.
/// Everything parses defensively: the backend evolves from the web admin, so
/// unknown/missing fields must never crash the app.

import 'package:flutter/material.dart' show Color;

Map<String, dynamic> _map(dynamic value) => value is Map ? Map<String, dynamic>.from(value) : <String, dynamic>{};
List<Map<String, dynamic>> _list(dynamic value) =>
    value is List ? value.whereType<Map>().map((item) => Map<String, dynamic>.from(item)).toList() : <Map<String, dynamic>>[];
String _str(dynamic value) => value == null ? '' : value.toString();
num _num(dynamic value) => value is num ? value : num.tryParse(_str(value)) ?? 0;
bool _bool(dynamic value) => value == true || value == 1 || value == '1' || value == 'true';
List<String> _guideList(dynamic value) => value is List
    ? value.map((item) => _str(item).trim()).where((item) => item.isNotEmpty).toList()
    : const [];

class AppConfig {
  AppConfig.fromJson(Map<String, dynamic> json)
      : brandName = _str(_map(json['brand'])['name']).isEmpty ? 'تک پیشخوان' : _str(_map(json['brand'])['name']),
        tagline = _str(_map(json['brand'])['tagline']),
        logoUrl = _str(_map(json['brand'])['logoUrl']),
        welcomeTitle = _str(_map(json['brand'])['welcomeTitle']),
        passwordLogin = false,
        otpLogin = true,
        registrationOpen = _map(json['auth'])['registrationOpen'] != false,
        passwordReset = false,
        latestVersion = _str(_map(json['version'])['latest']),
        minVersion = _str(_map(json['version'])['min']),
        updateUrl = _str(_map(json['version'])['updateUrl']),
        forceUpdate = _bool(_map(json['version'])['forceUpdate']),
        versionPolicyAvailable = json['version'] is Map &&
            _str(_map(json['version'])['latest']).isNotEmpty &&
            _str(_map(json['version'])['min']).isNotEmpty &&
            _map(json['version']).containsKey('forceUpdate'),
        announcement = _str(json['announcement']),
        announcementColor = _str(json['announcementColor']),
        announcementLink = _str(json['announcementLink']),
        announcementButton = _str(json['announcementButton']),
        bannersEnabled = json['bannersEnabled'] != false,
        timedServicesEnabled = json['timedServicesEnabled'] != false,
        supportPhone = _str(json['supportPhone']),
        maintenance = _bool(json['maintenance']);

  final String brandName;
  final String tagline;
  final String logoUrl;
  final String welcomeTitle;
  final bool passwordLogin;
  final bool otpLogin;
  final bool registrationOpen;
  final bool passwordReset;
  final String latestVersion;
  final String minVersion;
  final String updateUrl;
  final bool forceUpdate;
  final bool versionPolicyAvailable;
  final String announcement;
  final String announcementColor;
  final String announcementLink;
  final String announcementButton;
  final bool bannersEnabled;
  final bool timedServicesEnabled;
  final String supportPhone;
  final bool maintenance;
}

/// One home-screen banner.
///
/// The server sends a flat list ordered by the office; the app only needs to
/// know what to draw and where a tap goes. [destinationKind] is deliberately a
/// small enum rather than a link to parse: a banner either opens a catalogue
/// service by slug, opens an in-app page or web page, or does nothing.
class AppBanner {
  AppBanner.fromJson(Map<String, dynamic> json)
      : id = _str(json['id']),
        kind = _bannerKind(json['kind']),
        title = _str(json['title']),
        subtitle = _str(json['subtitle']),
        imageUrl = _str(json['imageUrl']),
        accentColor = _parseColor(json['accentColor']),
        destinationKind = _destinationKind(json['destinationKind']),
        destinationSlug = _str(json['destinationSlug']),
        destinationUrl = _str(json['destinationUrl']),
        actionLabel = _str(json['actionLabel']).isEmpty ? 'مشاهده' : _str(json['actionLabel']),
        updatedAt = _str(json['updatedAt']);

  final String id;
  /// general | info | ad | service — drives the badge and the fallback art.
  final String kind;
  final String title;
  final String subtitle;
  final String imageUrl;
  /// Optional accent from the office; used for the fallback gradient.
  final Color? accentColor;
  /// none | service | url
  final String destinationKind;
  final String destinationSlug;
  final String destinationUrl;
  final String actionLabel;
  final String updatedAt;

  bool get isService => destinationKind == 'service' && destinationSlug.isNotEmpty;
  bool get isUrl => destinationKind == 'url' && destinationUrl.isNotEmpty;
  bool get hasImage => imageUrl.isNotEmpty;

  /// The picture URL with [updatedAt] attached as a cache token.
  ///
  /// An uploaded banner's image is streamed from a path that never changes:
  /// `/api/app/banners/<id>/image`. The disk cache is therefore right to keep
  /// serving it, and wrong the moment the office replaces the artwork — the
  /// new file would never appear on a phone that had opened the old one. The
  /// token changes exactly when the banner does, so unchanged cards keep their
  /// cached picture and a replaced one downloads on its next view.
  String get imageCacheKey {
    if (imageUrl.isEmpty) return imageUrl;
    if (updatedAt.isEmpty) return imageUrl;
    final separator = imageUrl.contains('?') ? '&' : '?';
    return '$imageUrl${separator}v=${Uri.encodeQueryComponent(updatedAt)}';
  }

  /// Small label shown above the title. A banner that advertises a service
  /// says so; the rest are named for what they are, so the rail does not read
  /// as six identical posters.
  String get badge => switch (kind) {
        'service' => 'خدمت ویژه',
        'ad' => 'پیشنهاد',
        'info' => 'اطلاعیه',
        _ => 'جدید',
      };

  static String _bannerKind(dynamic value) {
    final text = _str(value);
    return const {'general', 'info', 'ad', 'service'}.contains(text) ? text : 'general';
  }

  static String _destinationKind(dynamic value) {
    final text = _str(value);
    return const {'none', 'service', 'url'}.contains(text) ? text : 'none';
  }

  /// `#RRGGBB` from the admin form; anything unexpected becomes null and the
  /// card falls back to the brand gradient.
  static Color? _parseColor(dynamic value) {
    final text = _str(value).trim();
    if (text.isEmpty) return null;
    final hex = text.startsWith('#') ? text.substring(1) : text;
    if (hex.length != 6) return null;
    final parsed = int.tryParse(hex, radix: 16);
    return parsed == null ? null : Color(0xFF000000 | parsed);
  }
}

class ServiceCategory {
  ServiceCategory.fromJson(Map<String, dynamic> json)
      : id = _str(json['id']),
        slug = _str(json['slug']),
        title = _str(json['title']),
        icon = _str(json['icon']),
        color = _str(json['color']),
        image = _str(json['image']),
        serviceCount = _num(json['serviceCount']).toInt();

  final String id;
  final String slug;
  final String title;
  final String icon;
  final String color;
  final String image;
  final int serviceCount;
}

class FormFieldDef {
  FormFieldDef.fromJson(Map<String, dynamic> json)
      : key = _str(json['key']),
        label = _str(json['label']).isEmpty ? _str(json['key']) : _str(json['label']),
        type = _str(json['type']).isEmpty ? 'text' : _str(json['type']),
        required = _bool(json['required']),
        placeholder = _str(json['placeholder']),
        help = _str(json['help']),
        maxLength = _num(json['maxLength']).toInt(),
        options = (json['options'] is List ? (json['options'] as List) : const []).map((e) => _str(e)).where((e) => e.isNotEmpty).toList();

  final String key;
  final String label;
  final String type;
  final bool required;
  final String placeholder;
  final String help;
  final int maxLength;
  final List<String> options;
}

class DocumentRequirement {
  DocumentRequirement.fromJson(Map<String, dynamic> json)
      : key = _str(json['key']),
        title = _str(json['title']).isEmpty ? _str(json['key']) : _str(json['title']),
        required = _bool(json['required']),
        // The catalog DTO spells the guidance text `note`; request
        // snapshots may spell it `description`. Accept both.
        description = _str(json['note']).isEmpty ? _str(json['description']) : _str(json['note']),
        documentType = _str(json['documentType']).isEmpty ? _str(json['type']) : _str(json['documentType']);

  final String key;
  final String title;
  final bool required;
  final String description;
  final String documentType;
}

class TimedService {
  TimedService.fromJson(this.raw)
      : serviceId = _str(raw['serviceId']),
        slug = _str(raw['slug']),
        title = _str(raw['title']),
        description = _str(raw['shortDescription']),
        imageUrl = _str(raw['image']).isNotEmpty ? _str(raw['image']) : _str(raw['icon']),
        status = _str(raw['status']),
        startsAt = DateTime.tryParse(_str(raw['startsAt'])),
        endsAt = DateTime.tryParse(_str(raw['endsAt'])),
        serverNow = DateTime.tryParse(_str(raw['serverNow'])) ?? DateTime.now().toUtc(),
        remainingMs = _num(raw['remainingMs']).toInt(),
        progress = _num(raw['progress']).toDouble();

  final Map<String, dynamic> raw;
  final String serviceId;
  final String slug;
  final String title;
  final String description;
  final String imageUrl;
  final String status;
  final DateTime? startsAt;
  final DateTime? endsAt;
  final DateTime serverNow;
  final int remainingMs;
  final double progress;
  Map<String, dynamic> get appearance => _map(raw['appearance']);
}

class CatalogService {
  /// A card for a service the assistant suggested: enough to open the real
  /// detail screen, which then fetches the full record by slug.
  CatalogService.fromSuggestion(Map<String, dynamic> suggestion)
      : this.fromJson({
          'id': suggestion['id'],
          'slug': suggestion['slug'],
          'title': suggestion['title'],
          'summary': suggestion['summary'],
          'categoryTitle': suggestion['categoryTitle'],
          'finalFee': suggestion['fee'],
          'estimatedDays': suggestion['estimatedDays'],
          'estimatedMinutes': suggestion['estimatedMinutes'],
          'urgentEnabled': suggestion['urgentEnabled'] ?? _map(suggestion['urgent'])['enabled'] ?? (suggestion['urgent'] is Map ? true : false),
          'urgentPercent': suggestion['urgentPercent'] ?? _map(suggestion['urgent'])['percent'],
          'urgentMinutes': suggestion['urgentMinutes'] ?? _map(suggestion['urgent'])['minutes'],
          'urgentCapacity': suggestion['urgentCapacity'] ?? _map(suggestion['urgent'])['capacity'],
        });

  CatalogService.fromJson(this.raw)
      : id = _str(raw['id']),
        slug = _str(raw['slug']),
        title = _str(raw['title']),
        subtitle = _str(raw['summary']).isEmpty ? _str(raw['subtitle']) : _str(raw['summary']),
        description = _str(raw['description']),
        fullDescription = _str(raw['fullDescription']),
        icon = _str(raw['icon']),
        bannerUrl = _str(raw['image']).isEmpty ? _str(raw['bannerUrl']) : _str(raw['image']),
        baseFee = _num(raw['baseFee']),
        discountPercent = _num(raw['discountPercent']),
        finalFee = _num(raw['finalFee']),
        taxPercent = _num(raw['taxPercent']),
        estimatedDays = _num(raw['estimatedDays']),
        estimatedMinutes = _num(raw['estimatedMinutes']),
        urgentAvailable = _bool(raw['urgentEnabled']) || _bool(raw['urgentAvailable']) || _bool(_map(raw['urgent'])['enabled']) ||
            (raw['urgentEnabled'] == null && raw['urgent'] is Map && _map(raw['urgent']).isNotEmpty),
        urgentMinutes = _num(raw['urgentMinutes'] ?? _map(raw['urgent'])['minutes']),
        urgentPercent = _num(raw['urgentPercent'] ?? _map(raw['urgent'])['percent']),
        urgentFee = _num(raw['urgentFee']),
        featured = _bool(raw['featured']),
        acceptingRequests = raw['acceptingRequests'] != false,
        hasExternalCosts = _bool(raw['hasExternalCosts']),
        externalCostsNote = _str(raw['externalCostsNote']),
        contactNotice = _str(raw['contactNotice']),
        categoryId = _str(raw['categoryId']).isEmpty ? _str(_map(raw['category'])['id']) : _str(raw['categoryId']),
        categoryTitle = _str(raw['categoryTitle']).isEmpty ? _str(_map(raw['category'])['title']) : _str(raw['categoryTitle']),
        categorySlug = _str(raw['categorySlug']).isEmpty ? _str(_map(raw['category'])['slug']) : _str(raw['categorySlug']),
        // The catalog DTO spells these `form` and `documents`; older cached
        // payloads used `formFields`/`documentRequirements`. Accept both.
        formFields = _list(raw['form'] ?? raw['formFields']).map(FormFieldDef.fromJson).toList(),
        requirements = _list(raw['documents'] ?? raw['documentRequirements']).map(DocumentRequirement.fromJson).toList(),
        requiresAuthentication = _bool(raw['requiresAuthentication']),
        // Carried so image URLs can be versioned: a replaced backdrop has the
        // same path forever, and without a token the disk cache would keep
        // showing the old picture.
        updatedAt = _str(raw['updatedAt']);

  final Map<String, dynamic> raw;
  final String id;
  final String slug;
  final String title;
  final String subtitle;
  final String description;
  final String fullDescription;
  final String icon;
  final String bannerUrl;
  final num baseFee;
  final num discountPercent;
  final num finalFee;
  final num taxPercent;
  final num estimatedDays;
  final num estimatedMinutes;
  final bool urgentAvailable;
  final num urgentMinutes;
  final num urgentPercent;
  final num urgentFee;
  final bool featured;
  final bool acceptingRequests;
  bool get preRegistration => _bool(raw['preRegistration']);
  String get preRegistrationUntil => _str(raw['preRegistrationUntil']);
  /// Server-derived deadline window; after `ended` the page stays open for
  /// reading but registration is closed and «خبرم کن» takes over.
  String get timedStatus => _str(raw['timedStatus']);
  String get timedStartsAt => _str(raw['timedStartsAt']);
  String get timedEndsAt => _str(raw['timedEndsAt']);
  bool get watching => _bool(raw['watching']);
  bool get timedEnded => timedStatus == 'ended';
  final bool hasExternalCosts;
  final String externalCostsNote;
  final String contactNotice;
  final String categoryId;
  final String categoryTitle;
  final String categorySlug;
  final List<FormFieldDef> formFields;
  final List<DocumentRequirement> requirements;
  final bool requiresAuthentication;
  /// Server-side revision timestamp, used to bust the image cache when the
  /// office replaces a service picture.
  final String updatedAt;

  /// The customer-facing «راهنمای خدمت» (intro, eligibility, preparation,
  /// steps, tips, warnings, duration/cost notes) as sent by the server.
  Map<String, dynamic> get guide => _map(raw['guide']);

  bool get hasGuide {
    final g = guide;
    if (g.isEmpty) return false;
    return _str(g['intro']).isNotEmpty ||
        _str(g['durationNote']).isNotEmpty ||
        _str(g['costNote']).isNotEmpty ||
        _guideList(g['whoCanApply']).isNotEmpty ||
        _guideList(g['prepare']).isNotEmpty ||
        _guideList(g['tips']).isNotEmpty ||
        _guideList(g['warnings']).isNotEmpty ||
        _guideList(g['steps']).isNotEmpty;
  }

  /// Frequently asked Q&A pairs from the SEO block (`seo.faq`).
  List<Map<String, dynamic>> get faq {
    final seo = _map(raw['seo']);
    return _list(seo['faq'])
        .where((item) => _str(item['question']).trim().isNotEmpty && _str(item['answer']).trim().isNotEmpty)
        .toList();
  }

  String get displayDescription {
    if (fullDescription.isNotEmpty) return fullDescription;
    if (description.isNotEmpty) return description;
    return subtitle;
  }

  /// A service is "popular" when the office flags it in the web admin
  /// (featured flag or a popular tag); the home grid falls back to catalog
  /// order when nothing is flagged.
  bool get popular {
    if (featured) return true;
    final tags = raw['tags'];
    if (tags is List) {
      final joined = tags.map((t) => t.toString().toLowerCase()).join(' ');
      return joined.contains('popular') || joined.contains('محبوب') || joined.contains('پردرخواست');
    }
    return false;
  }

  String get durationText => formatServiceDuration(estimatedMinutes, estimatedDays);

  String get urgentDurationText => formatServiceDuration(urgentMinutes, 0);

  /// Mirrors the website's duration labels and only formats server-provided
  /// values; it never invents a service-specific SLA.
  static String formatServiceDuration(num? minutes, num? legacyDays) {
    final preciseMinutes = _num(minutes);
    final fallbackDays = _num(legacyDays);
    final total = preciseMinutes > 0 ? preciseMinutes : (fallbackDays > 0 ? fallbackDays * 1440 : 0);
    if (total < 1) return '';
    if (total % 1440 == 0) return '${(total / 1440).round()} روز';
    if (total % 60 == 0) return '${(total / 60).round()} ساعت';
    return '${total.round()} دقیقه';
  }

  /// Local estimate for display only; the server quote is authoritative.
  num get computedTotal {
    if (finalFee > 0) return finalFee;
    final discount = baseFee * discountPercent / 100;
    final after = baseFee - discount;
    return after + after * taxPercent / 100;
  }
}

class ServiceRequestSummary {
  ServiceRequestSummary.fromJson(Map<String, dynamic> json)
      : id = _str(json['id']),
        trackingCode = _str(json['trackingCode']),
        status = _str(json['status']),
        statusLabel = _str(json['statusLabel']).isEmpty ? _str(json['status']) : _str(json['statusLabel']),
        workBucket = _str(json['workBucket']),
        workBucketLabel = _str(json['workBucketLabel']),
        serviceTitle = _str(json['serviceTitle']),
        priority = _str(json['priority']),
        total = _num(json['total']),
        paymentStatus = _str(json['paymentStatus']),
        createdAt = _str(json['createdAt']),
        updatedAt = _str(json['updatedAt']),
        estimatedCompletionAt = _str(json['estimatedCompletionAt']);

  final String id;
  final String trackingCode;
  final String status;
  final String statusLabel;
  final String workBucket;
  final String workBucketLabel;
  final String serviceTitle;
  final String priority;
  final num total;
  final String paymentStatus;
  final String createdAt;
  final String updatedAt;
  final String estimatedCompletionAt;

  bool get isActive => ['queue', 'active', 'action', 'in_progress', 'waiting_organization', 'followup'].contains(workBucket);
  bool get needsAction => workBucket == 'waiting_customer';
  bool get isDone => status == 'completed' || status == 'delivered';
  bool get isCanceled => status == 'cancelled' || status == 'canceled';
}

class RequestDocument {
  RequestDocument.fromJson(Map<String, dynamic> json)
      : id = _str(json['id']),
        title = _str(json['title']),
        kind = _str(json['kind']),
        status = _str(json['status']),
        reviewNote = _str(json['reviewNote']),
        requirementKey = _str(json['requirementKey']),
        replacesDocumentId = _str(json['replacesDocumentId']),
        file = _map(json['file']);

  final String id;
  final String title;
  final String kind;
  final String status;
  final String reviewNote;
  final String requirementKey;
  final String replacesDocumentId;
  final Map<String, dynamic> file;

  String get fileId => _str(file['id']);
  String get mime => _str(file['mime']);
  String get displayUrl => _str(file['displayUrl']).isEmpty ? _str(file['previewUrl']) : _str(file['displayUrl']);
  String get originalUrl => _str(file['originalUrl']);
  num get size => _num(file['size']);
  bool get isImage => mime.startsWith('image/');
  bool get isDelivered => kind == 'staff' && status == 'approved';
}

class RequestDetail {
  RequestDetail.fromJson(this.raw)
      : id = _str(raw['id']),
        trackingCode = _str(raw['trackingCode']),
        status = _str(raw['status']),
        statusLabel = _str(raw['statusLabel']).isEmpty ? _str(raw['status']) : _str(raw['statusLabel']),
        workBucket = _str(raw['workBucket']),
        serviceTitle = _str(raw['serviceTitle']),
        currentStepTitle = _str(raw['currentStepTitle']),
        nextStepTitle = _str(raw['nextStepTitle']),
        fee = _num(raw['fee']),
        discount = _num(raw['discount']),
        total = _num(raw['total']),
        paymentMethod = _str(raw['paymentMethod']),
        paymentStatus = _str(raw['paymentStatus']),
        createdAt = _str(raw['createdAt']),
        completedAt = _str(raw['completedAt']),
        estimatedCompletionAt = _str(raw['estimatedCompletionAt']),
        rejectedReason = _str(raw['rejectedReason']),
        events = _list(raw['events']),
        documents = _list(raw['documents']).map(RequestDocument.fromJson).toList(),
        invoices = _list(raw['invoices']),
        formData = _map(raw['formData']),
        snapshot = _map(raw['snapshot']);

  final Map<String, dynamic> raw;
  final String id;
  final String trackingCode;
  final String status;
  final String statusLabel;
  final String workBucket;
  final String serviceTitle;
  final String currentStepTitle;
  final String nextStepTitle;
  final num fee;
  final num discount;
  final num total;
  final String paymentMethod;
  final String paymentStatus;
  bool get preRegistration => _bool(raw['preRegistration']);
  String get preRegistrationUntil => _str(raw['preRegistrationUntil']);
  bool get serviceRequiresVerificationCode => _bool(raw['serviceRequiresVerificationCode']);
  Map<String, dynamic> get verificationCode => _map(raw['verificationCode']);
  final String createdAt;
  final String completedAt;
  final String estimatedCompletionAt;
  final String rejectedReason;
  final List<Map<String, dynamic>> events;
  final List<RequestDocument> documents;
  final List<Map<String, dynamic>> invoices;
  final Map<String, dynamic> formData;
  final Map<String, dynamic> snapshot;

  /// Human label for `paymentStatus`; a zero-fee request is «بدون پرداخت».
  String get paymentStatusLabel => switch (paymentStatus) {
        'paid' => 'پرداخت شده',
        'partial' => 'پرداخت جزئی',
        'unpaid' => 'پرداخت نشده',
        'not_required' => 'بدون پرداخت',
        'pending' => 'در انتظار پرداخت',
        'refunded' => 'برگشت شده',
        _ => paymentStatus,
      };

  /// Snapshot shape mirrors the web: { service: { form, documents } }.
  /// Both spellings are tried so older requests keep rendering.
  List<DocumentRequirement> get requirements {
    final fromSnapshot = _list(_map(snapshot['service'])['documents']);
    final source = fromSnapshot.isNotEmpty ? fromSnapshot : _list(snapshot['documentRequirements']);
    return source.map(DocumentRequirement.fromJson).toList();
  }

  List<FormFieldDef> get formFields {
    final fromSnapshot = _list(_map(snapshot['service'])['form']);
    final source = fromSnapshot.isNotEmpty ? fromSnapshot : _list(snapshot['formFields']);
    return source.map(FormFieldDef.fromJson).toList();
  }
  List<RequestDocument> get deliveredFiles => documents.where((doc) => doc.isDelivered).toList();
  List<Map<String, dynamic>> get unpaidInvoices => invoices.where((inv) => _num(inv['paidAmount']) < _num(inv['total']) && _str(inv['status']) != 'void').toList();
  bool get canCancel => !['completed', 'delivered', 'cancelled', 'canceled', 'rejected'].contains(status);
}

class ParsedList<T> {
  ParsedList(this.items, this.total);
  final List<T> items;
  final int total;
}

ParsedList<T> parseList<T>(dynamic data, T Function(Map<String, dynamic>) fromJson) {
  if (data is Map) {
    final map = Map<String, dynamic>.from(data);
    final items = _list(map['items']).map(fromJson).toList();
    return ParsedList(items, _num(map['total']).toInt());
  }
  if (data is List) {
    final items = _list(data).map(fromJson).toList();
    return ParsedList(items, items.length);
  }
  return ParsedList(<T>[], 0);
}

Map<String, dynamic> asMap(dynamic value) => _map(value);
List<Map<String, dynamic>> asMapList(dynamic value) => _list(value);
String asStr(dynamic value) => _str(value);
num asNum(dynamic value) => _num(value);
bool asBool(dynamic value) => _bool(value);

/// Flat list of strings, e.g. the assistant's `followUpQuestions`.
List<String> asTextList(dynamic value) {
  if (value is! List) return const [];
  return [for (final item in value) if (_str(item).isNotEmpty) _str(item)];
}

/* ------------------------------- assistant -------------------------------- */

/// A server-suggested action. `kind` decides what the app does with it:
/// `link` opens an in-app route, `send` asks a follow-up question,
/// `confirm`/`cancel` drive the guided request draft, and `login`/`register`
/// take a guest to the right door and back to the assistant afterwards.
class AssistantAction {
  AssistantAction.fromJson(Map<String, dynamic> json)
      : id = _str(json['id']),
        kind = _str(json['kind']),
        label = _str(json['label']),
        route = _str(json['route']),
        href = _str(json['href']),
        message = _str(json['message']),
        draftId = _str(json['draftId']),
        requirementKey = _str(json['requirementKey']),
        serviceSlug = _str(json['serviceSlug']);

  final String id;
  final String kind;
  final String label;
  final String route;
  final String href;
  final String message;
  final String draftId;
  final String requirementKey;

  /// The service this shortcut belongs to; sent back as hidden chat context.
  final String serviceSlug;

  bool get isLink => kind == 'link' || kind == 'login' || kind == 'register' || kind == 'upload';
  String get target => route.isNotEmpty ? route : href;
}

/// One form field of the guided request draft.
class AssistantDraftField {
  AssistantDraftField.fromJson(Map<String, dynamic> json)
      : key = _str(json['key']),
        label = _str(json['label']),
        type = _str(json['type']),
        value = _str(json['value']),
        required = _bool(json['required']),
        fromProfile = _bool(json['fromProfile']),
        error = _str(json['error']),
        help = _str(json['help']),
        placeholder = _str(json['placeholder']),
        options = asTextList(json['options']);

  final String key;
  final String label;
  final String type;
  final String value;
  final bool required;
  final bool fromProfile;
  final String error;
  final String help;
  final String placeholder;
  final List<String> options;
}

/// One required document of the guided request draft, with whatever the
/// customer has already attached (an uploaded file or a profile document).
class AssistantDraftDocument {
  AssistantDraftDocument.fromJson(Map<String, dynamic> json)
      : key = _str(json['key']),
        title = _str(json['title']),
        required = _bool(json['required']),
        note = _str(json['note']),
        error = _str(json['error']),
        attachmentName = _str(_map(json['attachment'])['name']),
        attachmentKind = _str(_map(json['attachment'])['kind']),
        suggestedProfileDocumentId = _str(json['suggestedProfileDocumentId']),
        suggestedProfileDocumentName = _str(json['suggestedProfileDocumentName']);

  final String key;
  final String title;
  final bool required;
  final String note;
  final String error;
  final String attachmentName;
  final String attachmentKind;
  final String suggestedProfileDocumentId;
  final String suggestedProfileDocumentName;

  bool get attached => attachmentName.isNotEmpty;
}

/// The guided request draft. The server owns the stage: nothing is created
/// until `confirmAssistantDraft()` succeeds, which requires the stored stage
/// to already be `awaiting_confirmation`.
class AssistantDraft {
  AssistantDraft.fromJson(Map<String, dynamic> json)
      : id = _str(json['id']),
        serviceId = _str(json['serviceId']),
        serviceSlug = _str(json['serviceSlug']),
        serviceTitle = _str(json['serviceTitle']),
        categoryTitle = _str(json['categoryTitle']),
        stage = _str(json['stage']),
        fields = _list(json['fields']).map(AssistantDraftField.fromJson).toList(),
        missingFields = asTextList(json['missingFields']),
        documents = _list(json['documents']).map(AssistantDraftDocument.fromJson).toList(),
        missingDocuments = asTextList(json['missingDocuments']),
        estimatedMinutes = _num(json['estimatedMinutes']).toDouble(),
        estimatedDays = _num(json['estimatedDays']).toDouble(),
        pricingTotal = _num(_map(json['pricing'])['total']).toDouble(),
        paymentMethod = _str(json['paymentMethod']),
        priority = _str(json['priority']),
        useProfile = _bool(json['useProfile']),
        requestId = _str(json['requestId']),
        trackingCode = _str(json['trackingCode']),
        submissionError = _str(json['submissionError']),
        actions = _list(json['actions']).map(AssistantAction.fromJson).toList();

  final String id;
  final String serviceId;
  final String serviceSlug;
  final String serviceTitle;
  final String categoryTitle;
  final String stage;
  final List<AssistantDraftField> fields;
  final List<String> missingFields;
  final List<AssistantDraftDocument> documents;
  final List<String> missingDocuments;
  final double estimatedMinutes;
  final double estimatedDays;
  final double pricingTotal;
  final String paymentMethod;
  final String priority;
  final bool useProfile;
  final String requestId;
  final String trackingCode;
  final String submissionError;
  final List<AssistantAction> actions;

  bool get submitted => stage == 'submitted';
  bool get awaitingConfirmation => stage == 'awaiting_confirmation';
  bool get active => !submitted && stage != 'cancelled';

  String get stageLabel => switch (stage) {
        'collecting' => 'در حال تکمیل اطلاعات',
        'awaiting_confirmation' => 'آمادهٔ تأیید نهایی',
        'submitted' => 'ثبت‌شده',
        'cancelled' => 'لغوشده',
        _ => stage,
      };
}

/// One structured card in a reply. The payload stays a map because the seven
/// card types have almost no fields in common; typed accessors would only
/// duplicate the server contract in a language that cannot share it.
class AssistantCard {
  AssistantCard.fromJson(Map<String, dynamic> json)
      : type = _str(json['type']),
        service = _map(json['service']),
        caseData = _map(json['case']),
        invoice = _map(json['invoice']),
        wallet = _map(json['wallet']),
        profile = _map(json['profile']),
        ticket = _map(json['ticket']),
        catalog = _map(json['catalog']);

  final String type;
  final Map<String, dynamic> service;
  final Map<String, dynamic> caseData;
  final Map<String, dynamic> invoice;
  final Map<String, dynamic> wallet;
  final Map<String, dynamic> profile;
  final Map<String, dynamic> ticket;
  final Map<String, dynamic> catalog;

  bool get isService => type == 'service' && service.isNotEmpty;
  bool get isCase => type == 'case' && caseData.isNotEmpty;
  bool get isInvoice => type == 'invoice' && invoice.isNotEmpty;
  bool get isWallet => type == 'wallet' && wallet.isNotEmpty;
  bool get isProfile => type == 'profile' && profile.isNotEmpty;
  bool get isTicket => type == 'ticket' && ticket.isNotEmpty;
  bool get isCatalog => type == 'catalog' && catalog.isNotEmpty;
}
