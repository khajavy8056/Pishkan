import '../models/models.dart';
import '../services/services.dart' show compareAppVersions, isAppUpdateAvailable;

/// What the splash should do about the installed build.
///
/// Kept as a pure decision so it can be unit-tested without a network, a
/// device or a widget tree — the previous fail-closed branch was only
/// reachable on a real phone and shipped a login lock nobody could see in
/// tests.
enum VersionGateDecision {
  /// Installed build is allowed and no newer build was published.
  proceedUpToDate,

  /// The server did not answer, or answered without a usable version policy.
  /// The user must get in: offline is not a reason to hold the door shut.
  proceedPolicyUnknown,

  /// A newer build exists (or the minimum moved) but the office did not force
  /// it. Show a dismissible notice and let the user continue.
  noticeAvailable,

  /// The server explicitly requires a newer build and forced the update.
  /// This is the *only* decision that may keep the user out, and it is an
  /// explicit admin choice — never inferred from a failed request.
  blockForced,
}

/// Decides the version gate for [currentVersion] given the server [config].
///
/// Rules:
/// * no config, or a config without a complete policy pair → [proceedPolicyUnknown];
/// * installed < minimum and `forceUpdate` → [blockForced];
/// * installed < minimum, or a newer published build → [noticeAvailable];
/// * otherwise → [proceedUpToDate].
VersionGateDecision decideVersionGate({
  required AppConfig? config,
  required String currentVersion,
}) {
  final cfg = config;
  if (cfg == null || !cfg.versionPolicyAvailable) {
    return VersionGateDecision.proceedPolicyUnknown;
  }
  final belowMinimum = compareAppVersions(currentVersion, cfg.minVersion) < 0;
  if (belowMinimum && cfg.forceUpdate) {
    return VersionGateDecision.blockForced;
  }
  if (belowMinimum || isAppUpdateAvailable(currentVersion, cfg.latestVersion)) {
    return VersionGateDecision.noticeAvailable;
  }
  return VersionGateDecision.proceedUpToDate;
}
