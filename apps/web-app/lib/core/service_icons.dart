import 'package:flutter/material.dart';

import '../models/models.dart';
import 'backdrop_groups.dart';
import 'bundled_art.dart';

/// Native vector pictogram and an optional bundled editorial illustration.
///
/// Three tiers, most specific first:
///   1. an image the office uploaded or the service itself points at
///      (`imageUrl`), which always wins because a human chose it;
///   2. the generated illustration bundled with the app (`assetPath`), which
///      exists for every seeded service and category;
///   3. a vector glyph + tint, used for services created from the admin panel
///      after this build (they have no asset yet) so nothing is ever blank.
///
/// The glyph and tint are also the identity used by the generator in
/// `tools/service-art/build.mjs`, so an admin-created service and its eventual
/// asset look like the same object.
class ServiceArtwork {
  const ServiceArtwork(this.icon, this.color, {this.imageUrl = '', this.assetPath = '', this.largeAssetPath = '', this.backdropGroup = ''});
  final IconData icon;
  final Color color;
  final String imageUrl;
  final String assetPath;
  final String largeAssetPath;
  /// Subject group whose shared backdrop this service uses, or '' when it has
  /// none. The server serves the same file at /images/services/backdrops/.
  final String backdropGroup;

  bool get hasBundledArt => assetPath.isNotEmpty;

  /// True when the picture is the per-entry illustration rather than a shared
  /// category photo. Used to decide whether a service created after this
  /// build needs the server's unique artwork instead of a sibling's picture.
  bool get isPerServiceArt => largeAssetPath.isNotEmpty;
}

/// Ordered from specific to broad so e.g. fuel-card is never treated as a car
/// just because its slug contains "car". All glyphs are vector Material icons.
const _rules = <(List<String>, IconData, Color)>[
  (['آب و فاضلاب', 'آبفا', 'انشعاب آب', 'فاضلاب', 'کنتور آب', 'قبض آب', 'مشترک آب', 'water', 'wastewater'], Icons.water_drop_rounded, Color(0xFF0284C7)),
  (['گاز', 'gas'], Icons.local_fire_department_rounded, Color(0xFFDC2626)),
  (['برق', 'electricity', 'electrical'], Icons.electric_meter_rounded, Color(0xFFCA8A04)),
  (['اداره کار', 'روابط کار', 'هیئت تشخیص', 'شکایت کارگر', 'labor'], Icons.gavel_rounded, Color(0xFFB91C1C)),
  (['شهرداری', 'پروانه ساختمان', 'پروانه ساختمانی', 'municipal'], Icons.location_city_rounded, Color(0xFF65A30D)),
  (['ایثار', 'منسوبین', 'isaar'], Icons.volunteer_activism_rounded, Color(0xFF7E22CE)),
  (['میراث فرهنگی', 'گردشگری', 'heritage'], Icons.castle_rounded, Color(0xFF92400E)),
  (['سامانه ستاد', 'مناقصه', 'مزایده', 'تدارکات', 'setad'], Icons.shopping_cart_checkout_rounded, Color(0xFF4F46E5)),
  (['کارت سوخت', 'سوخت', 'بنزین', 'fuel'], Icons.local_gas_station_rounded, Color(0xFFEA580C)),
  (['کارت ملی', 'شناسنامه', 'احوال', 'identity', 'national-card'], Icons.badge_rounded, Color(0xFF4F46E5)),
  (['گذرنامه', 'پاسپورت', 'passport'], Icons.flight_takeoff_rounded, Color(0xFF0F766E)),
  (['ازدواج', 'marriage'], Icons.favorite_rounded, Color(0xFFDB2777)),
  (['فک رهن', 'رهن'], Icons.key_rounded, Color(0xFF0891B2)),
  (['پلاک', 'خودرو', 'ماشین', 'plate', 'vehicle', 'car-'], Icons.directions_car_rounded, Color(0xFF2563EB)),
  (['وام', 'تسهیلات', 'بانک', 'حساب', 'loan', 'bank'], Icons.account_balance_rounded, Color(0xFF1D4ED8)),
  (['یارانه', 'حمایتی', 'کالابرگ', 'subsidy', 'welfare'], Icons.family_restroom_rounded, Color(0xFF059669)),
  (['بیمه', 'ثالث', 'تأمین اجتماعی', 'تامین اجتماعی', 'insurance'], Icons.health_and_safety_rounded, Color(0xFF16A34A)),
  (['مالیات', 'اظهارنامه', 'tax'], Icons.calculate_rounded, Color(0xFF7C3AED)),
  (['پروانه کسب', 'کسب‌وکار', 'کسب و کار', 'جواز', 'مجوز', 'license', 'business'], Icons.storefront_rounded, Color(0xFFD97706)),
  (['سوء پیشینه', 'پیشینه', 'گواهی', 'certificate'], Icons.verified_rounded, Color(0xFF059669)),
  (['شرکت', 'تجاری', 'company'], Icons.business_rounded, Color(0xFF334155)),
  (['ملک', 'سند', 'زمین', 'مسکن', 'housing', 'property'], Icons.home_work_rounded, Color(0xFFB45309)),
  (['دانشگاه', 'تحصیل', 'دانشجو', 'آموزش', 'school', 'exams'], Icons.school_rounded, Color(0xFF6D28D9)),
  (['سلامت', 'درمان', 'پزشک', 'health'], Icons.medical_services_rounded, Color(0xFFDC2626)),
  (['حقوقی', 'دادگستری', 'وکالت', 'قضایی', 'legal', 'judicial'], Icons.gavel_rounded, Color(0xFF475569)),
  (['پست', 'مرسوله', 'post'], Icons.local_post_office_rounded, Color(0xFF0284C7)),
  (['گواهینامه', 'رانندگی', 'driving'], Icons.traffic_rounded, Color(0xFFCA8A04)),
  (['بازنشستگی', 'مستمری', 'pension'], Icons.elderly_rounded, Color(0xFF0E7490)),
];

