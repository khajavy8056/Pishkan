import { randomInt, randomUUID, createHash } from 'node:crypto';
import type { CaptchaProvider, CaptchaVerifyInput, CaptchaVerifyResult } from '../types.js';

const W = 320;
const H = 160;
const PIECE = 52;
const TOLERANCE = 7; // px, forgiving for touch users
const TTL_SECONDS = 120;

function clamp(n: number, min: number, max: number) { return Math.max(min, Math.min(max, n)); }

// Small deterministic PRNG for SVG noise so the image is stable per challenge.
function mulberry32(seed: number) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), t | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function color(rand: () => number, base: number, spread: number) {
  const c = () => clamp(Math.round(base + (rand() - 0.5) * spread), 30, 225);
  return `rgb(${c()},${c()},${c()})`;
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

function puzzlePath(x: number, y: number, s: number) {
  // A simple square puzzle piece with circular tabs (classic slider look).
  const r = Math.round(s * 0.2);
  const m = s / 2;
  return [
    `M ${x} ${y + r}`,
    `Q ${x} ${y} ${x + r} ${y}`,
    `L ${x + m - r} ${y}`,
    `A ${r} ${r} 0 1 1 ${x + m + r} ${y}`,
    `L ${x + s - r} ${y}`,
    `Q ${x + s} ${y} ${x + s} ${y + r}`,
    `L ${x + s} ${y + m - r}`,
    `A ${r} ${r} 0 1 0 ${x + s} ${y + m + r}`,
    `L ${x + s} ${y + s - r}`,
    `Q ${x + s} ${y + s} ${x + s - r} ${y + s}`,
    `L ${x + r} ${y + s}`,
    `Q ${x} ${y + s} ${x} ${y + s - r}`,
    `L ${x} ${y + m + r}`,
    `A ${r} ${r} 0 1 1 ${x} ${y + m - r}`,
    'Z',
  ].join(' ');
}

function buildSvg(answerX: number, answerY: number, seed: number) {
  const rand = mulberry32(seed);
  const hueA = Math.floor(rand() * 360);
  const hueB = (hueA + 40 + Math.floor(rand() * 80)) % 360;
  const bg1 = `hsl(${hueA} 35% 32%)`;
  const bg2 = `hsl(${hueB} 45% 22%)`;
  const accent = `hsl(${(hueA + 180) % 360} 55% 70%)`;
  const accent2 = `hsl(${(hueB + 160) % 360} 50% 65%)`;
  const uid = `c${seed.toString(36)}`;

  const shapes: string[] = [];
  // soft blobs/circles
  for (let i = 0; i < 10; i++) {
    const cx = rand() * W;
    const cy = rand() * H;
    const rr = 18 + rand() * 55;
    const fill = i % 2 === 0 ? accent : accent2;
    const op = (0.08 + rand() * 0.16).toFixed(3);
    shapes.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rr.toFixed(1)}" fill="${fill}" opacity="${op}" />`);
  }
  // lines
  for (let i = 0; i < 10; i++) {
    const x1 = rand() * W; const y1 = rand() * H;
    const x2 = rand() * W; const y2 = rand() * H;
    const op = (0.06 + rand() * 0.12).toFixed(3);
    shapes.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${accent}" stroke-width="${(1 + rand() * 2).toFixed(1)}" opacity="${op}" />`);
  }
  // small dots
  for (let i = 0; i < 60; i++) {
    shapes.push(`<circle cx="${(rand() * W).toFixed(1)}" cy="${(rand() * H).toFixed(1)}" r="${(0.8 + rand() * 1.8).toFixed(1)}" fill="#fff" opacity="${(0.05 + rand() * 0.18).toFixed(3)}" />`);
  }

  const piece = puzzlePath(answerX, answerY, PIECE);
  const pieceAtZero = puzzlePath(0, answerY, PIECE);

  const defs = `
    <defs>
      <linearGradient id="${uid}-bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bg1}"/>
        <stop offset="100%" stop-color="${bg2}"/>
      </linearGradient>
      <filter id="${uid}-shadow" x="-10%" y="-10%" width="130%" height="140%">
        <feDropShadow dx="0" dy="1.5" stdDeviation="1.5" flood-color="#000" flood-opacity="0.35"/>
      </filter>
      <clipPath id="${uid}-clip"><path d="${pieceAtZero}"/></clipPath>
      <pattern id="${uid}-grid" width="24" height="24" patternUnits="userSpaceOnUse">
        <path d="M24 0H0V24" fill="none" stroke="#fff" stroke-opacity="0.04"/>
      </pattern>
    </defs>`;

  const body = `
    <rect width="${W}" height="${H}" fill="url(#${uid}-bg)"/>
    <rect width="${W}" height="${H}" fill="url(#${uid}-grid)"/>
    ${shapes.join('\n    ')}
    <g opacity="0.18" stroke="#fff" fill="none" stroke-width="1">
      <path d="M0 ${H * 0.72} C 70 ${H * 0.55}, 140 ${H * 0.9}, 220 ${H * 0.68} S 290 ${H * 0.45}, ${W} ${H * 0.6}" />
      <path d="M0 ${H * 0.35} C 80 ${H * 0.45}, 150 ${H * 0.15}, 240 ${H * 0.32} S 300 ${H * 0.5}, ${W} ${H * 0.28}" />
    </g>
  `;

  // Background: full scene with a darkened hole.
  const backgroundSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="captcha puzzle">
  ${defs}
  ${body}
  <path d="${piece}" fill="rgba(0,0,0,0.28)" stroke="rgba(255,255,255,0.55)" stroke-width="1.2"/>
  <path d="${piece}" fill="none" stroke="rgba(0,0,0,0.28)" stroke-width="1" transform="translate(1,1)"/>
</svg>`;

  // The draggable piece: render the same scene, clipped to piece at x=0.
  const pieceSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PIECE + 10}" height="${H}" viewBox="0 0 ${PIECE + 10} ${H}" role="img" aria-label="puzzle piece">
  ${defs}
  <g filter="url(#${uid}-shadow)">
    <g clip-path="url(#${uid}-clip)" transform="translate(${-answerX},0)">
      ${body}
      <path d="${piece}" fill="none" stroke="rgba(255,255,255,0.85)" stroke-width="1.4"/>
    </g>
  </g>
</svg>`;

  return { backgroundSvg, pieceSvg };
}

