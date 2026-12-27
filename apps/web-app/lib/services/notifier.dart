import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/format.dart';
import '../platform/web_bridge.dart';
import '../core/session.dart';
import '../core/stages.dart';
import '../core/theme.dart';
import '../models/models.dart';
import 'services.dart';

/// On-device preferences.
///
/// Notification delivery is not a preference in the customer app: the
/// notifications are the service the office runs. The only knobs kept here are
/// the cosmetic ones (tap ticks, biometric unlock) — everything about *getting*
/// told is managed by the app itself and is always on.
class AppPrefs {
  static const _biometricKey = 'pishkan.pref.biometric';
  /// In-app feedback ticks (a tap, a saved form). Off by default.
  static const _uiSoundsKey = 'pishkan.pref.uiSounds';

  static Future<bool> uiSoundsEnabled() async => (await SharedPreferences.getInstance()).getBool(_uiSoundsKey) ?? false;
  static Future<void> setUiSoundsEnabled(bool value) async { await (await SharedPreferences.getInstance()).setBool(_uiSoundsKey, value); }

  /// Whether the «از پروفایل پر کن» tip has already been shown.
  ///
  /// One look is the whole design. The purpose is discovery — a customer who was
  /// never told the shortcut exists — and a tip that comes back on every form is
  /// precisely the thing people train themselves to swipe away without reading.
  /// The flag is per device, never per account: nothing about the customer leaves
  /// the phone for it.
  static const _autofillHintKey = 'pishkan.pref.autofillHint';

  static Future<bool> autofillHintSeen() async => (await SharedPreferences.getInstance()).getBool(_autofillHintKey) ?? false;

  static Future<void> setAutofillHintSeen() async => (await SharedPreferences.getInstance()).setBool(_autofillHintKey, true);

  static Future<bool> biometricEnabled() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_biometricKey) ?? false;
  }

  static Future<void> setBiometricEnabled(bool value) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_biometricKey, value);
  }
}

/// One fresh thing worth telling the customer about: a case moved a stage,
/// a reply arrived, a banner was announced... Consumed both by the system
/// tray notification (background) and the in-app banner (foreground).
class AppNotificationEvent {
  AppNotificationEvent({
    required this.id,
    required this.title,
    required this.body,
    required this.link,
    required this.kind,
    this.progress,
    this.stageLabel = '',
    this.eventType = '',
  });

  final String id;
  final String title;
  final String body;
  final String link;
  final String kind;
  final double? progress; // 0..1 for case stage notifications
  final String stageLabel;
  final String eventType;

  bool get isDocumentApproval => eventType == 'document_approved';
  bool get isDocumentRejection => eventType == 'document_rejected';

  bool get isBanner => link == '/app/banners';
  bool get isMessage => link.contains('messages') || link.contains('support') || link.startsWith('chat:') || title.contains('پیام') || title.contains('یادداشت');
  bool get isInvoice => link.contains('invoice') || '$title $body'.contains('فاکتور') || '$title $body'.contains('صورتحساب');

  /// Android identifies a notification by BOTH id and tag. Using the full,
  /// account-scoped key as a tag avoids persistent hash collisions and lets
  /// request stages replace one another without swallowing invoices/messages.
  String notificationTag(String server, String userId) {
    final entity = isDocumentApproval && requestId != null
        ? 'request:${requestId!}:document-approvals'
        : isDocumentRejection ? 'event:$id'
        : requestId != null && !isMessage && !isInvoice && !isBanner
            ? 'request:${requestId!}:stage'
            : 'event:$id';
    return 'pishkan:$server:$userId:$entity';
  }
  String? get requestId {
    final match = RegExp(r'requests/([A-Za-z0-9_-]+)').firstMatch(link);
    return match?.group(1);
  }

  IconData get icon {
    if (isBanner) return Icons.campaign_rounded;
    if (isMessage) return Icons.chat_rounded;
    if (requestId != null) return Icons.timeline_rounded;
    return switch (kind) {
      'success' => Icons.check_circle_rounded,
      'warning' => Icons.warning_amber_rounded,
      'error' => Icons.error_rounded,
      _ => Icons.campaign_rounded,
    };
  }

