import 'package:flutter/foundation.dart';

/// Fingerprint/face unlock.
///
/// The Android app gates its stored session behind the platform biometric
/// prompt (`local_auth`). A browser has no equivalent that a web page may call
/// without a WebAuthn credential (which is a different thing: it proves an
/// identity to a server, it does not unlock local storage). Rather than pretend,
/// the web build reports "not available" and the splash falls back to the OTP
/// login — which is a real second factor, not a simulation of one.
///
/// Nothing else changes: the session token stays in encrypted storage, the
/// preference is simply never offered here.
class BiometricAuth {
  static Future<bool> isAvailable() async => !kIsWeb && false;

  static Future<bool> authenticate() async => false;
}
