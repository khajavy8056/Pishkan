import { numericCode } from '../../lib/crypto.js';

/** Use the same configured, cryptographically secure code generation for real and test sends. */
export async function createOtpCode(): Promise<{ code: string; codeLength: number }> {
  // All customer and staff surfaces use a six-cell OTP entry UI, so OTP length
  // is a fixed product contract rather than an operator setting.
  const codeLength = 6;
  return { code: numericCode(codeLength), codeLength };
}
