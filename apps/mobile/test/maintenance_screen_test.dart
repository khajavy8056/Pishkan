import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pishkan_app/core/maintenance.dart';
import 'package:pishkan_app/screens/maintenance.dart';

/// The Android holding page is what the customer sees while the site is in
/// maintenance — the dial-tone equivalent of the web `maintenance.html`. If it
/// fails to build, the app's only honest "the site is closed for an update"
/// path is a blank screen.
void main() {
  MaintenanceInfo sampleInfo() => MaintenanceInfo(
        since: DateTime.now().subtract(const Duration(minutes: 7)),
        until: DateTime.now().add(const Duration(minutes: 53)),
      );

  testWidgets('paints, shows the brand, the reason and the countdown', (tester) async {
    await tester.pumpWidget(MaterialApp(home: MaintenanceScreen(info: sampleInfo())));
    await tester.pump();

    expect(tester.takeException(), isNull);
    expect(find.text('تک پیشخوان'), findsOneWidget);
    expect(find.text('سامانه در حال به‌روزرسانی است'), findsOneWidget);
    // The reason the connection failed must be spelled out.
    expect(find.textContaining('دلیل قطع اتصال'), findsOneWidget);
    // Countdown cells (LTR): Persian day/hour/minute/second labels.
    expect(find.text('روز'), findsOneWidget);
    expect(find.text('ساعت'), findsOneWidget);
    expect(find.text('دقیقه'), findsOneWidget);
    expect(find.text('ثانیه'), findsOneWidget);
    expect(find.text('تلاش دوباره'), findsOneWidget);

    // Timers and the gear controller must unmount cleanly.
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
    expect(tester.takeException(), isNull);
  });

  testWidgets('without a countdown stamp it still says why and stays retryable', (tester) async {
    await tester.pumpWidget(MaterialApp(home: const MaintenanceScreen(info: MaintenanceInfo())));
    await tester.pump();

    expect(tester.takeException(), isNull);
    expect(find.text('سامانه در حال به‌روزرسانی است'), findsOneWidget);
    expect(find.textContaining('دلیل قطع اتصال'), findsOneWidget);
    expect(find.text('زمان دقیق بازگشت هنوز اعلام نشده است.'), findsOneWidget);
    expect(find.text('تلاش دوباره'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
  });

  testWidgets('survives an expired deadline (countdown replaced, retry stays)', (tester) async {
    final expired = MaintenanceInfo(
      since: DateTime.now().subtract(const Duration(hours: 2)),
      until: DateTime.now().subtract(const Duration(minutes: 1)),
    );
    await tester.pumpWidget(MaterialApp(home: MaintenanceScreen(info: expired)));
    await tester.pump();

    expect(tester.takeException(), isNull);
    expect(find.textContaining('زمان اعلام‌شده گذشت'), findsOneWidget);
    expect(find.text('تلاش دوباره'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
  });
}
