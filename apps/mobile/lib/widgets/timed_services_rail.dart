import 'dart:async';

import 'package:flutter/material.dart';

import '../core/format.dart';
import '../models/models.dart';
import '../services/services.dart' show api;

class TimedServicesRail extends StatelessWidget {
  const TimedServicesRail({super.key, required this.items, required this.onTap, this.onViewAll});
  final List<TimedService> items;
  final ValueChanged<TimedService> onTap;
  final VoidCallback? onViewAll;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Padding(
        padding: const EdgeInsetsDirectional.only(bottom: 11, start: 2, end: 2),
        child: Row(children: [
          Container(width: 4, height: 20, decoration: BoxDecoration(color: theme.colorScheme.primary, borderRadius: BorderRadius.circular(8))),
          const SizedBox(width: 8),
          Text('مهلت‌های مهم', style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w900)),
          const Spacer(),
          if (onViewAll != null)
            Material(
              color: theme.colorScheme.primary.withOpacity(.12),
              borderRadius: BorderRadius.circular(24),
              child: InkWell(
                onTap: () => onViewAll?.call(),
                borderRadius: BorderRadius.circular(24),
                child: Padding(
                  padding: const EdgeInsetsDirectional.fromSTEB(10, 6, 12, 6),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Text('مشاهده همه', style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.primary, fontWeight: FontWeight.w800)),
                    const SizedBox(width: 3),
                    Icon(Icons.chevron_left_rounded, size: 15, color: theme.colorScheme.primary),
                  ]),
                ),
              ),
            ),
        ]),
      ),
      SizedBox(
        height: 144,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          reverse: true,
          physics: const BouncingScrollPhysics(),
          padding: const EdgeInsetsDirectional.only(start: 2, end: 2, bottom: 3),
          itemCount: items.length,
          separatorBuilder: (_, _) => const SizedBox(width: 13),
          itemBuilder: (context, index) => _TimedBubble(item: items[index], onTap: () => onTap(items[index])),
        ),
      ),
    ]);
  }
}

class _TimedBubble extends StatefulWidget {
  const _TimedBubble({required this.item, required this.onTap});
  final TimedService item;
  final VoidCallback onTap;

  @override
  State<_TimedBubble> createState() => _TimedBubbleState();
}

class _TimedBubbleState extends State<_TimedBubble> {
  Timer? _ticker;
  late DateTime _deviceAnchor;
  DateTime get _syncedNow => widget.item.serverNow.add(DateTime.now().toUtc().difference(_deviceAnchor));
  bool get _ended => widget.item.status == 'ended' || (widget.item.endsAt != null && !_syncedNow.isBefore(widget.item.endsAt!));
  bool get _scheduled => widget.item.status == 'scheduled' && widget.item.startsAt != null && _syncedNow.isBefore(widget.item.startsAt!);

