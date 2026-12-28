import 'package:flutter/services.dart';

import '../core/format.dart';

/// Returns the Latin digits emitted by the SMS keyboard/autofill service.
String normalizeOtpCode(String value) => enDigits(value).replaceAll(RegExp(r'[^0-9]'), '');

/// True when a complete OTP can be submitted. Customer codes are six digits;
/// keeping the configured length explicit also makes this useful for formatters.
bool isCompleteOtpCode(String value, {int length = 6}) => normalizeOtpCode(value).length == length;

/// Keeps pasted and Android SMS-autofill values in reading order, normalizes
/// Persian/Arabic digits, and clamps the backing field to the OTP length.
class OtpCodeTextInputFormatter extends TextInputFormatter {
  const OtpCodeTextInputFormatter({this.length = 6});

  final int length;

  @override
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) {
    final digits = normalizeOtpCode(newValue.text);
    final next = digits.length > length ? digits.substring(0, length) : digits;
    return TextEditingValue(
      text: next,
      selection: TextSelection.collapsed(offset: next.length),
    );
  }
}
