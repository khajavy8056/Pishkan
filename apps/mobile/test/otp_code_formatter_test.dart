import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pishkan_app/widgets/otp_code_formatter.dart';

void main() {
  group('customer OTP autofill', () {
    const formatter = OtpCodeTextInputFormatter(length: 6);

    test('normalizes all six SMS digits in order and completes the code', () {
      final value = formatter.formatEditUpdate(
        TextEditingValue.empty,
        const TextEditingValue(text: '۱۲۳۴۵۶'),
      );

      expect(value.text, '123456');
      expect(value.selection, const TextSelection.collapsed(offset: 6));
      expect(isCompleteOtpCode(value.text), isTrue);
    });

    test('accepts Arabic numerals, removes separators and clamps longer pastes', () {
      final value = formatter.formatEditUpdate(
        TextEditingValue.empty,
        const TextEditingValue(text: '١-٢-٣-٤-٥-٦-٧'),
      );

      expect(value.text, '123456');
      expect(isCompleteOtpCode(value.text), isTrue);
      expect(isCompleteOtpCode('12345'), isFalse);
      expect(isCompleteOtpCode('1234567'), isFalse);
    });
  });
}