  Color get color {
    if (isBanner) return const Color(0xFFDB2777);
    if (isMessage) return const Color(0xFF0891B2);
    if (requestId != null) return PishkanColors.primary;
    return switch (kind) {
      'success' => PishkanColors.success,
      'warning' => PishkanColors.warning,
      'error' => PishkanColors.danger,
      _ => PishkanColors.primary,
    };
  }
}

String notificationRevisionKey(Map<String, dynamic> item) {
  final revision = asNum(item['revision']).toInt();
  return '${asStr(item['id'])}:${revision < 1 ? 1 : revision}';
}

const _seenIdsKey = 'pishkan.notif.seenIds';
const _baselineKey = 'pishkan.notif.baselineDone';

/// Rich notifications without Firebase: the server already records a
/// notification row for every meaningful event (stage changes, replies,
/// payments, new banners). The app polls that feed — a one-off WorkManager
/// job re-queued every few minutes in the background and a gentle timer while
/// foregrounded — and raises proper Android notifications, with a stage
/// progress bar for cases, in the style of ride-hailing apps. When the office
/// enables FCM on its server, the same rows drive instant closed-app push
/// with no app-side change.
class NotifierService {
  static bool _ready = false;
  static void Function(String link)? onTapLink;
  static String? _pendingLaunchPayload;
  static Timer? _timer;

  /// The browser equivalent of "initialise the notification plugin".
  ///
  /// There is nothing to create on the web: a notification is shown through
  /// either the service worker (when the tab is in the background or the PWA is
  /// installed) or `new Notification` (foreground), and the channel concept does
  /// not exist. What does exist is the *listener* for a tapped notice, and a tap
  /// that cold-started the PWA arrives as `?link=` in the URL — the same two
  /// jobs the Android plugin did on startup.
  static Future<void> init() async {
    if (_ready) return;
    try {
      listenForNotificationLinks((link) {
        final handler = onTapLink;
        if (handler != null) {
          handler(link);
        } else {
          _pendingLaunchPayload = link;
        }
      });
      _ready = true;
    } catch (_) {
      // Leave _ready=false so a later call can retry.
    }
  }

  /// The deep-link of the notification that cold-started the app, once.
  static String? takePendingLaunchPayload() {
    final pending = _pendingLaunchPayload;
    _pendingLaunchPayload = null;
    return pending;
  }

  /// Ask the browser for permission to show notifications.
  ///
  /// On iOS this MUST run inside a user gesture (a tap), so the profile screen
  /// offers it as a button instead of asking silently on startup: Safari ignores
  /// a request that is not tied to a tap, and a silent ignore looks exactly like
  /// a broken switch.
  static Future<String> requestPermission() async {
    await init();
    return requestNotificationPermission();
  }

