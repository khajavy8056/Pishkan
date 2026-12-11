export type CaptchaAudience = 'staff' | 'customer';
export type CaptchaPurpose = 'login_staff' | 'login_customer';

export interface CaptchaChallengeRecord {
  id: string;
  provider: string;
  purpose: CaptchaPurpose;
  audience: CaptchaAudience;
  contextHash: string | null;
  answerPayload: string | null;
  issuedIp: string | null;
  expiresAt: string;
  solvedAt: string | null;
  consumedAt: string | null;
  failedAttempts: number;
  maxAttempts: number;
  createdAt: string;
}

export interface CaptchaRender {
  provider: string;
  challengeId: string;
  expiresInSeconds: number;
  // For basic_slider: interactive drag puzzle rendered by the client.
  kind: 'slider' | 'external';
  slider?: {
    width: number;
    height: number;
    pieceSize: number;
    /** Visual padding around the piece (tab radius) so the piece tabs are not clipped. */
    pad?: number;
    y: number;
    /** Initial horizontal position of the piece (randomized per challenge). */
    startX?: number;
    backgroundSvg: string;
    pieceSvg: string;
  };
  // For external providers (Arcaptcha etc.)
  external?: {
    siteKey: string;
    scriptUrl: string;
    widget: 'arcaptcha';
  };
}

export interface CaptchaVerifyInput {
  challengeId: string;
  purpose: CaptchaPurpose;
  audience: CaptchaAudience;
  contextHash: string | null;
  ip?: string | null;
  // basic slider
  x?: number;
  // external providers
  token?: string;
}

export interface CaptchaVerifyResult {
  ok: boolean;
  code: string;
  reason?: string;
}

export interface CaptchaProvider {
  code: string;
  label: string;
  kind: 'basic' | 'premium';
  interactive: boolean;
  createChallenge(input: { purpose: CaptchaPurpose; audience: CaptchaAudience; contextHash: string | null; ip?: string | null }): Promise<{ record: Omit<CaptchaChallengeRecord, 'solvedAt' | 'consumedAt' | 'failedAttempts'> & { answerPayload: string }; render: Omit<CaptchaRender, 'provider' | 'challengeId' | 'expiresInSeconds'> }>;
  verifyChallenge(challenge: CaptchaChallengeRecord, input: CaptchaVerifyInput): Promise<CaptchaVerifyResult>;
  /** Whether provider is configured enough to serve/verify. */
  isConfigured(): Promise<{ configured: boolean; reason?: string }>;
  /** Safe public/admin metadata (never secrets). */
  describe(): Promise<Record<string, unknown>>;
}
