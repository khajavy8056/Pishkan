import 'dart:async';

import 'package:app_links/app_links.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'core/referral.dart';
import 'core/payment_return.dart';
import 'core/tour.dart';
import 'core/theme.dart';
import 'core/theme_mode.dart';
import 'screens/splash.dart';

/// Shared navigator so notification taps can deep-link from anywhere.
final appNavigatorKey = GlobalKey<NavigatorState>();

class PishkanApp extends StatefulWidget {
  const PishkanApp({super.key});

  @override
  State<PishkanApp> createState() => _PishkanAppState();
}

class _PishkanAppState extends State<PishkanApp> {
  StreamSubscription<Uri>? _links;
  @override
  void initState() {
    super.initState();
    final links = AppLinks();
    void accept(Uri uri) {
      if (uri.scheme == 'pishkan' && uri.host == 'invite') {
        ReferralStore.acceptUri(uri);
      } else {
        PaymentReturnStore.acceptUri(uri);
      }
    }
    ReferralStore.load().then((_) => links.getInitialLink()).then((uri) { if (uri != null) accept(uri); }).catchError((_) {});
    _links = links.uriLinkStream.listen(accept, onError: (_) {});
  }
  @override
  void dispose() { _links?.cancel(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    // Never a blank screen: any unexpected build error shows a calm Persian
    // message instead of the framework's empty error surface.
    // The fallback deliberately uses *no* context: a fallback that can itself
    // throw is how an error screen turns into a white one. Colours are the
    // brand's light palette, always readable, always available.
    ErrorWidget.builder = (details) => const Material(
          color: PishkanColors.background,
          child: SafeArea(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(28),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  const Icon(Icons.cloud_off_rounded, size: 44, color: PishkanColors.primary),
                  const SizedBox(height: 14),
                  const Text('خطایی رخ داد', style: TextStyle(fontFamily: 'Vazirmatn', fontWeight: FontWeight.w800, fontSize: 16, color: PishkanColors.navy)),
                  const SizedBox(height: 6),
                  const Text(
                    'لطفاً اپ را ببندید و دوباره باز کنید. اگر مشکل ماند، با دفتر تماس بگیرید.',
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontFamily: 'Vazirmatn', fontSize: 12.5, color: PishkanColors.mutedText, height: 1.9),
                  ),
                ]),
              ),
            ),
          ),
        );
    return ListenableBuilder(
      listenable: ThemeController.instance,
      builder: (context, _) => MaterialApp(
      title: 'تک پیشخوان',
      debugShowCheckedModeBanner: false,
      navigatorKey: appNavigatorKey,
      theme: buildPishkanTheme(),
      darkTheme: buildPishkanDarkTheme(),
      themeMode: ThemeController.instance.material,
      locale: const Locale('fa', 'IR'),
      supportedLocales: const [Locale('fa', 'IR')],
      localizationsDelegates: const [
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      // The tour sits above the navigator, not inside a route: it spans the
      // service page and the request wizard, so it has to survive the very
      // push that it is describing. Inactive, it is an empty box that takes no
      // pointer; active, it owns the screen for exactly as long as one card.
      builder: (context, child) => Stack(
        children: [
          if (child != null) Positioned.fill(child: child),
          const Positioned.fill(child: TourOverlay()),
        ],
      ),
      home: const SplashScreen(),
      ),
    );
  }
}