  /// Fetch the server feed and surface anything new.
  ///
  /// [systemNotifications] is true for the background job (tray), false when
  /// the app is in the foreground (the shell shows in-app banners instead so
  /// nothing appears twice). Returns the fresh events either way.
  static Future<List<AppNotificationEvent>> checkForUpdates({required bool systemNotifications}) async {
    if (!session.hasServer || !session.isSignedIn) return const [];
    final server = session.serverUrl;
    final userId = session.userId;
    Map<String, dynamic> feed;
    try {
      feed = await fetchNotifications(limit: 30);
    } catch (_) {
      return const [];
    }
    if (!session.isSignedIn || session.serverUrl != server || session.userId != userId) return const [];
    final items = (feed['items'] as List).cast<Map<String, dynamic>>();
    final prefs = await SharedPreferences.getInstance();
    final scope = '$server:$userId';
    final seenKey = '$_seenIdsKey:$scope';
    final baselineKey = '$_baselineKey:$scope';

    // First ever successful poll: record everything as "already known" so a
    // fresh install is not flooded with historical notifications.
    if (!(prefs.getBool(baselineKey) ?? false)) {
      await prefs.setString(seenKey, jsonEncode(items.map(notificationRevisionKey).toList()));
      await prefs.setBool(baselineKey, true);
      return const [];
    }

    List<String> seenList = [];
    try {
      seenList = (jsonDecode(prefs.getString(seenKey) ?? '[]') as List).map((e) => e.toString()).toList();
    } catch (_) {}
    final seen = seenList.toSet();
    // Old app versions stored just the ID; treat that as revision 1 only.
    bool alreadySeen(Map<String, dynamic> n) {
      final id = asStr(n['id']);
      final revision = asNum(n['revision']).toInt();
      return seen.contains(notificationRevisionKey(n)) || (revision <= 1 && seen.contains(id));
    }
    // `deliveredAt` is the dedupe: the server stamps it the first time *any*
    // channel confirms the notice (a tray push it rendered, a browser tab that
    // showed it), so an event never arrives twice because the app also happens to
    // be polling. Acks from the same installation are idempotent, so this cannot
    // lose a notice — worst case a notice the person has already seen on another
    // screen is not repeated here, which is the whole request.
    final fresh = items.where((n) => !alreadySeen(n) && asStr(n['readAt']).isEmpty && asStr(n['deliveredAt']).isEmpty).toList();
    if (fresh.isEmpty) {
      await _remember(prefs, items, seenKey);
      return const [];
    }

    final requestsById = await _requestsById(fresh);
    final events = <AppNotificationEvent>[];
    for (final item in fresh.reversed) {
      events.add(_eventFromItem(item, requestsById));
    }

    if (!session.isSignedIn || session.serverUrl != server || session.userId != userId) return const [];
    if (systemNotifications) {
      await init();
      for (final event in events) {
        await _showSystem(event);
      }
      // A notice this phone just put in the notification shade has been
      // delivered, and only an ack says so: `delivered_at` is what ends the
      // retry chain and cancels the SMS escalation. Without it, every customer
      // who reads their notices in the tray — which is most of them — keeps a
      // row stuck at "undelivered" forever, and the office sees a backlog that
      // does not exist.
      await ackShown(events.map((event) => event.id), channel: 'poll');
    }
    await _remember(prefs, items, seenKey);
    return events;
  }

  /// Fetch the customer's case list once so request notifications can show a
  /// progress bar. Best effort: on any failure the events simply render
  /// without one.
  static Future<Map<String, ServiceRequestSummary>> _requestsById(
      List<Map<String, dynamic>> fresh) async {
    if (!fresh.any((n) => asStr(n['link']).contains('requests/'))) return const {};
    try {
      final mine = await fetchMyRequests();
      return {for (final r in mine.items) r.id: r};
    } catch (_) {
      return const {};
    }
  }

  static AppNotificationEvent _eventFromItem(
      Map<String, dynamic> item, Map<String, ServiceRequestSummary> requestsById) {
    final link = asStr(item['link']);
    final event = AppNotificationEvent(
      id: asStr(item['id']),
      title: asStr(item['title']),
      body: asStr(item['body']),
      link: link,
      kind: asStr(item['kind']),
      eventType: asStr(item['eventType']),
    );
    final request = event.requestId == null ? null : requestsById[event.requestId];
    if (request == null) return event;
    final progress = caseProgress(status: request.status, workBucket: request.workBucket);
    return AppNotificationEvent(
      id: event.id,
      title: event.title.isEmpty ? request.serviceTitle : event.title,
      body: event.body,
      link: link,
      kind: event.kind,
      progress: progress.fraction,
      stageLabel: progress.currentLabel,
      eventType: event.eventType,
    );
  }

