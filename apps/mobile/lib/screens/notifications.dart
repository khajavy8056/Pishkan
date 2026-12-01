import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/format.dart';
import '../core/stages.dart';
import '../core/theme.dart';
import '../models/models.dart';
import '../services/services.dart';
import '../services/experts.dart';
import '../services/notifier.dart';
import '../services/push.dart';
import '../widgets/notification_card.dart';
import '../widgets/widgets.dart';
import 'notification_route.dart';

enum _NotifFilter { all, requests, messages, announcements }

/// In-app notification centre (the same feed as the web bell), styled after
/// the approved design: category chips, colorful round icons, unread dots,
/// and — for case notifications — the very stage/progress bar the customer
/// also sees in system notifications.
class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key});

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  List<Map<String, dynamic>> _items = const [];
  Map<String, ServiceRequestSummary> _requestsById = {};
  _NotifFilter _filter = _NotifFilter.all;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    // Paint the last good feed instantly (works offline), then refresh.
    if (_items.isEmpty) {
      final cached = await cachedNotifications();
      if (mounted && cached != null) {
        final list = asMapList(cached['items']);
        if (list.isNotEmpty) {
          setState(() {
            _items = list;
            _loading = false;
          });
        }
      }
    }
    try {
      final data = await fetchNotifications(limit: 80);
      final list = asMapList(data['items']);
      if (list.any((n) => asStr(n['link']).contains('requests/'))) {
        try {
          final mine = await fetchMyRequests();
          _requestsById = {for (final r in mine.items) r.id: r};
        } catch (_) {}
      }
      if (mounted) {
        setState(() {
          _items = list;
          _loading = false;
          _error = null;
        });
      }
    } on ApiException catch (error) {
      if (mounted) {
        setState(() {
          _loading = false;
          // Keep the cached feed on screen instead of an error page.
          if (_items.isEmpty) _error = error.message;
        });
      }
    }
  }

  static String? _requestIdOf(Map<String, dynamic> item) {
    final match = RegExp(r'requests/([A-Za-z0-9_-]+)').firstMatch(asStr(item['link']));
    return match?.group(1);
  }

  static bool _isAnnouncement(Map<String, dynamic> item) => asStr(item['link']) == '/app/banners';

  static bool _isMessage(Map<String, dynamic> item) {
    final link = asStr(item['link']);
    return link.contains('messages') || link.contains('support') || link.startsWith('chat:');
  }

  List<Map<String, dynamic>> get _visible {
    return switch (_filter) {
      _NotifFilter.all => _items,
      _NotifFilter.requests => _items.where((n) => _requestIdOf(n) != null).toList(),
      _NotifFilter.messages => _items.where(_isMessage).toList(),
      _NotifFilter.announcements => _items.where(_isAnnouncement).toList(),
    };
  }

  Future<void> _open(Map<String, dynamic> item) async {
    final id = asStr(item['id']);
    if (asStr(item['readAt']).isEmpty && id.isNotEmpty) {
      try {
        await markNotificationRead(id);
        if (mounted) {
          setState(() {
            _items = _items.map((n) => asStr(n['id']) == id ? {...n, 'readAt': 'now'} : n).toList();
          });
        }
      } catch (_) {
        // Do not pretend the server recorded a read while offline.
      }
    }
    if (!mounted) return;
    openCustomerNotification(context, asStr(item['link']));
  }

  @override
  Widget build(BuildContext context) {
    final hasUnread = _items.any((n) => asStr(n['readAt']).isEmpty);
    return Scaffold(
      appBar: AppBar(
        title: const Text('اعلان‌ها'),
        actions: [
          if (hasUnread)
            TextButton(
              onPressed: () async {
                await markAllNotificationsRead();
                _load();
              },
              child: const Text('خواندن همه'),
            ),
        ],
      ),
      body: Column(
        children: [
          if (_loading)
            const Expanded(child: LoadingView())
          else if (_error != null)
            Expanded(child: ErrorView(message: _error!, onRetry: _load))
          else if (_items.isEmpty) ... [
            Expanded(
              child: const EmptyView(icon: Icons.notifications_none_rounded, title: 'اعلانی ندارید', hint: 'تغییر وضعیت پرونده‌ها، پاسخ کارشناس، اطلاعیهٔ تازه و رسید پرداخت‌ها همین‌جا اطلاع‌رسانی می‌شود.'),
            ),
          ] else ... [
            _chips(),
            Expanded(
              child: _visible.isEmpty
                  ? const EmptyView(icon: Icons.filter_alt_off_rounded, title: 'در این دسته اعلانی نیست', hint: 'دستهٔ دیگری را انتخاب کنید.')
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView.separated(
                        padding: const EdgeInsets.fromLTRB(16, 6, 16, 12),
                        itemCount: _visible.length,
                        separatorBuilder: (_, _) => const SizedBox(height: 9),
                        itemBuilder: (_, index) => _card(_visible[index]),
                      ),
                    ),
            ),
          ],
          // The «کارشناسان آنلاین» notice lives below everything, in every
          // state: it is the one notification the app deliberately keeps,
          // and this is where the customer turns it off for good.
          const _ExpertsOnlineCard(),
        ],
      ),
    );
  }

  Widget _chips() {
    Widget chip(_NotifFilter value, String label, IconData icon) {
      final active = _filter == value;
      return Padding(
        padding: const EdgeInsets.only(left: 8),
        child: ChoiceChip(
          selected: active,
          avatar: Icon(icon, size: 16, color: active ? Colors.white : PishkanColors.primary),
          label: Text(label, style: TextStyle(fontSize: 12, fontWeight: active ? FontWeight.w800 : FontWeight.w600, color: active ? Colors.white : context.ink)),
          selectedColor: PishkanColors.primary,
          backgroundColor: context.surface,
          side: BorderSide(color: active ? PishkanColors.primary : context.hairline),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(999)),
          onSelected: (_) => setState(() => _filter = value),
        ),
      );
    }

    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
      child: Row(children: [
        chip(_NotifFilter.all, 'همه', Icons.notifications_rounded),
        chip(_NotifFilter.requests, 'پرونده‌ها', Icons.timeline_rounded),
        chip(_NotifFilter.messages, 'پیام‌ها', Icons.chat_rounded),
        chip(_NotifFilter.announcements, 'اطلاعیه‌ها', Icons.campaign_rounded),
      ]),
    );
  }

  Widget _card(Map<String, dynamic> item) {
    final unread = asStr(item['readAt']).isEmpty;
    final requestId = _requestIdOf(item);
    final request = requestId == null ? null : _requestsById[requestId];
    // Progress comes from the case itself, not from the notification row: the
    // row records the stage that fired, while the case knows how far along it
    // is *now*, which is what a progress bar should show.
    final progress = request == null ? null : caseProgress(status: request.status, workBucket: request.workBucket);

    final event = AppNotificationEvent(
      id: asStr(item['id']),
      title: asStr(item['title']),
      body: asStr(item['body']),
      link: asStr(item['link']),
      kind: asStr(item['kind']),
      eventType: asStr(item['eventType']),
      progress: progress?.fraction,
      stageLabel: progress?.currentLabel ?? '',
    );

    return Stack(children: [
      PishkanNotificationCard(
        event: event,
        compact: false,
        timeLabel: faDate(item['createdAt'], withTime: true),
        onTap: () => _open(item),
      ),
      if (unread)
        Positioned(top: 10, left: 10, child: UnreadPip()),
    ]);
  }
}


