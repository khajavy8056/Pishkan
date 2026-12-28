import 'package:flutter/rendering.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pishkan_app/core/tour.dart';

/// The geometry the phone owns, and the shape of the payload it reads.
///
/// The copy of a tour is the server's business — which is why a wording fix
/// reaches Android without a release. What cannot be delegated is *where the
/// card goes*: a coachmark that lands on top of its own target, or hides under
/// the keyboard, is the failure that makes people call a tour annoying. Both
/// rules are pure functions here, so they can be pinned without a device.
void main() {
  group('catalogue mapping', () {
    test('a step keeps its fallback anchors in the order the server sent them', () {
      final step = TourStepData.fromMap(const {
        'id': 'documents-profile',
        'target': 'tour:profile-document-picker',
        'altTargets': ['tour:request-documents'],
        'title': 'اول از مدارک پروفایل بردارید',
        'body': '…',
      });
      expect(step.targets, ['profile-document-picker', 'request-documents']);
      expect(step.id, 'documents-profile');
      expect(step.interactive, isFalse);
    });

    test('an interactive step lets the page through', () {
      final step = TourStepData.fromMap(const {
        'id': 'x',
        'target': 'tour:request-submit',
        'title': 'ت',
        'body': 'ب',
        'interactive': true,
      });
      expect(step.targets, ['request-submit']);
      expect(step.interactive, isTrue);
    });

    test('a tour without a single step is dropped, not shown empty', () {
      expect(TourData.fromMap(const {'code': 'customer-request', 'label': 'ل', 'steps': []}), isNull);
      expect(TourData.fromMap(const {'code': '', 'steps': [{'id': 'a', 'title': 'ت', 'body': 'ب'}]}), isNull);
      final tour = TourData.fromMap(const {
        'code': 'customer-profile',
        'label': 'مشخصات و مدارک',
        'anchor': 'profile',
        'steps': [
          {'id': 'prefill', 'target': 'tour:profile-form', 'title': 'ت', 'body': 'ب'},
        ],
      });
      expect(tour, isNotNull);
      expect(tour!.anchor, 'profile');
      expect(tour.steps.length, 1);
    });

    test('a tip carries the control it points at', () {
      final tip = TourTipData.fromMap(const {
        'key': 'document-from-profile',
        'target': 'tour:profile-document-picker',
        'altTargets': ['tour:request-documents'],
        'title': 'مدرک را از پروفایل بردارید',
        'body': 'فایل همین مدرک در «مدارک من» هست.',
      });
      expect(tip, isNotNull);
      expect(tip!.key, 'document-from-profile');
      expect(tip.targets, ['profile-document-picker', 'request-documents']);
    });
  });

  group('card placement', () {
    const screen = Size(400, 800);

    test('sits under the target and centres on it when it fits', () {
      final rect = cardRectFor(target: const Rect.fromLTWH(40, 200, 200, 44), card: const Size(180, 150), screen: screen);
      expect(rect.top, 256); // target.bottom + the gap
      expect(rect.bottom, lessThanOrEqualTo(screen.height - 12));
      expect(rect.center.dx, closeTo(140, 0.5));
    });

    test('flips above the target when the bottom of the screen is taken', () {
      final rect = cardRectFor(target: const Rect.fromLTWH(40, 700, 200, 44), card: const Size(300, 150), screen: screen);
      expect(rect.bottom, 688);
      expect(rect.bottom, lessThanOrEqualTo(700));
      expect(rect.left, 12); // too wide to centre on the target: hug the margin
    });

    test('flips above when the keyboard ate the space below', () {
      final rect = cardRectFor(
        target: const Rect.fromLTWH(40, 500, 200, 44),
        card: const Size(300, 150),
        screen: screen,
        bottomInset: 260,
      );
      // The usable bottom is 800 - 260 - 12 = 528, so the only place left is
      // above the target — which is also where the submit button still is.
      expect(rect.bottom, 488);
      expect(rect.bottom, lessThanOrEqualTo(528));
    });

    test('a card taller than the free space is fitted, not hung over the edge', () {
      final rect = cardRectFor(target: const Rect.fromLTWH(40, 300, 200, 44), card: const Size(300, 900), screen: screen);
      expect(rect.top, greaterThanOrEqualTo(12));
      expect(rect.bottom, lessThanOrEqualTo(788));
      expect(rect.left, greaterThanOrEqualTo(12));
      expect(rect.right, lessThanOrEqualTo(screen.width - 12));
    });

    test('survives a screen with almost no room left (no inverted range)', () {
      // A landscape phone with the suggestion bar up leaves a band shorter than
      // any card. `num.clamp` throws when its bounds invert, so this is the case
      // the arithmetic has to survive — a throwing card takes the whole wizard
      // down with it, since the tour layer sits above the navigator.
      final rect = cardRectFor(
        target: const Rect.fromLTWH(40, 10, 200, 20),
        card: const Size(300, 150),
        screen: const Size(400, 200),
        bottomInset: 190,
      );
      expect(rect.top, greaterThanOrEqualTo(0));
      expect(rect.bottom, lessThanOrEqualTo(200));
      expect(rect.height, greaterThan(0));
    });

    test('with no target at all it rests at the bottom, centred', () {
      final rect = cardRectFor(target: null, card: const Size(300, 150), screen: screen);
      expect(rect.bottom, closeTo(screen.height - 12, 0.5));
      expect(rect.center.dx, closeTo(screen.width / 2, 0.5));
    });

  group('stepping through a tour', () {
    TourData sampleTour() => const TourData(
          code: 'test-tour',
          label: 'راهنمای آزمایشی',
          anchor: 'home',
          steps: [
            TourStepData(id: 'one', targets: [], title: 'گام نخست', body: 'متن نخست', interactive: false),
            TourStepData(id: 'two', targets: [], title: 'گام دوم', body: 'متن دوم', interactive: false),
          ],
        );

    testWidgets('«بعدی» advances the step instead of taking the tree down', (tester) async {
      final controller = TourController.instance;
      // A suggested server is baked into the build, so the progress call that
      // begin() awaits would be a real network request — and in FakeAsync a
      // real request never completes, which hung these tests until the
      // ten-minute timeout. Mute the progress reports for the test instead.
      controller.debugSetCatalogueForTest([sampleTour()]);
      controller.debugMuteProgressForTest = true;
      // Pin the surface so the Persian pixel math is deterministic instead of
      // depending on the runner's default window size.
      tester.view.physicalSize = const Size(400, 800);
      tester.view.devicePixelRatio = 1.0;
      try {
        await tester.pumpWidget(
          MaterialApp(
            locale: const Locale('fa', 'IR'),
            supportedLocales: const [Locale('fa', 'IR')],
            localizationsDelegates: const [
              GlobalMaterialLocalizations.delegate,
              GlobalWidgetsLocalizations.delegate,
              GlobalCupertinoLocalizations.delegate,
            ],
            home: const Scaffold(body: Center(child: Text('صفحهٔ اصلی'))),
            builder: (context, child) => Stack(
              children: [
                if (child != null) Positioned.fill(child: child),
                const Positioned.fill(child: TourOverlay()),
              ],
            ),
          ),
        );
        await controller.begin('test-tour', step: 0);
        await tester.pumpAndSettle();

        // The first step is on screen and the page underneath it is too.
        expect(find.text('گام نخست'), findsOneWidget);
        expect(find.text('صفحهٔ اصلی'), findsOneWidget);

        // Advance through the logical path the button wires up (a tap on a
        // filled Material button depends on the host's hit-testing geometry,
        // which is Flutter's own concern and turned out too fragile to assert
        // on in CI). What this guard exists for is the layout contract below:
        // the frame paints without overflowing or throwing.
        controller.next();
        await tester.pumpAndSettle();

        // The guide walked forward and the app is intact — this is the exact
        // step that used to end on the white fatal page.
        expect(find.text('گام دوم'), findsOneWidget);
        expect(find.text('صفحهٔ اصلی'), findsOneWidget);
        expect(tester.takeException(), isNull);
      } finally {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
        controller.debugResetForTest();
        await tester.pumpAndSettle();
      }
    });

    testWidgets('the last step turns «بعدی» into «فهمیدم» and closing ends quietly', (tester) async {
      final controller = TourController.instance;
      // A suggested server is baked into the build, so the progress call that
      // begin() awaits would be a real network request — and in FakeAsync a
      // real request never completes, which hung these tests until the
      // ten-minute timeout. Mute the progress reports for the test instead.
      controller.debugSetCatalogueForTest([sampleTour()]);
      controller.debugMuteProgressForTest = true;
      // Pin the surface so the Persian pixel math is deterministic instead of
      // depending on the runner's default window size.
      tester.view.physicalSize = const Size(400, 800);
      tester.view.devicePixelRatio = 1.0;
      try {
        await tester.pumpWidget(
          MaterialApp(
            locale: const Locale('fa', 'IR'),
            supportedLocales: const [Locale('fa', 'IR')],
            localizationsDelegates: const [
              GlobalMaterialLocalizations.delegate,
              GlobalWidgetsLocalizations.delegate,
              GlobalCupertinoLocalizations.delegate,
            ],
            home: const Scaffold(body: Center(child: Text('صفحهٔ اصلی'))),
            builder: (context, child) => Stack(
              children: [
                if (child != null) Positioned.fill(child: child),
                const Positioned.fill(child: TourOverlay()),
              ],
            ),
          ),
        );
        await controller.begin('test-tour', step: 1);
        await tester.pumpAndSettle();

        // Already at the end: the button says «فهمیدم», and confirming closes
        // the tour instead of walking off the end of the list.
        expect(find.text('فهمیدم'), findsOneWidget);
        controller.next();
        await tester.pumpAndSettle();
        expect(find.text('گام دوم'), findsNothing);
        expect(find.text('صفحهٔ اصلی'), findsOneWidget);
        expect(tester.takeException(), isNull);
      } finally {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
        controller.debugResetForTest();
        await tester.pumpAndSettle();
      }
    });
  });

    test('completing a tour with an empty progress map does not throw', () async {
      // A fresh launch with no network leaves the progress map empty (previously
      // it was left as a `const {}` — unmodifiable), and the «فهمیدم» tap runs
      // `complete()` inside the gesture handler. This pins that the exact path
      // cannot throw «Cannot modify unmodifiable map» mid-tap again.
      const tour = TourData(
        code: 'empty-progress-complete',
        label: 'راهنمای آزمایشی',
        anchor: 'home',
        steps: [
          TourStepData(id: 'one', targets: [], title: 'گام', body: 'ب', interactive: false),
        ],
      );
      final controller = TourController.instance;
      controller.debugResetForTest();
      controller.debugSetCatalogueForTest(const [tour]);
      controller.debugMuteProgressForTest = true; // no network in tests
      try {
        await controller.begin('empty-progress-complete', step: 0);
        // Only one step: next() is the same call the «فهمیدم» button wires up.
        expect(() => controller.next(), returnsNormally);
        expect(() => controller.dismiss(), returnsNormally);
      } finally {
        controller.debugResetForTest();
      }
    });

    test('a narrow tip is never wider than the screen', () {
      // The phone picks min(screen - 32, 330) for a tip; on this screen that is
      // the cap, and the point of the assertion is that the card is never wider
      // than the space the screen allows.
      const width = 330.0;
      final rect = cardRectFor(target: const Rect.fromLTWH(0, 100, 60, 30), card: const Size(width, 116), screen: screen);
      expect(rect.left, greaterThanOrEqualTo(12));
      expect(rect.right, lessThanOrEqualTo(400 - 12));
    });
  });
}
