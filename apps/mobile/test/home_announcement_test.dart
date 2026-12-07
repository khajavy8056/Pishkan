import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pishkan_app/widgets/home_announcement.dart';

void main() {
  testWidgets('announcement shows its text and leaves no content for whitespace', (tester) async {
    Widget page(String text) => MaterialApp(
      home: Scaffold(body: Directionality(textDirection: TextDirection.rtl, child: HomeAnnouncement(text: text))),
    );
    await tester.pumpWidget(page('  پیامی از دفتر  '));
    expect(find.text('اطلاعیه'), findsOneWidget);
    expect(find.text('پیامی از دفتر'), findsOneWidget);
    expect(find.byIcon(Icons.campaign_outlined), findsOneWidget);
    await tester.pumpWidget(page('  '));
    expect(find.text('اطلاعیه'), findsNothing);
    expect(find.byIcon(Icons.campaign_outlined), findsNothing);
  });

  testWidgets('configured action is clickable and readable against a light background', (tester) async {
    var taps = 0;
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: Directionality(
      textDirection: TextDirection.rtl,
      child: HomeAnnouncement(text: 'خبر', color: '#ffffff', buttonLabel: 'خدمات', onTap: () => taps++),
    ))));
    expect(find.text('خدمات'), findsOneWidget);
    expect(tester.widget<Text>(find.text('خبر')).style!.color, const Color(0xFF111827));
    await tester.tap(find.text('خدمات'));
    expect(taps, 1);
    await tester.pump(const Duration(milliseconds: 700));
  });

  testWidgets('announcement wraps at a narrow width and with larger text', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 640));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(MaterialApp(
      home: MediaQuery(
        data: const MediaQueryData(size: Size(320, 640), textScaler: TextScaler.linear(1.5)),
        child: Scaffold(body: Directionality(
          textDirection: TextDirection.rtl,
          child: HomeAnnouncement(text: 'پیام اطلاع رسانی طولانی برای همه مشتریان در صفحه اصلی برنامه'),
        )),
      ),
    ));
    expect(find.text('اطلاعیه'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
