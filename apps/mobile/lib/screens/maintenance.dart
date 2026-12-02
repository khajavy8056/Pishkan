import 'dart:async';

import 'package:flutter/material.dart';

import '../core/format.dart';
import '../core/maintenance.dart';
import 'splash.dart';

/// Full-screen holding page for when `pishkan maintenance on` is armed.
///
/// The web twin is `maintenance.html` (navy card, gear emblem, LTR countdown
/// cells). This is the same message in Android's own form: a native screen the
/// customer lands on after the splash instead of a hung app or an error toast.
/// It says WHY the connection failed — the site is deliberately closed for an
/// update — and counts down to the announced return time, then quietly
/// re-probes every 20 seconds and hands back to the splash once the gate
/// disarms.
class MaintenanceScreen extends StatefulWidget {
  const MaintenanceScreen({super.key, required this.info});

  final MaintenanceInfo info;

  @override
  State<MaintenanceScreen> createState() => _MaintenanceScreenState();
}

class _MaintenanceScreenState extends State<MaintenanceScreen> with SingleTickerProviderStateMixin {
  Timer? _ticker;
  Timer? _reprobe;
  bool _checking = false;
  late final AnimationController _gear = AnimationController(vsync: this, duration: const Duration(seconds: 10))..repeat();

  /// Latch so a late re-probe cannot re-trigger navigation after the screen is
  /// already leaving (or after the customer popped it).
  bool _navigating = false;

  DateTime get _now => DateTime.now();

  Duration? get _remaining {
    final until = widget.info.until;
    if (until == null) return null;
    final diff = until.difference(_now);
    return diff.isNegative ? Duration.zero : diff;
  }

  bool get _expired => widget.info.until != null && _now.isAfter(widget.info.until!);

  /// Share of the announced window still left, for the hairline progress bar.
  double? get _progress {
    final until = widget.info.until;
    final since = widget.info.since;
    if (until == null || since == null || !until.isAfter(since)) return null;
    final total = until.difference(since).inMilliseconds;
    final left = until.difference(_now).inMilliseconds.clamp(0, total);
    return total == 0 ? 0.0 : left / total;
  }

  @override
  void initState() {
    super.initState();
    _ticker = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() {});
    });
    _reprobe = Timer.periodic(const Duration(seconds: 20), (_) => _reProbe());
  }

  @override
  void dispose() {
    _ticker?.cancel();
    _reprobe?.cancel();
    _gear.dispose();
    super.dispose();
  }

  Future<void> _reProbe() async {
    if (_checking || _navigating) return;
    setState(() => _checking = true);
    final result = await probeMaintenance();
    if (!mounted) return;
    if (result.state == MaintenanceState.disarmed) {
      _navigating = true;
      Navigator.of(context).pushReplacement(MaterialPageRoute(builder: (_) => const SplashScreen()));
      return;
    }
    setState(() => _checking = false);
  }

  @override
  Widget build(BuildContext context) {
    final info = widget.info;
    final remaining = _remaining;
    return Directionality(
      textDirection: TextDirection.rtl,
      child: Scaffold(
        backgroundColor: const Color(0xFF030916),
        body: DecoratedBox(
          decoration: const BoxDecoration(
            gradient: RadialGradient(
              center: Alignment(0.8, -1.05),
              radius: 1.45,
              colors: [Color(0xFF16345E), Color(0xFF081527), Color(0xFF030916)],
              stops: [0.0, 0.52, 1.0],
            ),
          ),
          child: SafeArea(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(22, 18, 22, 26),
              children: [
                const SizedBox(height: 6),
                // Wordmark — the same «تک پیشخوان» the web holding page carries.
                Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                  Container(
                    width: 9,
                    height: 9,
                    decoration: BoxDecoration(
                      color: const Color(0xFF38BDF8),
                      shape: BoxShape.circle,
                      boxShadow: [BoxShadow(color: const Color(0xFF38BDF8).withValues(alpha: 0.65), blurRadius: 8, spreadRadius: 2)],
                    ),
                  ),
                  const SizedBox(width: 8),
                  const Text('تک پیشخوان', style: TextStyle(color: Color(0xFFF4C465), fontWeight: FontWeight.w800, fontSize: 13, letterSpacing: 1.2)),
                ]),
                const SizedBox(height: 18),
                // Emblem — two counter-rotating gears, matching the web page.
                Center(
                  child: SizedBox(
                    width: 96,
                    height: 88,
                    child: Stack(alignment: Alignment.center, children: [
                      Positioned(
                        right: 4,
                        child: RotationTransition(
                          turns: _gear,
                          child: const Icon(Icons.settings_rounded, size: 74, color: Color(0xFF38BDF8)),
                        ),
                      ),
                      Positioned(
                        left: 0,
                        bottom: 0,
                        child: RotationTransition(
                          turns: ReverseAnimation(_gear),
                          child: const Icon(Icons.settings_rounded, size: 38, color: Color(0xFFF4C465)),
                        ),
                      ),
                    ]),
                  ),
                ),
                const SizedBox(height: 16),
                const Text(
                  'سامانه در حال به‌روزرسانی است',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Color(0xFFF4F9FF), fontSize: 22, fontWeight: FontWeight.w800, height: 1.7),
                ),
                const SizedBox(height: 2),
                const Text(
                  'در حال اعمال نسخهٔ تازه هستیم؛ چند دقیقهٔ دیگر برمی‌گردیم.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Color(0xFF7FD4FF), fontSize: 13, fontWeight: FontWeight.w600, height: 1.9),
                ),
                const SizedBox(height: 10),
                // The reason the connection failed — spelled out, not implied.
                Container(
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                  decoration: BoxDecoration(
                    color: const Color(0xFF2A1F0C).withValues(alpha: 0.55),
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: const Color(0xFFF4C465).withValues(alpha: 0.4)),
                  ),
                  child: const Row(children: [
                    Icon(Icons.info_outline_rounded, size: 20, color: Color(0xFFFFE2A1)),
                    SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        'دلیل قطع اتصال: همهٔ صفحات و سرویس‌های سامانه عمداً بسته شده‌اند تا به‌روزرسانی اعمال شود. اطلاعات و پرونده‌های شما محفوظ است.',
                        style: TextStyle(color: Color(0xFFFFE2A1), fontSize: 11.5, height: 2.0),
                      ),
                    ),
                  ]),
                ),
                const SizedBox(height: 18),
                if (remaining != null) ...[
                  _Countdown(remaining: remaining, expired: _expired),
                  const SizedBox(height: 8),
                  _ProgressHairline(progress: _progress),
                  const SizedBox(height: 8),
                  if (info.until != null && !_expired)
                    Text(
                      'زمان تقریبی بازگشت: ${faDate(info.until, withTime: true)}',
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: Color(0xFF8FA9CB), fontSize: 11.5, height: 1.9),
                    ),
                  if (_expired)
                    const Text(
                      'زمان اعلام‌شده گذشت؛ لحظاتی دیگر سامانه برمی‌گردد.',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: Color(0xFFFFE2A1), fontSize: 12, height: 2.0),
                    ),
                ] else ...[
                  const Text(
                    'زمان دقیق بازگشت هنوز اعلام نشده است.',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Color(0xFF8FA9CB), fontSize: 12.5, height: 2.0),
                  ),
                ],
                const SizedBox(height: 20),
                SizedBox(
                  height: 48,
                  child: FilledButton.icon(
                    onPressed: _checking ? null : _reProbe,
                    style: FilledButton.styleFrom(
                      backgroundColor: const Color(0xFFF4C465),
                      foregroundColor: const Color(0xFF241703),
                      disabledBackgroundColor: const Color(0xFF8A6F36),
                      disabledForegroundColor: const Color(0xFF241703),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                    ),
                    icon: _checking
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Color(0xFF241703)))
                        : const Icon(Icons.refresh_rounded, size: 20),
                    label: Text(_checking ? 'در حال بررسی…' : 'تلاش دوباره', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14)),
                  ),
                ),
                const SizedBox(height: 10),
                const Text(
                  'به‌محض پایان به‌روزرسانی، این صفحه خودکار بسته می‌شود.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Color(0xFF546C92), fontSize: 10.5, height: 1.9),
                ),
                const SizedBox(height: 14),
                const Text(
                  'تک پیشخوان — پل ارتباطی خدمات دولت الکترونیک',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Color(0xFF3A507A), fontSize: 10.5, letterSpacing: 0.4),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Four LTR cells — days / hours / minutes / seconds — like the web page,
