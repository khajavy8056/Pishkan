import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:pishkan_app/core/version_gate.dart';
import 'package:pishkan_app/models/models.dart';

/// Regression for the login lock: a failed or incomplete version check used to
/// block the splash forever ("برای بررسی نسخه، اتصال به سامانه لازم است…" with
/// no dismiss). These cases pin the rule that only an explicit, forced server
/// minimum may keep the user out.
AppConfig _config({String latest = '', String min = '', bool force = false}) {
  final version = <String, dynamic>{
    'latest': latest,
    'min': min,
    if (latest.isNotEmpty && min.isNotEmpty) 'forceUpdate': force,
  };
  return AppConfig.fromJson(jsonDecode(jsonEncode({
    'brand': {'name': 'تک پیشخوان'},
    'version': version,
  })) as Map<String, dynamic>);
}

void main() {
  group('decideVersionGate', () {
    test('no config at all still lets the user in', () {
      expect(
        decideVersionGate(config: null, currentVersion: '1.0.1269'),
        VersionGateDecision.proceedPolicyUnknown,
      );
    });

    test('a config without a complete policy does not lock the app', () {
      final cfg = _config(latest: '1.2.0');
      expect(cfg.versionPolicyAvailable, isFalse);
      expect(
        decideVersionGate(config: cfg, currentVersion: '1.0.1269'),
        VersionGateDecision.proceedPolicyUnknown,
      );
    });

    test('up-to-date build proceeds', () {
      final cfg = _config(latest: '1.0.1269', min: '1.0.1200');
      expect(cfg.versionPolicyAvailable, isTrue);
      expect(
        decideVersionGate(config: cfg, currentVersion: '1.0.1269'),
        VersionGateDecision.proceedUpToDate,
      );
    });

    test('newer published build is a dismissible notice, not a lock', () {
      final cfg = _config(latest: '1.0.1300', min: '1.0.1200');
      expect(
        decideVersionGate(config: cfg, currentVersion: '1.0.1269'),
        VersionGateDecision.noticeAvailable,
      );
    });

    test('below minimum without force is still a notice', () {
      final cfg = _config(latest: '1.1.0', min: '1.0.1300', force: false);
      expect(
        decideVersionGate(config: cfg, currentVersion: '1.0.1269'),
        VersionGateDecision.noticeAvailable,
      );
    });

    test('only an explicit forced minimum blocks', () {
      final cfg = _config(latest: '1.1.0', min: '1.0.1300', force: true);
      expect(
        decideVersionGate(config: cfg, currentVersion: '1.0.1269'),
        VersionGateDecision.blockForced,
      );
    });

    test('force flag alone, with the build above the minimum, never blocks', () {
      // Same version scheme on purpose: `compareAppVersions` ranks by build
      // number, so a `1.1.0` "latest" is not newer than a `1.0.1269` install.
      final cfg = _config(latest: '1.0.1300', min: '1.0.1000', force: true);
      expect(
        decideVersionGate(config: cfg, currentVersion: '1.0.1269'),
        VersionGateDecision.noticeAvailable,
      );
    });
  });
}