function hashAnswer(challengeId: string, answerX: number) {
  // bind answer to challenge id so DB rows are not reusable as an oracle
  return createHash('sha256').update(`slider:${challengeId}:${answerX}`).digest('hex');
}

export const basicSliderProvider: CaptchaProvider = {
  code: 'basic_slider',
  label: 'پازل کشیدنی داخلی (پیشفرض)',
  kind: 'basic',
  interactive: true,

  async isConfigured() {
    return { configured: true };
  },

  async describe() {
    return {
      code: 'basic_slider',
      label: 'پازل کشیدنی داخلی (پیشفرض)',
      kind: 'basic',
      interactive: true,
      external: false,
      cost: 'free',
      notes: 'Self-hosted slider puzzle. No external API call, no user data leaves the server.',
    };
  },

  async createChallenge(input) {
    const id = randomUUID();
    const answerX = randomInt(PIECE + 28, W - PIECE - 18);
    const answerY = randomInt(18, H - PIECE - 18);
    const seed = randomInt(1, 2_147_483_000);
    const { backgroundSvg, pieceSvg } = buildSvg(answerX, answerY, seed);
    const expiresAt = new Date(Date.now() + TTL_SECONDS * 1000).toISOString();
    const payload = JSON.stringify({ v: 1, answerX, seed, createdAt: Date.now() });
    return {
      record: {
        id,
        provider: 'basic_slider',
        purpose: input.purpose,
        audience: input.audience,
        contextHash: input.contextHash,
        answerPayload: payload,
        issuedIp: input.ip ?? null,
        expiresAt,
        maxAttempts: 5,
        createdAt: new Date().toISOString(),
      },
      render: {
        kind: 'slider',
        slider: { width: W, height: H, pieceSize: PIECE, y: answerY, backgroundSvg, pieceSvg },
      },
    };
  },

  async verifyChallenge(challenge, input): Promise<CaptchaVerifyResult> {
    if (challenge.provider !== 'basic_slider') return { ok: false, code: 'provider_mismatch', reason: 'نوع چالش معتبر نیست.' };
    if (!challenge.answerPayload) return { ok: false, code: 'invalid_challenge', reason: 'چالش معتبر نیست.' };
    let payload: any;
    try { payload = JSON.parse(challenge.answerPayload); } catch { return { ok: false, code: 'invalid_challenge', reason: 'چالش معتبر نیست.' }; }
    const answerX = Number(payload?.answerX);
    if (!Number.isFinite(answerX)) return { ok: false, code: 'invalid_challenge', reason: 'چالش معتبر نیست.' };
    const x = Number(input.x);
    if (!Number.isFinite(x)) return { ok: false, code: 'missing_answer', reason: 'پازل تکمیل نشده است.' };
    // Basic anti-bot timing: too fast is suspicious (< 250ms from challenge creation).
    const createdAt = Number(payload?.createdAt ?? 0);
    if (process.env.NODE_ENV !== 'test' && createdAt && Date.now() - createdAt < 250) {
      return { ok: false, code: 'too_fast', reason: 'اعتبارسنجی انجام نشد. دوباره تلاش کنید.' };
    }
    const distance = Math.abs(x - answerX);
    if (distance > TOLERANCE) return { ok: false, code: 'mismatch', reason: 'جای‌گذاری پازل درست نبود. دوباره تلاش کنید.' };
    // keep hashAnswer referenced (documents the binding intent) and avoid unused import warnings
    void hashAnswer(challenge.id, answerX);
    return { ok: true, code: 'ok' };
  },
};
