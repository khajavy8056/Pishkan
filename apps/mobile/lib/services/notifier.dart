import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:workmanager/workmanager.dart';

import '../core/format.dart';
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
    this.sound = '',
  });

  final String id;
  final String title;
  final String body;
  final String link;
  final String kind;
  final double? progress; // 0..1 for case stage notifications
  final String stageLabel;
  final String eventType;

  /// The sound the office chose for this category (`notification_templates`).
  ///
  /// Empty means "the app's own default", `silent` means the office muted this
  /// category, anything else is a bundled raw resource name. It only decides the
  /// channel the tray notification posts on; it never blocks the notice.
  final String sound;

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
  static final FlutterLocalNotificationsPlugin _plugin = FlutterLocalNotificationsPlugin();
  static bool _ready = false;
  static void Function(String link)? onTapLink;

  // v3: v2 channels went out with the barely-audible sounds, and Android
  // keeps a channel's sound forever — so rather than argue with the phone's
  // memory, the loud chimes get fresh ids.
  static const _requestsChannel = 'pishkan_requests_v4';
  static const _messagesChannel = 'pishkan_messages_v4';
  static const _announcementChannel = 'pishkan_stories_v4';
  static const _invoiceChannel = 'pishkan_invoices_v4';
  static const _generalChannel = 'pishkan_general_v4';

  static String? _pendingLaunchPayload;

  static Future<void> init() async {
    if (_ready) return;
    // Best-effort only: notifications must never block or crash app start.
    try {
      const androidInit = AndroidInitializationSettings('ic_stat_pishkan');
      await _plugin.initialize(
        const InitializationSettings(android: androidInit),
        onDidReceiveNotificationResponse: (response) {
          final payload = response.payload ?? '';
          if (payload.isNotEmpty) onTapLink?.call(payload);
        },
      );
      // Cold start from a tray notification: remember where to deep-link once
      // the shell is mounted.
      final launch = await _plugin.getNotificationAppLaunchDetails();
      final response = launch?.notificationResponse;
      if (launch?.didNotificationLaunchApp == true && response != null) {
        _pendingLaunchPayload = response.payload;
      }
      _ready = true;
      // Register the channels up front. Android fixes a channel's importance
      // and sound the first time it is created and silently ignores later
      // changes, so a channel that only ever appears on the first notification
      // can end up muted for good. Creating them at start makes the sound a
      // one-time decision we control instead of a race with the first event.
      await _createChannels();
    } catch (_) {
      // Leave _ready=false so a later call can retry.
    }
  }

  /// Every channel, declared before it is first used.
  ///
  /// The v2 channels are retired on the Kotlin side (`PushRenderer.retireLegacyChannels`),
  /// which runs on every process start: the plugin's channel-deletion API is
  /// not verified against every supported release of
  /// `flutter_local_notifications`, and a call that does not exist there would
  /// be a compile error, not a runtime shrug.
  static Future<void> _createChannels() async {
    final android = _plugin
        .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
    if (android == null) return;
    const channels = <(String, String, String, String)>[
      (_requestsChannel, 'تغییرات پرونده‌ها', 'مرحلهٔ تازهٔ درخواست‌ها همراه نوار پیشرفت', 'notify_warm_rise'),
      (_messagesChannel, 'پیام‌ها', 'پاسخ‌های گفتگو و تیکت پشتیبانی', 'notify_warm_rise'),
      (_announcementChannel, 'اطلاعیه‌ها و بنرها', 'بنر و اطلاعیهٔ تازهٔ دفتر', 'notify_warm_rise'),
      (_invoiceChannel, 'فاکتورها', 'فاکتورها و وضعیت پرداخت', 'notify_warm_rise'),
      (_generalChannel, 'اطلاع‌رسانی سامانه', 'اعلان‌های عمومی تک پیشخوان', 'notify_warm_rise'),
    ];
    for (final (id, name, description, sound) in channels) {
      await android.createNotificationChannel(AndroidNotificationChannel(
        id,
        name,
        description: description,
        importance: Importance.high,
        playSound: true,
        sound: RawResourceAndroidNotificationSound(sound),
        enableVibration: true,
      ));
    }
  }

  /// The deep-link of the notification that cold-started the app, once.
  static String? takePendingLaunchPayload() {
    final pending = _pendingLaunchPayload;
    _pendingLaunchPayload = null;
    return pending;
  }

  static Future<void> requestPermission() async {
    await init();
    final android = _plugin.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
    await android?.requestNotificationsPermission();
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
      sound: asStr(item['sound']),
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
      sound: event.sound,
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

  /// Sounds this build ships, so a value from the network cannot create channels.
  static const _knownSounds = <String>{
    'notify_warm_rise', 'notice_soft', 'message_soft', 'invoice_soft', 'action_success', 'action_error',
  };

  /// The channel to post on, taking the office's sound choice into account.
  ///
  /// Android fixes a channel's sound when it is created, so the choice is applied
  /// by using a channel per (category, sound) — created lazily and only for a
  /// sound this build actually ships. Anything unexpected keeps the category
  /// channel, because a notice with the wrong ring is better than no notice.
  static Future<String> _channelForSound(
    String baseChannel,
    String name,
    String description,
    String sound,
  ) async {
    if (sound.isEmpty) return baseChannel;
    final silent = sound == 'silent';
    if (!silent && !_knownSounds.contains(sound)) return baseChannel;
    final id = silent ? '${baseChannel}_silent' : '${baseChannel}_snd_$sound';
    try {
      final android = _plugin
          .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
      await android?.createNotificationChannel(AndroidNotificationChannel(
        id,
        silent ? '$name (بی‌صدا)' : '$name ($sound)',
        description: description,
        importance: Importance.high,
        playSound: !silent,
        sound: silent ? null : RawResourceAndroidNotificationSound(sound),
        enableVibration: !silent,
      ));
      return id;
    } catch (_) {
      return baseChannel;
    }
  }

  static Future<void> _showSystem(AppNotificationEvent event) async {
    final tag = event.notificationTag(session.serverUrl, session.userId);
    final notificationId = await _notificationId(tag);
    final (channelId, channelName, channelDescription, sound) = switch ((event.isBanner, event.isMessage, event.isInvoice, event.requestId != null)) {
      (true, _, _, _) => (_announcementChannel, 'اطلاعیه‌ها و بنرها', 'بنر و اطلاعیهٔ تازهٔ دفتر', 'notify_warm_rise'),
      (_, true, _, _) => (_messagesChannel, 'پیام‌ها', 'پاسخ‌های گفتگو و تیکت پشتیبانی', 'notify_warm_rise'),
      (_, _, true, _) => (_invoiceChannel, 'فاکتورها', 'فاکتورها و وضعیت پرداخت', 'notify_warm_rise'),
      (_, _, _, true) => (_requestsChannel, 'تغییرات پرونده‌ها', 'مرحلهٔ تازهٔ درخواست‌ها همراه نوار پیشرفت', 'notify_warm_rise'),
      _ => (_generalChannel, 'اطلاع‌رسانی سامانه', 'اعلان‌های عمومی تک پیشخوان', 'notify_warm_rise'),
    };
    final effectiveChannel = await _channelForSound(channelId, channelName, channelDescription, event.sound);
    final progressValue = event.progress == null ? 0 : (event.progress! * 100).round();
    final bodyText = event.progress == null
        ? event.body
        : '${event.body.isEmpty ? '' : '${event.body}\n'}مرحلهٔ فعلی: ${event.stageLabel} (٪${faDigits(progressValue)})';
    final details = AndroidNotificationDetails(
      effectiveChannel,
      channelName,
      channelDescription: channelDescription,
      importance: Importance.high,
      priority: Priority.high,
      icon: 'ic_stat_pishkan',
      largeIcon: const DrawableResourceAndroidBitmap('ic_notif_large'),
      tag: tag,
      playSound: true,
      sound: RawResourceAndroidNotificationSound(sound),
      onlyAlertOnce: event.isDocumentApproval,
      color: PishkanColors.primary,
      showProgress: event.progress != null,
      maxProgress: 100,
      progress: progressValue,
      indeterminate: false,
      styleInformation: BigTextStyleInformation(bodyText),
      ticker: event.title,
    );
    await _plugin.show(
      notificationId,
      event.title,
      event.body.isEmpty ? event.stageLabel : event.body,
      NotificationDetails(android: details),
      payload: event.link,
    );
  }
}