  @override
  void initState() { super.initState(); _deviceAnchor = DateTime.now().toUtc(); _ticker = Timer.periodic(const Duration(seconds: 1), (_) { if (mounted) setState(() {}); }); }
  @override
  void didUpdateWidget(covariant _TimedBubble oldWidget) { super.didUpdateWidget(oldWidget); if (oldWidget.item.serverNow != widget.item.serverNow) _deviceAnchor = DateTime.now().toUtc(); }
  @override
  void dispose() { _ticker?.cancel(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final target = _scheduled ? item.startsAt : item.endsAt;
    final end = item.endsAt;
    final start = item.startsAt;
    final remaining = target == null ? Duration.zero : target.difference(_syncedNow);
    final total = _scheduled && start != null
        ? start.difference(widget.item.serverNow).inMilliseconds
        : (start != null && end != null) ? end.difference(start).inMilliseconds : 0;
    final fraction = _ended || total <= 0 ? 0.0 : (remaining.inMilliseconds / total).clamp(0.0, 1.0).toDouble();
    final appearance = item.appearance;
    Color parse(String key, Color fallback) {
      final raw = appearance[key]?.toString() ?? '';
      final value = int.tryParse(raw.replaceFirst('#', ''), radix: 16);
      if (value == null) return fallback;
      return Color(raw.replaceFirst('#', '').length <= 6 ? 0xff000000 | value : value);
    }
    final accent = _ended ? parse('endedColor', const Color(0xff9aa6b7)) : _scheduled
        ? parse('scheduledColor', const Color(0xffa855f7))
        : parse('activeColor', const Color(0xff00d9ff));
    final pulse = _syncedNow.second.isEven ? .34 : .56;
    final diameter = (appearance['circleSize'] is num ? (appearance['circleSize'] as num).toDouble() : 78.0).clamp(62.0, 112.0).toDouble();
    final ring = (appearance['ringWidth'] is num ? (appearance['ringWidth'] as num).toDouble() : 4.0).clamp(2.0, 10.0).toDouble();
    final hours = remaining.inHours;
    final timerFormat = item.raw['timerFormat']?.toString() ?? 'days_hours_minutes_seconds';
    final compactClock = '${faDigits(hours)}:${faDigits(remaining.inMinutes.remainder(60).toString().padLeft(2, '0'))}:${faDigits(remaining.inSeconds.remainder(60).toString().padLeft(2, '0'))}';
    final timer = _ended ? 'پایان مهلت' : _scheduled ? 'شروع در ${faDigits(remaining.inDays)} روز و $compactClock'
        : timerFormat == 'days_hours' ? '${faDigits(remaining.inDays)} روز و ${faDigits(hours % 24)} ساعت'
        : timerFormat == 'hours_minutes' ? '${faDigits(hours)} ساعت و ${faDigits(remaining.inMinutes.remainder(60))} دقیقه'
        : remaining.inDays > 0 ? '${faDigits(remaining.inDays)} روز و $compactClock' : compactClock;
    final bg = parse(Theme.of(context).brightness == Brightness.dark ? 'darkBackground' : 'lightBackground', Theme.of(context).colorScheme.surface);

    return SizedBox(width: (diameter + 16).clamp(91.0, 128.0).toDouble(), child: Semantics(
      button: true,
      label: '${item.title}، $timer',
      child: InkWell(
        onTap: widget.onTap,
        borderRadius: BorderRadius.circular(20),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Container(
            width: diameter + 12,
            height: diameter + 12,
            decoration: BoxDecoration(color: bg, shape: BoxShape.circle, boxShadow: [BoxShadow(color: accent.withOpacity(_ended ? .10 : pulse), blurRadius: _ended ? 10 : 26, spreadRadius: _ended ? 1 : 3.5)]),
            child: Stack(alignment: Alignment.center, children: [
              SizedBox(width: diameter + 10, height: diameter + 10, child: CircularProgressIndicator(
                value: fraction, strokeWidth: ring + 1.5, strokeCap: StrokeCap.round,
                backgroundColor: Theme.of(context).colorScheme.outlineVariant.withOpacity(.38),
                valueColor: AlwaysStoppedAnimation(accent),
              )),
              ClipOval(child: SizedBox(width: diameter - 2, height: diameter - 2, child: item.imageUrl.isEmpty
                  ? Icon(Icons.schedule_rounded, size: 30, color: accent)
                  : Image.network(api.absolute(item.imageUrl), fit: BoxFit.cover,
                      errorBuilder: (_, _, _) {
                        final asset = switch (item.slug) {
                          'kala-barg-credit-inquiry' || 'subsidy-status-inquiry' => 'kalabargah.webp',
                          'sejam-edit' => 'sejam.webp',
                          'irankhodro-car-registration' || 'scrap-car-replacement' => 'car-call.webp',
                          'education-ministry-recruitment' || 'gov-employment-exam' => 'recruitment.webp',
                          'teacher-qualification-appeal' => 'teacher-appeal.webp',
                          _ => null,
                        };
                        return asset == null
                            ? Icon(Icons.schedule_rounded, size: 30, color: accent)
                            : Image.asset('assets/timed_services/$asset', fit: BoxFit.cover,
                                errorBuilder: (_, _, _) => Icon(Icons.schedule_rounded, size: 30, color: accent));
                      })),
              if (_ended) Positioned.fill(child: DecoratedBox(decoration: BoxDecoration(color: Colors.black.withOpacity(.28), shape: BoxShape.circle))),
              // Keep the service artwork readable in the centre; the deadline
              // is a small pill at the edge of the coloured countdown ring.
              Positioned(
                top: 3,
                child: Container(
                  constraints: const BoxConstraints(maxWidth: 82),
                  padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                  decoration: BoxDecoration(
                    color: _ended ? const Color(0xff64748b) : Color.alphaBlend(Colors.black.withOpacity(.34), accent),
                    borderRadius: BorderRadius.circular(20),
                    boxShadow: [BoxShadow(color: Colors.black.withOpacity(.25), blurRadius: 5, offset: const Offset(0, 2))],
                  ),
                  child: Text(
                    _ended ? 'پایان‌یافته' : _scheduled ? 'شروع در ${faDigits(remaining.inDays)} روز' : remaining.inDays > 0 ? '${faDigits(remaining.inDays)} روز مانده' : compactClock,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: Colors.white, fontSize: 8, fontWeight: FontWeight.w900),
                  ),
                ),
              ),
              if (item.raw['isTestData'] == true) Positioned(bottom: 3, child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(color: Colors.amber.shade100, borderRadius: BorderRadius.circular(20)),
                child: Text('آزمایشی', style: TextStyle(fontSize: 8, fontWeight: FontWeight.w900, color: Colors.brown.shade800)),
              )),
            ]),
          ),
          const SizedBox(height: 7),
          Text(item.title, maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.labelSmall?.copyWith(fontSize: 10.5, fontWeight: FontWeight.w800, color: _ended ? Theme.of(context).colorScheme.onSurfaceVariant : null)),
          const SizedBox(height: 2),
          Text(_ended ? 'پایان‌یافته' : _scheduled ? 'شروع‌نشده' : 'در حال اجرا', maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.labelSmall?.copyWith(fontSize: 9, fontWeight: FontWeight.w900, color: accent)),
        ]),
      ),
    ));
  }
}