/// in tabular Persian digits.
class _Countdown extends StatelessWidget {
  const _Countdown({required this.remaining, required this.expired});

  final Duration remaining;
  final bool expired;

  @override
  Widget build(BuildContext context) {
    if (expired) {
      return const SizedBox.shrink();
    }
    String two(int value) => faDigits(value.toString().padLeft(2, '0'));
    final cells = <(String, String)>[
      (two(remaining.inDays), 'روز'),
      (two(remaining.inHours.remainder(24)), 'ساعت'),
      (two(remaining.inMinutes.remainder(60)), 'دقیقه'),
      (two(remaining.inSeconds.remainder(60)), 'ثانیه'),
    ];
    return Directionality(
      textDirection: TextDirection.ltr,
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          for (final cell in cells) ...[
            _Cell(value: cell.$1, label: cell.$2),
            if (cell != cells.last) const SizedBox(width: 10),
          ],
        ],
      ),
    );
  }
}

class _Cell extends StatelessWidget {
  const _Cell({required this.value, required this.label});

  final String value;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 74,
      padding: const EdgeInsets.fromLTRB(4, 10, 4, 8),
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [Color(0xBF173357), Color(0xA60B1B30)],
        ),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0x387FD4FF)),
        boxShadow: const [BoxShadow(color: Color(0x59000000), blurRadius: 18, offset: Offset(0, 8))],
      ),
      child: Column(
        children: [
          Text(
            value,
            style: const TextStyle(color: Color(0xFFEAF7FF), fontSize: 27, fontWeight: FontWeight.w700, fontFeatures: [FontFeature.tabularFigures()], shadows: [Shadow(color: Color(0x7363D2FF), blurRadius: 14)]),
          ),
          const SizedBox(height: 4),
          Text(
            label,
            style: const TextStyle(color: Color(0xFF8FA9CB), fontSize: 10.5, letterSpacing: 1.5),
          ),
        ],
      ),
    );
  }
}

class _ProgressHairline extends StatelessWidget {
  const _ProgressHairline({this.progress});

  final double? progress;

  @override
  Widget build(BuildContext context) {
    final value = progress;
    if (value == null) return const SizedBox.shrink();
    return ClipRRect(
      borderRadius: BorderRadius.circular(99),
      child: SizedBox(
        height: 5,
        child: Stack(children: [
          const ColoredBox(color: Color(0xFF132B49)),
          FractionallySizedBox(
            widthFactor: value,
            child: const DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(colors: [Color(0xFF38BDF8), Color(0xFF7FD4FF)]))),
          ),
        ]),
      ),
    );
  }
}
