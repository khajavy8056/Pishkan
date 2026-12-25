import 'package:flutter_test/flutter_test.dart';
import 'package:pishkan_app/core/payment_return.dart';

void main() {
  setUp(() {
    PaymentReturnStore.take();
  });

  test('accepts a verified invoice return with its originating request id', () {
    PaymentReturnStore.acceptUri(Uri.parse(
      'pishkan://payment/return?paymentId=pay_123456&purpose=invoice&result=confirmed&requestId=req_abcdef',
    ));

    final returned = PaymentReturnStore.take();
    expect(returned?.queryParameters['paymentId'], 'pay_123456');
    expect(returned?.queryParameters['requestId'], 'req_abcdef');
    expect(returned?.queryParameters['result'], 'confirmed');
  });

  test('rejects malformed request ids instead of routing arbitrary deep links', () {
    PaymentReturnStore.acceptUri(Uri.parse(
      'pishkan://payment/return?paymentId=pay_123456&purpose=invoice&result=confirmed&requestId=../../admin',
    ));

    expect(PaymentReturnStore.take(), isNull);
  });

  test('still accepts wallet returns without a request id', () {
    PaymentReturnStore.acceptUri(Uri.parse(
      'pishkan://payment/return?paymentId=pay_654321&purpose=wallet&result=failed',
    ));

    expect(PaymentReturnStore.take()?.queryParameters['purpose'], 'wallet');
  });
}
