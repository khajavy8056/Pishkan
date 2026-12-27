import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pishkan_app/core/referral.dart';
import 'package:pishkan_app/core/session.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('only accepts valid invitation URIs and binds them to the configured server', () async {
    SharedPreferences.setMockInitialValues({});
    // The web build pins the server to the origin the app was served from; there
    // is no address field to change, so the binding is always to *this* office.
    final origin = Uri.encodeComponent(SessionStore.instance.serverUrl);
    expect(origin, isNotEmpty);
    await ReferralStore.acceptUri(Uri.parse('pishkan://invite?ref=short&origin=$origin'));
    expect(ReferralStore.code.value, isEmpty);
    const token = 'abcdefghijklmnopqrstuvwxyz123456';
    await ReferralStore.acceptUri(Uri.parse('pishkan://invite?ref=$token&origin=$origin'));
    expect(ReferralStore.code.value, token);
    expect(ReferralStore.matchesServer(token), isTrue);
    // A code that arrived from another office is still readable, but must not be
    // submitted to this one.
    await ReferralStore.acceptUri(Uri.parse('pishkan://invite?ref=$token&origin=https%3A%2F%2Fother.example'));
    expect(ReferralStore.matchesServer(token), isFalse);
    await ReferralStore.clear();
    expect(ReferralStore.code.value, isEmpty);
    expect((await SharedPreferences.getInstance()).getString('referral.code'), isNull);
  });

  test('a code with no recorded origin is accepted, a foreign origin is not', () async {
    SharedPreferences.setMockInitialValues({});
    // Fresh install, no server configured yet: the code carries no binding.
    // The code box is optional. Leaving it empty used to abort registration
    // with "belongs to another server", which is why this asserts the opposite.
    expect(ReferralStore.matchesServer(''), isTrue);
    expect(ReferralStore.matchesServer('   '), isTrue);
    expect(ReferralStore.matchesServer('anything'), isTrue);
    // Once a code is stored with an origin, only that office may receive it.
    final origin = Uri.encodeComponent(SessionStore.instance.serverUrl);
    const token = 'zyxwvutsrqponmlkjihgfedcba654321';
    await ReferralStore.acceptUri(Uri.parse('pishkan://invite?ref=$token&origin=$origin'));
    expect(ReferralStore.matchesServer(token), isTrue);
    // The scheme is part of the origin: the same host over http is a different
    // office as far as the referral code is concerned.
    final insecure = origin.replaceFirst('https%3A', 'http%3A');
    await ReferralStore.acceptUri(Uri.parse('pishkan://invite?ref=$token&origin=$insecure'));
    expect(ReferralStore.matchesServer(token), isFalse, reason: 'scheme change is a different origin');
    await ReferralStore.clear();
  });
}
