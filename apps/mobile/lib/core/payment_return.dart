import 'package:flutter/foundation.dart';

/// A payment callback contains no authority to mark a payment paid. The app
/// uses the ID only to fetch its own server-verified status after returning.
class PaymentReturnStore {
  static final ValueNotifier<Uri?> pending = ValueNotifier<Uri?>(null);
  static final _paymentId = RegExp(r'^[A-Za-z0-9_-]{6,128}$');

  static void acceptUri(Uri uri) {
    if (uri.scheme != 'pishkan' || uri.host != 'payment' || uri.path != '/return') return;
    final id = uri.queryParameters['paymentId'] ?? '';
    final purpose = uri.queryParameters['purpose'] ?? '';
    final result = uri.queryParameters['result'] ?? '';
    final requestId = uri.queryParameters['requestId'] ?? '';
    if (!_paymentId.hasMatch(id) || !{'invoice', 'wallet'}.contains(purpose) || !{'confirmed', 'failed'}.contains(result)) return;
    if (requestId.isNotEmpty && !_paymentId.hasMatch(requestId)) return;
    pending.value = uri;
  }

  static Uri? take() {
    final value = pending.value;
    pending.value = null;
    return value;
  }
}