/// The «کارشناسان آنلاین» switch — the companion notice whose presence keeps
/// the live channel open while the app is closed.
///
/// Stated as an offer, not a warning: the toggle is symmetric, the effect of
/// each position is written under it in plain words, and «ثبت دوبارهٔ این
/// گوشی» lives right here because the admin panel's «هیچ گوشی ثبت‌شده‌ای
/// ندارد» was exactly the failure this screen could not explain before.
class _ExpertsOnlineCard extends StatefulWidget {
  const _ExpertsOnlineCard();

  @override
  State<_ExpertsOnlineCard> createState() => _ExpertsOnlineCardState();
}

class _ExpertsOnlineCardState extends State<_ExpertsOnlineCard> {
  _ExpertsCardState? _state;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _refresh();
  }

  Future<void> _refresh() async {
    final experts = await ExpertsOnlineService.state();
    int? devices;
    try {
      final data = await api.getData('/api/push/devices/status');
      final raw = data is Map ? data['devices'] : null;
      if (raw is num) devices = raw.toInt();
    } catch (_) {
      // Registration count is informative, never blocking.
    }
    // The one thing the admin panel cannot see from its side: *why* this
    // phone is not in the registry. Kept on disk by PushService, shown here.
    final lastError = await PushService.lastError();
    if (!mounted) return;
    setState(() => _state = _ExpertsCardState(enabled: experts.enabled, devices: devices, lastError: lastError));
  }

  Future<void> _setEnabled(bool value) async {
    setState(() => _busy = true);
    final result = await ExpertsOnlineService.setEnabled(value);
    if (!mounted) return;
    setState(() {
      _busy = false;
      _state = _ExpertsCardState(enabled: result.enabled, devices: _state?.devices, lastError: _state?.lastError);
    });
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(value
          ? 'اعلان «کارشناسان آنلاین» فعال شد؛ حتی وقتی برنامه بسته است این اعلان در نوار می‌ماند.'
          : 'اعلان «کارشناسان آنلاین» خاموش شد. بررسی دوره‌ای (هر چند دقیقه) همچنان اعلان‌ها را می‌آورد.'),
    ));
  }

  Future<void> _reRegister() async {
    setState(() => _busy = true);
    await PushService.refreshToken();
    await _refresh();
    if (!mounted) return;
    setState(() => _busy = false);
    final devices = _state?.devices;
    final lastError = _state?.lastError;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      behavior: SnackBarBehavior.floating,
      content: Text(devices != null && devices > 0
          ? 'این گوشی ثبت شد؛ از این پس اعلان لحظه‌ای هنگام بسته‌بودن برنامه هم می‌رسد.'
          : lastError != null && lastError.isNotEmpty
              ? 'ثبت این گوشی انجام نشد: $lastError'
              : 'ثبت این گوشی انجام نشد. برنامه را با VPN روشن دوباره باز کنید و مطمئن شوید گوگل روی گوشی فعال است.'),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final dark = context.isDark;
    final state = _state;
    final enabled = state?.enabled ?? true;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 2, 16, 14),
      child: Container(
        decoration: BoxDecoration(
          color: dark ? const Color(0xFF17233A) : const Color(0xFFF4F7FC),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: dark ? const Color(0xFF27395A) : const Color(0xFFE3EAF6)),
        ),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(
                color: PishkanColors.primary.withOpacity(0.12),
                shape: BoxShape.circle,
              ),
              child: const Icon(Icons.support_agent_rounded, color: PishkanColors.primary, size: 22),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('اعلان همیشگیِ کارشناسان', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 13)),
                  const SizedBox(height: 2),
                  Text('تک پیشخوان: کارشناسان آنلاین پاسخگوی سوالات شما هستند',
                      style: TextStyle(fontSize: 11, height: 1.5, color: context.ink.withOpacity(0.82))),
                  const SizedBox(height: 4),
                  Text(
                    'با بسته‌شدن برنامه هم در نوار می‌ماند؛ با کشیدنش به سمت چپ دیگر نشان داده نمی‌شود.',
                    style: TextStyle(fontSize: 10.5, height: 1.6, color: context.inkMuted),
                  ),
                  if (state?.lastError != null && state!.lastError!.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text(
                      'آخرین خطای ثبت این گوشی: ${state.lastError}',
                      style: TextStyle(fontSize: 9.5, height: 1.5, color: context.isDark ? const Color(0xFFFFB4A2) : const Color(0xFFB3401E)),
                    ),
                  ],
                  const SizedBox(height: 6),
                  Row(
                    children: [
                      Text(
                        state == null ? 'در حال بررسی…'
                            : state.devices == null ? 'ثبت این گوشی برای اعلان: نامشخص'
                            : state.devices! > 0 ? 'این حساب: ${state.devices} دستگاه ثبت‌شده'
                            : 'این حساب هنوز هیچ گوشی ثبت‌شده‌ای ندارد',
                        style: TextStyle(fontSize: 10.5, color: context.inkMuted),
                      ),
                      const Spacer(),
                      TextButton(
                        onPressed: _busy ? null : _reRegister,
                        style: TextButton.styleFrom(padding: EdgeInsets.zero, minimumSize: const Size(0, 0), tapTargetSize: MaterialTapTargetSize.shrinkWrap),
                        child: const Text('ثبت دوبارهٔ این گوشی', style: TextStyle(fontSize: 10.5)),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            Switch.adaptive(
              value: enabled,
              onChanged: _busy ? null : _setEnabled,
            ),
          ],
        ),
      ),
    );
  }
}

class _ExpertsCardState {
  const _ExpertsCardState({required this.enabled, required this.devices, this.lastError});

  final bool enabled;
  final int? devices;
  final String? lastError;
}