/// WorkManager entry point — must stay a top-level function.
@pragma('vm:entry-point')
void notificationCallbackDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    try {
      WidgetsFlutterBinding.ensureInitialized();
      await SessionStore.instance.load();
      await NotifierService.checkForUpdates(systemNotifications: true);
    } catch (_) {
      // Swallowed on purpose: `return false` below would ask WorkManager to
      // retry with its own backoff, and a retry is a second chain link, which
      // is how a flaky network turns into two checks racing each other.
    } finally {
      // Queue the next link whether this run succeeded or not. Ending the
      // chain on a failure is the failure mode where notifications stop and
      // never come back.
      await scheduleNextNotificationCheck();
    }
    return true;
  });
}

/// How long after a check the next one is queued.
///
/// This is a **one-off** task that re-queues itself, not a periodic one. That
/// distinction is the whole point: Android only guarantees a 15-minute floor
/// for `registerPeriodicTask`, and in Doze it stretches well beyond that, which
/// is why a case update could sit unnoticed for an hour. A one-off task chained
/// from the end of the previous one has no floor, so the check can genuinely run
/// closer to three minutes. The periodic task stays registered underneath as
/// the safety net for the case where Android kills the chain.
const notificationPollInterval = Duration(minutes: 3);

/// The one-off task name. Stable, because re-registering under the same name is
/// what keeps exactly one link of the chain alive.
const _chainTaskName = 'pishkan-notification-chain';

