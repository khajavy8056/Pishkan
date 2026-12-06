import { numericCode } from '../../lib/crypto.js';
import { getNumber } from '../settings/service.js';

/** Use the same configured, cryptographically secure code generation for real and test sends. */
export async function createOtpCode(): Promise<{ code: string; codeLength: number }> {
  const digits = await getNumber('auth.otp_code_length');
  const codeLength = Math.min(8, Math.max(4, digits));
  return { code: numericCode(codeLength), codeLength };
}