/// Category base colours, mirrored from the backend catalogue so a service
/// created while offline still lands on the right hue family.
const categoryBaseColors = <String, Color>{
  'insurance-health': Color(0xFF1D4ED8),
  'companies-institutions': Color(0xFF0B1F3A),
  'subsidy-welfare': Color(0xFF0E7490),
  'vehicle-services': Color(0xFFB45309),
  'tax-services': Color(0xFF7C3AED),
  'judicial-services': Color(0xFF334155),
  'exams-employment': Color(0xFF0369A1),
  'housing-land': Color(0xFF15803D),
  'banking-services': Color(0xFF1E40AF),
  'police-services': Color(0xFF0F766E),
  'university-students': Color(0xFFA21CAF),
  'business-licenses': Color(0xFFC2410C),
  'school-services': Color(0xFFDB2777),
  'consulting': Color(0xFF4D7C0F),
  'other-services': Color(0xFF475569),
  'labor-office': Color(0xFFB91C1C),
  'water-services': Color(0xFF0284C7),
  'gas-services': Color(0xFFDC2626),
  'electricity-services': Color(0xFFCA8A04),
  'setad-services': Color(0xFF4F46E5),
  'municipal-services': Color(0xFF65A30D),
  'isaar-services': Color(0xFF7E22CE),
  'heritage-services': Color(0xFF92400E),
  'certificates': Color(0xFF0D9488),
};

ServiceArtwork artworkFor({String explicitIcon = '', String title = '', String slug = '', String categoryTitle = '', String categorySlug = ''}) {
  final haystack = '$title $slug $categoryTitle $categorySlug'.toLowerCase();
  IconData icon = Icons.description_rounded;
  Color color = categoryBaseColors[categorySlug] ?? categoryBaseColors[categoryTitle] ?? const Color(0xFF2563EB);
  for (final (keywords, candidate, tint) in _rules) {
    if (keywords.any((word) => haystack.contains(word.toLowerCase()))) {
      icon = candidate;
      color = tint;
      break;
    }
  }
  final explicit = explicitIcon.trim();
  final imageUrl = explicit.startsWith('/uploads/public/') || explicit.startsWith('https://') || explicit.startsWith('http://') ? explicit : '';
  // No borrowed photo here: attaching one is the job of the per-slug resolvers
  // below, which own a file per service. A category lookup that grabbed a
  // sibling's picture is exactly how two services ended up looking identical.
  return ServiceArtwork(icon, color, imageUrl: imageUrl);
}

