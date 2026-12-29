import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/format.dart';
import '../core/motion.dart';
import '../core/service_icons.dart';
import '../core/sizes.dart';
import '../core/theme.dart';
import '../models/models.dart';
import '../services/services.dart';
import '../widgets/service_art_overlay.dart';
import '../widgets/widgets.dart';
import 'request_form.dart';
import 'support.dart';
import '../core/tour.dart';

/// Service detail (approved design): banner + floating info card,
/// backend-driven tabs (توضیحات / مدارک موردنیاز / پرسش‌وپاسخ) and the
/// sticky price + «ثبت درخواست» action bar. The rich record (form,
/// documents) is refreshed from the server so the wizard always gets the
/// latest admin configuration.
class ServiceDetailScreen extends StatefulWidget {
  const ServiceDetailScreen({super.key, required this.service});

  final CatalogService service;

  @override
  State<ServiceDetailScreen> createState() => _ServiceDetailScreenState();
}

class _ServiceDetailScreenState extends State<ServiceDetailScreen> {
  int _tab = 0;
  late CatalogService _service;
  /// «خبرم کن» state for a closed deadline window (server is the source of truth).
  bool _watching = false;

  @override
  void initState() {
    super.initState();
    _service = widget.service;
    _watching = _service.watching;
    if (_service.slug.isNotEmpty) {
      fetchServiceDetail(_service.slug).then((fresh) {
        if (mounted) setState(() { _service = fresh; _watching = fresh.watching; });
      }).catchError((_) {});
    }
  }

  CatalogService get service => _service;