  /// Tell the server that this device showed these notices, on [channel].
  ///
  /// `POST /api/notifications/ack` is the same endpoint the browser and the push
  /// handler answer with, and it is idempotent per (notice, channel, device), so
  /// the poll, the tap and a push render can all report the same notice without
  /// coordinating. Unknown or foreign ids are skipped by the server's ownership
  /// guard, so an id this build invented on its own can be passed through
  /// harmlessly — it simply never confirms anything.
  ///
  /// Deliberately best-effort: a failed ack costs one more retry, while an ack
  /// that could throw here would cost the customer the notification itself.
  static Future<void> ackShown(Iterable<String> ids, {required String channel}) async {
    final list = ids.where((id) => id.trim().isNotEmpty).toList();
    if (list.isEmpty) return;
    try {
      await api.postData('/api/notifications/ack', body: {'ids': list, 'channel': channel});
    } catch (_) {}
  }

  static Future<void> _remember(SharedPreferences prefs, List<Map<String, dynamic>> items, String seenKey) async {
    List<String> previous = [];
    try {
      previous = (jsonDecode(prefs.getString(seenKey) ?? '[]') as List).map((e) => e.toString()).toList();
    } catch (_) {}
    final merged = <String>{...items.map(notificationRevisionKey), ...previous}.toList();
    await prefs.setString(seenKey, jsonEncode(merged.take(300).toList()));
  }

  // The plugin also uses the numeric id as Android's tap PendingIntent request
  // code. Allocate it per full tag (rather than reusing 0) so different tray
  // items retain their own deep links. The tag remains the collision-free key.
  static Future<int> _notificationId(String tag) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();
    var hash = 2166136261;
    for (final unit in utf8.encode(tag)) {
      hash = ((hash ^ unit) * 16777619) & 0x7fffffff;
    }
    var candidate = hash;
    while (true) {
      final key = 'pishkan.notif.androidId.$candidate';
      final existing = prefs.getString(key);
      if (existing == null || existing == tag) {
        if (existing == null) await prefs.setString(key, tag);
        return candidate;
      }
      candidate = (candidate + 1) & 0x7fffffff;
    }
  }

  /// One notice in the browser's notification area.
  ///
  /// The Android build draws a rich, progress-bar notification per channel. The
  /// web notification API has no channels, no progress bar and no custom sound;
  /// it has a title, a body, an icon, a tag (which is what makes a newer stage
  /// replace an older one instead of stacking) and a click target. The stage
  /// progress is therefore spelled out in the body, and the same `tag` the
  /// Android build uses is passed through so a case's stages collapse into one
  /// notice — the behaviour a customer actually notices.
  static Future<void> _showSystem(AppNotificationEvent event) async {
    if (!_ready) await init();
    final tag = event.notificationTag(session.serverUrl, session.userId);
    final progressValue = event.progress == null ? 0 : (event.progress! * 100).round();
    final bodyText = event.progress == null
        ? event.body
        : '${event.body.isEmpty ? '' : '${event.body}\n'}مرحلهٔ فعلی: ${event.stageLabel} (٪${faDigits(progressValue)})';
    await showWebNotification(
      title: event.title,
      body: bodyText.isEmpty ? event.stageLabel : bodyText,
      url: event.link,
      tag: tag,
    );
  }
}

/// How often the app checks the feed while it is open.
///
/// Android could lean on WorkManager for the closed-app case; a browser cannot
/// run Dart in the background at all. What it CAN do is keep the installed PWA
/// alive long enough to poll while it is on screen, and — when the office has
/// Web Push enabled — receive the closed-app notices through the service
/// worker, which is the real replacement for the background job.
const notificationPollInterval = Duration(minutes: 3);

/// Kept for API parity with the Android build (which chains WorkManager jobs).
Future<void> scheduleNextNotificationCheck() async {}

/// Start the foreground poll, once.
///
/// `flutter test` and desktop runs never reach this; the timer is cancelled with
/// the process, which is the whole lifetime a web page has.
Future<void> ensureBackgroundPolling() async {
  if (NotifierService._timer != null) return;
  NotifierService._timer = Timer.periodic(notificationPollInterval, (_) {
    unawaited(NotifierService.checkForUpdates(systemNotifications: true));
  });
}