/// The server draws a deterministic, per-slug illustration for anything that
/// was not baked into this release. Two offices (or two services) therefore
/// never share a picture, and a service created from the admin panel this
/// morning already has its own art on the phone — no app update needed.
String fallbackArtworkUrl(String slug, {bool category = false}) {
  final clean = slug.trim();
  if (clean.isEmpty) return '';
  final segment = Uri.encodeComponent(clean);
  // WebP, not SVG: Flutter's image pipeline decodes bitmaps only.
  return category ? '/api/catalog/artwork/category/$segment.webp' : '/api/catalog/artwork/$segment.webp';
}

/// Honour a category's configured icon and colour without trusting malformed hex.
ServiceArtwork artworkForCategory(ServiceCategory category) {
  final base = artworkFor(explicitIcon: category.icon, title: category.title, slug: category.slug);
  final hex = category.color.trim().replaceFirst('#', '');
  final parsed = RegExp(r'^[0-9a-fA-F]{6}$').hasMatch(hex) ? int.tryParse(hex, radix: 16) : null;
  final tint = parsed == null ? base.color : Color(0xFF000000 | parsed);
  if (base.imageUrl.isNotEmpty) {
    return ServiceArtwork(base.icon, tint, imageUrl: base.imageUrl);
  }
  if (!bundledCategoryArt.contains(category.slug)) {
    // A category the manager added after this build: ask the server for its
    // own picture instead of pointing at an asset that is not in the APK.
    return ServiceArtwork(base.icon, tint, imageUrl: fallbackArtworkUrl(category.slug, category: true));
  }
  return ServiceArtwork(
    base.icon,
    tint,
    imageUrl: base.imageUrl,
    assetPath: 'assets/category_art/${category.slug}.webp',
  );
}

ServiceArtwork artworkForService(CatalogService service) {
  final base = artworkFor(
    explicitIcon: service.icon,
    title: service.title,
    slug: service.slug,
    categoryTitle: service.categoryTitle,
    categorySlug: service.categorySlug,
  );
  if (base.imageUrl.isNotEmpty) return base;
  if (!bundledServiceArt.contains(service.slug)) {
    // Unknown to this build (created from the admin panel after the release):
    // ask the server for the slug's own picture instead of borrowing the
    // category photo, which would put two services on the same image.
    return ServiceArtwork(base.icon, base.color, imageUrl: fallbackArtworkUrl(service.slug));
  }
  return ServiceArtwork(
    base.icon, base.color,
    imageUrl: base.imageUrl,
    assetPath: 'assets/service_art/${service.slug}.webp',
    // The banner is shared with every service in the same subject group: the
    // page is a full-width canvas and group members sit next to each other in
    // the list, so one picture per service would be 193 near-identical copies.
    // A slug with no group falls back to its own file, then to its icon.
    largeAssetPath: backdropGroupForService.containsKey(service.slug)
        ? 'assets/service_art/large/${backdropGroupForService[service.slug]}.webp'
        : 'assets/service_art/large/${service.slug}.webp',
    backdropGroup: backdropGroupForService[service.slug] ?? '',
  );
}

/// The previous bundled catalogue used these exact generated category PNGs.
/// User-uploaded or otherwise customised server banners must always win.
bool isLegacyDefaultServiceImage(String url) => RegExp(r'^/images/services/(banking|companies|consulting|exams|housing|insurance|judicial|licenses|other|police|school|subsidy|tax|university|vehicle)\.png$').hasMatch(url);