  @override
  Widget build(BuildContext context) {
    final art = artworkForService(service);
    return Scaffold(
      body: Stack(children: [
        CustomScrollView(slivers: [
          SliverToBoxAdapter(child: _banner(art)),
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 120),
            sliver: SliverList(
              delegate: SliverChildListDelegate([
                _tabBar(),
                const SizedBox(height: 14),
                // Tabs cross-fade: switching between توضیحات و مدارک reads as one
                // panel changing its contents, not as the page reloading.
                SoftSwitcher(
                  duration: PishkanMotion.quick,
                  child: KeyedSubtree(
                    key: ValueKey(_tab),
                    child: switch (_tab) {
                      0 => _description(),
                      1 => _documents(),
                      2 => _qa(),
                      _ => _guide(),
                    },
                  ),
                ),
              ]),
            ),
          ),
        ]),
        // The way back has to be *pinned*.
        //
        // It used to live inside the banner sliver, so the moment the customer
        // scrolled — which is the first thing they do on a long description —
        // the only visible way out of the page went off the top of the screen.
        // On Android the system back gesture hides that; on iOS, where there is
        // no such gesture in a browser-installed web app and the home indicator
        // sits exactly where the browser's own bar would be, it read as a page
        // with no exit at all.
        Positioned(top: 0, left: 0, right: 0, child: _topBar()),
      ]),
      // A bottomNavigationBar, not a bottomSheet: the sheet did not take the
      // device's gesture inset into account, so on a phone with a nav bar the
      // "ثبت درخواست" button sat underneath the system buttons. This also lets
      // the bar shrink away when the keyboard opens instead of overlapping it.
      bottomNavigationBar: _actionBar(),
    );
  }

  Widget _banner(ServiceArtwork art) {
    // The generated illustration is the default; a banner the office uploaded
    // (or a real photo URL) always wins, and the tiny legacy PNGs are ignored.
    final localArt = art.largeAssetPath.isNotEmpty ? art.largeAssetPath : art.assetPath;
    final useLocalArt = localArt.isNotEmpty && (service.bannerUrl.isEmpty || isLegacyDefaultServiceImage(service.bannerUrl));
    final hasBanner = service.bannerUrl.isNotEmpty && !useLocalArt;
    return SizedBox(
      height: 300,
      child: Stack(children: [
        Positioned.fill(
          child: hasBanner
              ? AuthImage(url: service.bannerUrl, fit: BoxFit.cover)
              // The landing half of the list's Hero: same tag, so the tile the
              // customer tapped expands into this header.
              : Hero(
                  tag: 'service-art-${service.slug}',
                  // The bundled asset paints at once and the server's copy
                  // lands on top of it: instant and replaceable at the same
                  // time, instead of a spinner on a slow connection.
                  child: useLocalArt
                      ? _illustrationBackdrop()
                      : _bannerArt(art),
                ),
        ),
        Positioned(
          left: 16,
          right: 16,
          bottom: 14,
          child: Container(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
            decoration: BoxDecoration(color: context.surface, borderRadius: BorderRadius.circular(22), boxShadow: const [BoxShadow(color: Color(0x1A0B1F3A), blurRadius: 18, offset: Offset(0, 8))]),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                IconMedallion(artwork: art, size: 46),
                const SizedBox(width: 10),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(service.title, maxLines: 2, style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16, color: context.ink)),
                  if (service.preRegistration) ...[
                    const SizedBox(height: 4),
                    const Text('پیش‌ثبت‌نام', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: Color(0xFF9D174D))),
                  ],
                  if (service.timedEnded) ...[
                    const SizedBox(height: 4),
                    const Text('مهلت پایان یافته', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: Color(0xFFBE123C))),
                  ],
                ])),
              ]),
              if (service.subtitle.isNotEmpty) ...[
                const SizedBox(height: 6),
                Text(service.subtitle, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: context.inkMuted, height: 1.7)),
              ],
              const SizedBox(height: 10),
              Wrap(spacing: 8, runSpacing: 6, children: [
                if (service.durationText.isNotEmpty) _metaChip(Icons.timer_outlined, PishkanColors.primary, 'عادی · ${faDigits(service.durationText)}'),
                if (service.urgentAvailable) _metaChip(Icons.bolt_rounded, const Color(0xFFF59E0B), service.urgentDurationText.isEmpty
                    ? 'انجام فوری دارد'
                    : 'فوری · ${faDigits(service.urgentDurationText)}'),
                if (service.categoryTitle.isNotEmpty) _metaChip(Icons.grid_view_rounded, const Color(0xFF7C3AED), service.categoryTitle),
                if (service.popular) _metaChip(Icons.local_fire_department_rounded, PishkanColors.danger, 'محبوب'),
                if (service.hasExternalCosts) _metaChip(Icons.account_balance_outlined, PishkanColors.warning, 'هزینهٔ سازمانی دارد'),
              ]),
            ]),
          ),
        ),
      ]),
    );
  }

  /// The 3D tile is a square on a studio backdrop; on a 300 px hero it is
  /// centred over a tinted wash of its own category colour instead of being
  /// stretched. The wash keeps the header calm in both themes.
  /// The header picture of a service page.
  ///
  /// This is the wide 1280px backdrop, filling the 300px banner and cropped to
  /// cover — not the square icon. It used to draw the icon at 236px in the
  /// middle of a tinted panel, which threw away the whole backdrop and left the
  /// header mostly empty.
  ///
  /// The gradient underneath stays as the last resort: if both the bundled
  /// file and the server copy are missing, the page still shows the service's
  /// own tint instead of a black rectangle.
  Widget _illustrationBackdrop() {
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: context.isDark
              ? [PishkanColors.darkSurfaceHigh, PishkanColors.darkBackground]
              : [Color.alphaBlend(artTintFor(service).withOpacity(0.16), Colors.white), PishkanColors.background],
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
        ),
      ),
      child: ServiceArtOverlay(service: service, art: artworkForService(service)),
    );
  }

  Color artTintFor(CatalogService service) => artworkForService(service).color;

  Widget _bannerArt(ServiceArtwork art) {
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: [art.color.withOpacity(0.85), art.color.withOpacity(0.55), const Color(0xFF1452D9)],
          begin: Alignment.topRight,
          end: Alignment.bottomLeft,
        ),
      ),
      child: Center(child: Icon(art.icon, size: 84, color: Colors.white)),
    );
  }

  /// Back (and share) that never scroll away.
  ///
  /// The chevron points the way the language reads: in RTL «back» is to the
  /// right, so the glyph is the forward-ios one, mirrored by the ambient
  /// direction exactly like the system's own back button.
  Widget _topBar() {
    return SafeArea(
      bottom: false,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        child: Row(children: [
          Semantics(
            button: true,
            label: 'بازگشت',
            child: _roundButton(Icons.arrow_forward_ios_rounded, () => Navigator.maybePop(context), iconSize: 18),
          ),
          const Spacer(),
          _roundButton(Icons.link_rounded, () async {
            await Clipboard.setData(ClipboardData(text: api.absolute('/services/${service.slug}')));
            if (mounted) showSnack(context, 'پیوند این خدمت کپی شد.');
          }),
        ]),
      ),
    );
  }

  Widget _roundButton(IconData icon, VoidCallback onTap, {double iconSize = 22}) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(color: Colors.white.withOpacity(0.94), shape: BoxShape.circle, boxShadow: const [BoxShadow(color: Color(0x22000000), blurRadius: 10, offset: Offset(0, 4))]),
        // The disc stays white in both themes, so the glyph stays navy.
        child: Icon(icon, color: PishkanColors.navy, size: iconSize),
      ),
    );
  }

  Widget _metaChip(IconData icon, Color color, String label) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
      decoration: BoxDecoration(color: color.withOpacity(0.11), borderRadius: BorderRadius.circular(999)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(icon, size: 15, color: color),
        const SizedBox(width: 4),
        Text(label, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: color)),
      ]),
    );
  }

  Widget _tabBar() {
    Widget tab(int index, String label) {
      final active = _tab == index;
      return Expanded(
        child: GestureDetector(
          onTap: () => setState(() => _tab = index),
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 160),
            padding: const EdgeInsets.symmetric(vertical: 10),
            decoration: BoxDecoration(
              color: active ? PishkanColors.primary : Colors.transparent,
              borderRadius: BorderRadius.circular(999),
              boxShadow: active ? [BoxShadow(color: PishkanColors.primary.withOpacity(0.3), blurRadius: 8, offset: const Offset(0, 3))] : null,
            ),
            child: Text(label, textAlign: TextAlign.center, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w800, color: active ? Colors.white : context.ink)),
          ),
        ),
      );
    }

    return Container(
      padding: const EdgeInsets.all(5),
      decoration: BoxDecoration(color: context.isDark ? PishkanColors.darkSurfaceHigh : const Color(0xFFEAF1FE), borderRadius: BorderRadius.circular(999)),
      child: Row(children: [
        tab(0, 'توضیحات'),
        tab(1, 'مدارک موردنیاز'),
        tab(2, 'پرسش و پاسخ'),
        if (service.hasGuide) tab(3, 'راهنما'),
      ]),
    );
  }

  Widget _description() {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (service.timedEnded) ...[
        SoftCard(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('مهلت ثبت این خدمت پایان یافته است', style: TextStyle(fontWeight: FontWeight.w800, color: Color(0xFFBE123C))),
          const SizedBox(height: 5),
          Text('این صفحه برای اطلاع و پیگیری باقی می‌ماند؛ با «خبرم کن» به‌محض بازشدن دوبارهٔ این فرصت برایتان پیام می‌فرستیم.${service.timedEndsAt.isEmpty ? '' : ' · پایان مهلت ${faDate(service.timedEndsAt)}'}', style: TextStyle(height: 1.8, fontSize: 12, color: context.ink)),
        ])),
        const SizedBox(height: 12),
      ],
      if (service.preRegistration) ...[
        SoftCard(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('پیش‌ثبت‌نام فعال است', style: TextStyle(fontWeight: FontWeight.w800, color: Color(0xFF9D174D))),
          const SizedBox(height: 5),
          Text('اطلاعات، مدارک و پرداخت را اکنون تکمیل کنید. پرونده تا زمان شروع خدمت از صف اجرا جدا می‌ماند و پس از شروع به روال عادی می‌رود${service.preRegistrationUntil.isEmpty ? '' : ' · شروع ${faDate(service.preRegistrationUntil)}'}.', style: TextStyle(height: 1.8, fontSize: 12, color: context.ink)),
        ])),
        const SizedBox(height: 12),
      ],
      Text(
        service.displayDescription.isNotEmpty ? service.displayDescription : 'توضیحات تکمیلی این خدمت را می‌توانید از کارشناسان دفتر بپرسید.',
        style: TextStyle(height: 2, fontSize: 13.5, color: context.ink),
      ),
      const SizedBox(height: 16),
      SoftCard(
        child: Column(children: [
          _priceRow('هزینهٔ خدمات دفتر', faMoney(service.baseFee)),
          if (service.discountPercent > 0) ...[
            const Divider(),
            _priceRow('تخفیف (${faDigits(service.discountPercent.round())}٪)', '−${faMoney(service.baseFee * service.discountPercent / 100)}'),
          ],
          const Divider(),
          _priceRow('قابل پرداخت', faMoney(service.computedTotal), bold: true),
          if (service.hasExternalCosts && service.externalCostsNote.isNotEmpty) ...[
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(color: context.isDark ? const Color(0x332D1B00) : const Color(0xFFFFF7E6), borderRadius: BorderRadius.circular(12)),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Icon(Icons.info_outline_rounded, size: 17, color: context.isDark ? PishkanColors.darkWarning : const Color(0xFF92400E)),
                const SizedBox(width: 6),
                Expanded(child: Text(service.externalCostsNote, style: TextStyle(fontSize: 11.5, color: context.isDark ? PishkanColors.darkWarning : const Color(0xFF92400E), height: 1.8))),
              ]),
            ),
          ],
          if (service.contactNotice.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(service.contactNotice, style: TextStyle(fontSize: 11.5, color: context.inkMuted, height: 1.8)),
          ],
        ]),
      ),
    ]);
  }

  Widget _priceRow(String label, String value, {bool bold = false}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(children: [
        Text(label, style: TextStyle(fontWeight: bold ? FontWeight.w800 : FontWeight.w500, color: bold ? context.ink : context.inkMuted, fontSize: 13)),
        const Spacer(),
        Text(value, style: TextStyle(fontWeight: FontWeight.w800, fontSize: bold ? 15 : 13, color: bold ? PishkanColors.primary : context.ink)),
      ]),
    );
  }

  Widget _documents() {
    final docs = service.requirements;
    if (docs.isEmpty) {
      return  SoftCard(
        child: Text('این خدمت مدرک از پیش‌تعریف‌شده‌ای ندارد؛ هر مدرکی لازم شود، کارشناس در پرونده راهنمایی‌تان می‌کند.', style: TextStyle(height: 1.9, fontSize: 13, color: context.inkMuted)),
      );
    }
    return Column(children: [
      for (var i = 0; i < docs.length; i++)
        Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: SoftCard(
            child: Row(children: [
              Container(
                width: 30,
                height: 30,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: PishkanColors.primary, shape: BoxShape.circle),
                child: Text(faDigits('${i + 1}'), style: TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 13)),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(docs[i].title, style: TextStyle(fontWeight: FontWeight.w800, fontSize: 13, color: context.ink)),
                  if (docs[i].description.isNotEmpty) Text(docs[i].description, style: TextStyle(fontSize: 11.5, color: context.inkMuted, height: 1.7)),
                ]),
              ),
              if (docs[i].required)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(color: PishkanColors.danger.withOpacity(0.1), borderRadius: BorderRadius.circular(999)),
                  child: const Text('الزامی', style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: PishkanColors.danger)),
                )
              else
                Text('اختیاری', style: TextStyle(fontSize: 11, color: context.inkMuted)),
            ]),
          ),
        ),
    ]);
  }

  Widget _qa() {
    final faq = service.faq;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (faq.isNotEmpty) ...[
        SoftCard(
          child: Theme(
            data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Row(children: [
                Icon(Icons.help_outline_rounded, color: PishkanColors.primary, size: 20),
                const SizedBox(width: 8),
                Text('پرسش‌های متداول این خدمت', style: TextStyle(fontWeight: FontWeight.w800, color: context.ink)),
              ]),
              const SizedBox(height: 6),
              for (final item in faq)
                ExpansionTile(
                  tilePadding: EdgeInsets.zero,
                  childrenPadding: const EdgeInsets.only(bottom: 10),
                  expandedCrossAxisAlignment: CrossAxisAlignment.start,
                  title: Text(asStr(item['question']), style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: context.ink, height: 1.7)),
                  children: [
                    Text(asStr(item['answer']), style: TextStyle(fontSize: 12, color: context.inkMuted, height: 1.9)),
                  ],
                ),
            ]),
          ),
        ),
        const SizedBox(height: 12),
      ],
      SoftCard(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Icon(Icons.support_agent_rounded, color: PishkanColors.primary),
          SizedBox(width: 8),
          Text('سوالی دربارهٔ این خدمت دارید؟', style: TextStyle(fontWeight: FontWeight.w800, color: context.ink)),
        ]),
        const SizedBox(height: 8),
        Text('کارشناسان دفتر در ساعات کاری پاسخ‌گوی شما هستند. سؤال‌تان را بپرسید تا پیش از ثبت درخواست، با اطمینان اقدام کنید.', style: TextStyle(height: 1.9, fontSize: 13, color: context.inkMuted)),
        const SizedBox(height: 12),
        OutlinedButton.icon(
          onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const SupportTab())),
          icon: const Icon(Icons.chat_bubble_outline_rounded),
          label: const Text('گفت‌وگو با پشتیبانی'),
        ),
      ]),
      ),
    ]);
  }

  /// The full «راهنمای خدمت»: what the service is, who can apply, what to
  /// prepare, how it proceeds and what to watch out for.
  Widget _guide() {
    final g = service.guide;
    final whoCanApply = _serviceList(g['whoCanApply']);
    final prepare = _serviceList(g['prepare']);
    final tips = _serviceList(g['tips']);
    final warnings = _serviceList(g['warnings']);
    final steps = g['steps'] is List
        ? (g['steps'] as List).map((item) => item is Map ? Map<String, dynamic>.from(item) : <String, dynamic>{}).where((item) => asStr(item['title']).trim().isNotEmpty).toList()
        : const <Map<String, dynamic>>[];
    final intro = asStr(g['intro']).trim();
    final durationNote = asStr(g['durationNote']).trim();
    final costNote = asStr(g['costNote']).trim();
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (intro.isNotEmpty)
        SoftCard(child: Text(intro, style: TextStyle(height: 2, fontSize: 13, color: context.ink))),
      if (whoCanApply.isNotEmpty) ...[
        const SizedBox(height: 12),
        _guideListCard('چه کسانی می‌توانند این خدمت را بگیرند؟', whoCanApply, Icons.groups_rounded),
      ],
      if (prepare.isNotEmpty) ...[
        const SizedBox(height: 12),
        _guideListCard('پیش از مراجعه چه چیزهایی را آماده کنید؟', prepare, Icons.checklist_rounded),
      ],
      if (steps.isNotEmpty) ...[
        const SizedBox(height: 12),
        SoftCard(
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Icon(Icons.format_list_numbered_rounded, color: PishkanColors.primary, size: 20),
              const SizedBox(width: 8),
              Text('مراحل انجام کار', style: TextStyle(fontWeight: FontWeight.w800, color: context.ink)),
            ]),
            const SizedBox(height: 10),
            for (var i = 0; i < steps.length; i++)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Container(
                    width: 26,
                    height: 26,
                    alignment: Alignment.center,
                    decoration: const BoxDecoration(color: PishkanColors.primary, shape: BoxShape.circle),
                    child: Text(faDigits('${i + 1}'), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 12)),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(asStr(steps[i]['title']), style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: context.ink)),
                      if (asStr(steps[i]['description']).trim().isNotEmpty)
                        Text(asStr(steps[i]['description']), style: TextStyle(fontSize: 11.5, color: context.inkMuted, height: 1.8)),
                    ]),
                  ),
                ]),
              ),
          ]),
        ),
      ],
      if (tips.isNotEmpty) ...[
        const SizedBox(height: 12),
        _guideListCard('نکته‌های مهم', tips, Icons.lightbulb_outline_rounded),
      ],
      if (warnings.isNotEmpty) ...[
        const SizedBox(height: 12),
        _guideListCard('هشدارها', warnings, Icons.warning_amber_rounded),
      ],
      if (durationNote.isNotEmpty || costNote.isNotEmpty) ...[
        const SizedBox(height: 12),
        SoftCard(
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (durationNote.isNotEmpty) ..._guideMeta('زمان انجام', durationNote),
            if (durationNote.isNotEmpty && costNote.isNotEmpty) const Divider(height: 18),
            if (costNote.isNotEmpty) ..._guideMeta('هزینه', costNote),
          ]),
        ),
      ],
    ]);
  }

  List<String> _serviceList(dynamic value) => value is List
      ? value.map((item) => item.toString().trim()).where((item) => item.isNotEmpty).toList()
      : const <String>[];

  Widget _guideListCard(String title, List<String> items, IconData icon) {
    return SoftCard(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Icon(icon, color: PishkanColors.primary, size: 20),
          const SizedBox(width: 8),
          Expanded(child: Text(title, style: TextStyle(fontWeight: FontWeight.w800, color: context.ink))),
        ]),
        const SizedBox(height: 8),
        for (final item in items)
          Padding(
            padding: const EdgeInsets.only(bottom: 4),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(padding: const EdgeInsets.only(top: 7), child: Icon(Icons.circle, size: 5, color: context.inkMuted)),
              const SizedBox(width: 7),
              Expanded(child: Text(item, style: TextStyle(fontSize: 12.5, height: 1.9, color: context.ink))),
            ]),
          ),
      ]),
    );
  }

  List<Widget> _guideMeta(String label, String value) => [
        Text(label, style: TextStyle(fontSize: 11, color: context.inkMuted)),
        const SizedBox(height: 3),
        Text(value, style: TextStyle(fontSize: 12.5, height: 1.9, color: context.ink)),
      ];

  /// Closed deadline: trade the dead submit button for the callback that
  /// makes the next window reach the customer's tray by itself.
  Future<void> _toggleWatch() async {
    final serviceId = service.id;
    try {
      final watching = _watching ? await unwatchTimedService(serviceId) : await watchTimedService(serviceId);
      if (!mounted) return;
      setState(() => _watching = watching);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(watching
          ? 'ثبت شد؛ به‌محض بازشدن دوبارهٔ این فرصت برایتان پیام می‌فرستیم.'
          : 'اطلاع‌رسانی «خبرم کن» لغو شد.')));
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('ثبت «خبرم کن» ممکن نشد؛ دوباره تلاش کنید.')));
      }
    }
  }

  Widget _actionBar() {
    final sizes = context.sizes;
    final open = service.acceptingRequests || service.preRegistration;
    return Container(
      padding: EdgeInsets.fromLTRB(sizes.gutter, sizes.s(10), sizes.gutter, sizes.s(12)),
      decoration: BoxDecoration(
        color: context.surface,
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
        boxShadow: [BoxShadow(color: Color(0x140B1F3A), blurRadius: 18, offset: Offset(0, -5))],
      ),
      // minimum: the inset is added to whatever SafeArea reserves, so the bar
      // grows with the device instead of hiding behind it.
      child: SafeArea(
        top: false,
        minimum: EdgeInsets.only(bottom: MediaQuery.viewPaddingOf(context).bottom > 0 ? 0 : sizes.s(4)),
        child: Row(children: [
          Expanded(
            flex: 4,
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              Text('قیمت نهایی', style: TextStyle(fontSize: sizes.micro, color: context.inkMuted)),
              Text(service.computedTotal > 0 ? faMoney(service.computedTotal) : 'توافقی', style: TextStyle(fontWeight: FontWeight.w800, fontSize: sizes.subtitle, color: context.ink)),
            ]),
          ),
          SizedBox(width: sizes.s(10)),
          Expanded(
            flex: 6,
            // The guided tour of the request flow begins here and only here:
            // this is the button the customer is looking for, so a step about
            // "how a request starts" has something real to frame. `autostart`
            // asks the server-side catalogue once this element is on screen.
            child: TourAnchor(
              name: 'service-start',
              autostart: true,
              child: service.timedEnded
                  ? PlushButton(
                      label: _watching ? 'خبرم کن ثبت شد' : 'خبرم کن',
                      icon: _watching ? Icons.notifications_active_rounded : Icons.notifications_none_rounded,
                      color: _watching ? const Color(0xFF10B981) : null,
                      onPressed: _toggleWatch,
                    )
                  : PlushButton(
                      label: service.preRegistration ? 'پیش‌ثبت‌نام' : open ? 'ثبت درخواست' : 'پذیرش موقتاً بسته است',
                      arrow: open,
                      onPressed: open ? () => Navigator.push(context, MaterialPageRoute(builder: (_) => RequestFormScreen(service: service))) : null,
                    ),
            ),
          ),
        ]),
      ),
    );
  }
}
