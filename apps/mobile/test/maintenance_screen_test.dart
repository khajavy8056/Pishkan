import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pishkan_app/core/maintenance.dart';
import 'package:pishkan_app/screens/maintenance.dart';

/// The Android holding page is what the customer sees while the site is in
/// maintenance — the dial-tone equivalent of the web `maintenance.html`. A
/// holding page that crashes is worse than none, so these pump every code
/// path of the screen (live countdown / no stamp / expired deadline) and
/// fail on any exception thrown during mount, rebuild or unmount.
void main() {
  testWidgets('paints with a live countdown', (tester) async {
    final info = MaintenanceInfo(
      since: DateTime.now().subtract(const Duration(minutes: 7)),
      until: DateTime.now().add(const Duration(minutes: 53)),
    );
    await tester.pumpWidget(MaterialApp(home: MaintenanceScreen(info: info)));
    await tester.pump();

    expect(tester.takeException(), isNull);
    expect(find.textContaining('سامانه'), findsWidgets);

    // A second tick must not trip either.
    await tester.pump(const Duration(seconds: 1));
    expect(tester.takeException(), isNull);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
    expect(tester.takeException(), isNull);
  });

  testWidgets('without a countdown stamp it still paints', (tester) async {
    await tester.pumpWidget(MaterialApp(home: const MaintenanceScreen(info: MaintenanceInfo())));
    await tester.pump();

    expect(tester.takeException(), isNull);
    expect(find.textContaining('دلیل قطع اتصال'), findsWidgets);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
    expect(tester.takeException(), isNull);
  });

  testWidgets('survives an expired deadline', (tester) async {
    final expired = MaintenanceInfo(
      since: DateTime.now().subtract(const Duration(hours: 2)),
      until: DateTime.now().subtract(const Duration(minutes: 1)),
    );
    await tester.pumpWidget(MaterialApp(home: MaintenanceScreen(info: expired)));
    await tester.pump();

    expect(tester.takeException(), isNull);
    expect(find.textContaining('زمان اعلام‌شده گذشت'), findsWidgets);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
    expect(tester.takeException(), isNull);
  });
}