/// Queue the next link of the one-off chain.
///
/// Called at the end of every run, including a failing one: a network blip must
/// not end the chain, because that is indistinguishable from "notifications
/// stopped" to the customer.
Future<void> scheduleNextNotificationCheck() async {
  try {
    await Workmanager().registerOneOffTask(
      _chainTaskName,
      'pishkanNotificationPoll',
      initialDelay: notificationPollInterval,
      constraints: Constraints(networkType: NetworkType.connected),
      existingWorkPolicy: ExistingWorkPolicy.replace,
    );
  } catch (_) {
    // The periodic task is still there; losing the fast chain degrades speed.
  }
}

/// Register the 15-minute background check (minimum allowed by Android).
Future<void> ensureBackgroundPolling() async {
  try {
    await Workmanager().initialize(notificationCallbackDispatcher);
    // Start the fast chain on top of the periodic floor.
    await scheduleNextNotificationCheck();
    await Workmanager().registerPeriodicTask(
      'pishkan-notification-poll',
      'pishkanNotificationPoll',
      frequency: const Duration(minutes: 15),
      // Do not run the moment the app starts: the foreground timer is already
      // polling, and a burst of requests on open is what made the first
      // notification late. Two minutes gives the UI time to finish loading.
      initialDelay: const Duration(minutes: 2),
      constraints: Constraints(networkType: NetworkType.connected),
      // `update` instead of `keep`: with `keep`, a schedule registered by an
      // older build survives an upgrade with its old constraints, so a fix to
      // the polling never reaches a phone that already ran the old version.
      existingWorkPolicy: ExistingPeriodicWorkPolicy.update,
      backoffPolicy: BackoffPolicy.exponential,
      backoffPolicyDelay: const Duration(minutes: 5),
    );
  } catch (_) {
    // Background polling is an enhancement; the foreground timer still runs.
  }
}

