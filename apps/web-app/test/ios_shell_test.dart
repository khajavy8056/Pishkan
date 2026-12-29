import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// The two things an iPhone user could not do in the installed web app.
///
/// 1. **Get back.** The way out of a service page lived inside the banner
///    sliver, so it scrolled away with the first swipe and nothing was left on
///    screen to leave the page with — on a phone whose only chrome is the app
///    itself. It is now a pinned top bar.
/// 2. **Reach the bottom.** The nav pill added a 9px margin *on top of* the
///    home-indicator band (34px on a notched iPhone), so the four destinations
///    floated a thumb's width above the edge of the screen.
///
/// Both are source-level guarantees: they are layout decisions, and a widget
/// test would only re-assert the numbers written here.
void main() {
  String read(String path) {
    final file = File(path);
    expect(file.existsSync(), isTrue, reason: '$path is missing');
    return file.readAsStringSync();
  }

  String codeOnly(String source) => source
      .replaceAll(RegExp(r'/\*[\s\S]*?\*/'), '')
      .replaceAll(RegExp(r'^\s*//.*$', multiLine: true), '');

  test('the service page keeps a pinned way back', () {
    final code = codeOnly(read('lib/screens/service_detail.dart'));
    expect(code.contains('Positioned(top: 0'), isTrue,
        reason: 'the back affordance must be positioned, not scrolled with the banner');
    expect(code.contains('_topBar()'), isTrue);
    expect(code.contains('Navigator.maybePop'), isTrue,
        reason: 'a back button that throws when there is nothing to pop is a crash');
    // The row used to sit inside `_banner`; if it ever moves back in, the bug is
    // back too — the banner starts with the artwork and is the first thing to go.
    final banner = code.substring(code.indexOf('Widget _banner('), code.indexOf('Widget _topBar()'));
    expect(banner.contains('Navigator.pop'), isFalse,
        reason: 'the banner scrolls, so it cannot own the back button');
  });

  test('the nav pill sits at the edge of the screen', () {
    final code = codeOnly(read('lib/widgets/wave_nav_bar.dart'));
    expect(code.contains('clamp(0.0, 16.0)'), isTrue,
        reason: 'the gesture inset must be capped or the pill floats above the edge');
    expect(code.contains('sizes.s(3)'), isTrue,
        reason: 'the pill keeps a tight margin of its own');
    final sizes = codeOnly(read('lib/core/sizes.dart'));
    expect(sizes.contains('clamp(0.0, 16.0)'), isTrue,
        reason: 'the clearance under the last card must match the bar, or pages keep an empty band');
  });
}
