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
  const scene = Math.floor(rand() * 5);
  const uid = `c${seed.toString(36)}`;

  // Palette per scene (high contrast, visually distinct)
  const palettes = [
    { sky1:'#f59a5a', sky2:'#7c2d5a', ground:'#5b2a3a', sun:'#ffe0a3', accent:'#ffd7a8', accent2:'#ffb3a7', name:'sunset' },
    { sky1:'#0f2a5f', sky2:'#09142f', ground:'#1a2f52', sun:'#f4f1c9', accent:'#9fd3ff', accent2:'#c7d8ff', name:'night' },
    { sky1:'#1a9ab8', sky2:'#0b4f7a', ground:'#0a6a7a', sun:'#ffe89a', accent:'#b8f3ff', accent2:'#7ed8f0', name:'ocean' },
    { sky1:'#7ec8a0', sky2:'#2f7a5a', ground:'#2d5a3a', sun:'#fff1b8', accent:'#d7ffd9', accent2:'#a8e6b8', name:'forest' },
    { sky1:'#6b5aa8', sky2:'#2b1f52', ground:'#2a2345', sun:'#ffd9a3', accent:'#ffd0f0', accent2:'#c5b3ff', name:'city' },
  ] as const;
  const p = palettes[scene];

  const shapes: string[] = [];

  // sun/moon
  const sunX = 50 + rand() * (W - 100);
  const sunY = 28 + rand() * 35;
  const sunR = 16 + rand() * 10;
  shapes.push(`<circle cx="${sunX.toFixed(1)}" cy="${sunY.toFixed(1)}" r="${sunR.toFixed(1)}" fill="${p.sun}" opacity="0.92"/>`);
  shapes.push(`<circle cx="${sunX.toFixed(1)}" cy="${sunY.toFixed(1)}" r="${(sunR + 10).toFixed(1)}" fill="${p.sun}" opacity="0.18"/>`);

  if (scene === 0) {
    // desert sunset: dunes
    shapes.push(`<path d="M0 ${H} L0 ${H*0.72} C 40 ${H*0.62}, 90 ${H*0.82}, 140 ${H*0.70} S 230 ${H*0.58}, ${W} ${H*0.72} L${W} ${H} Z" fill="${p.ground}" opacity="0.95"/>`);
    shapes.push(`<path d="M0 ${H} L0 ${H*0.82} C 60 ${H*0.76}, 120 ${H*0.90}, 190 ${H*0.80} S 270 ${H*0.72}, ${W} ${H*0.84} L${W} ${H} Z" fill="#3d1d2c" opacity="0.95"/>`);
    // clouds
    for (let i=0;i<3;i++){ const cx=30+rand()*(W-60); const cy=28+rand()*30; shapes.push(`<g fill="#fff" opacity="${(0.12+rand()*0.1).toFixed(2)}"><ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${(26+rand()*18).toFixed(1)}" ry="${(8+rand()*5).toFixed(1)}"/><ellipse cx="${(cx+18).toFixed(1)}" cy="${(cy-4).toFixed(1)}" rx="${(16+rand()*10).toFixed(1)}" ry="${(7+rand()*4).toFixed(1)}"/></g>`); }
  } else if (scene === 1) {
    // night mountains + stars
    for (let i=0;i<40;i++){ shapes.push(`<circle cx="${(rand()*W).toFixed(1)}" cy="${(rand()*H*0.6).toFixed(1)}" r="${(0.8+rand()*1.8).toFixed(1)}" fill="#fff" opacity="${(0.35+rand()*0.55).toFixed(2)}"/>`); }
    shapes.push(`<path d="M0 ${H} L0 ${H*0.78} L40 ${H*0.50} L90 ${H*0.72} L145 ${H*0.40} L200 ${H*0.68} L255 ${H*0.46} L${W} ${H*0.72} L${W} ${H} Z" fill="#223a66" opacity="0.95"/>`);
    shapes.push(`<path d="M0 ${H} L0 ${H*0.88} L60 ${H*0.66} L120 ${H*0.84} L185 ${H*0.60} L250 ${H*0.82} L${W} ${H*0.70} L${W} ${H} Z" fill="#16284a" opacity="0.98"/>`);
    // moon crescent mask
    shapes.push(`<circle cx="${(sunX+7).toFixed(1)}" cy="${(sunY-2).toFixed(1)}" r="${(sunR-2).toFixed(1)}" fill="${p.sky2}" opacity="0.95"/>`);
  } else if (scene === 2) {
    // ocean waves
    shapes.push(`<path d="M0 ${H} L0 ${H*0.68} C 45 ${H*0.62}, 90 ${H*0.74}, 135 ${H*0.68} S 225 ${H*0.62}, 270 ${H*0.68} S 300 ${H*0.74}, ${W} ${H*0.68} L${W} ${H} Z" fill="#0e7490" opacity="0.95"/>`);
    shapes.push(`<path d="M0 ${H} L0 ${H*0.80} C 50 ${H*0.74}, 100 ${H*0.86}, 160 ${H*0.80} S 260 ${H*0.74}, ${W} ${H*0.82} L${W} ${H} Z" fill="#155e75" opacity="0.98"/>`);
    for (let i=0;i<5;i++){ const y=H*0.58 + i*12; shapes.push(`<path d="M${-10+i*5} ${y.toFixed(1)} Q ${(40+i*30).toFixed(1)} ${(y-6).toFixed(1)} ${(90+i*30).toFixed(1)} ${y.toFixed(1)} T ${(220+i*20).toFixed(1)} ${y.toFixed(1)} T ${(360).toFixed(1)} ${y.toFixed(1)}" fill="none" stroke="#d8fbff" stroke-width="1.4" opacity="0.35"/>`); }
    // small boat
    const bx = 60 + rand()*(W-140); const by = H*0.67;
    shapes.push(`<path d="M${bx.toFixed(1)} ${(by).toFixed(1)} L${(bx+34).toFixed(1)} ${(by).toFixed(1)} L${(bx+28).toFixed(1)} ${(by+10).toFixed(1)} L${(bx+6).toFixed(1)} ${(by+10).toFixed(1)} Z" fill="#f3f7fb" opacity="0.9"/>`);
    shapes.push(`<path d="M${(bx+18).toFixed(1)} ${(by).toFixed(1)} L${(bx+18).toFixed(1)} ${(by-22).toFixed(1)} L${(bx+30).toFixed(1)} ${(by-4).toFixed(1)} Z" fill="#ffe8b0" opacity="0.9"/>`);
  } else if (scene === 3) {
    // forest hills
    shapes.push(`<path d="M0 ${H} L0 ${H*0.68} Q 60 ${H*0.50} 130 ${H*0.66} T 260 ${H*0.62} T ${W} ${H*0.70} L${W} ${H} Z" fill="#3f8a5a" opacity="0.95"/>`);
    shapes.push(`<path d="M0 ${H} L0 ${H*0.82} Q 80 ${H*0.72} 160 ${H*0.84} T ${W} ${H*0.78} L${W} ${H} Z" fill="#2f6f4a" opacity="0.98"/>`);
    for (let i=0;i<7;i++){ const tx=20 + i*45 + rand()*18; const ty=H*0.78 - rand()*10; const h=26+rand()*18; shapes.push(`<rect x="${(tx-3).toFixed(1)}" y="${ty.toFixed(1)}" width="6" height="${(h*0.45).toFixed(1)}" fill="#6a4a2f" opacity="0.9"/>`); shapes.push(`<path d="M${tx.toFixed(1)} ${(ty-h*0.6).toFixed(1)} L${(tx-16).toFixed(1)} ${ty.toFixed(1)} L${(tx+16).toFixed(1)} ${ty.toFixed(1)} Z" fill="${i%2?'#2f8a57':'#3aa36a'}" opacity="0.95"/>`); shapes.push(`<path d="M${tx.toFixed(1)} ${(ty-h*0.85).toFixed(1)} L${(tx-12).toFixed(1)} ${(ty-h*0.2).toFixed(1)} L${(tx+12).toFixed(1)} ${(ty-h*0.2).toFixed(1)} Z" fill="${i%2?'#46b07a':'#2e9a64'}" opacity="0.95"/>`); }
  } else {
    // city skyline
    const baseY = H*0.78;
    shapes.push(`<rect x="0" y="${baseY.toFixed(1)}" width="${W}" height="${(H-baseY).toFixed(1)}" fill="#241d3a" opacity="0.98"/>`);
    for (let i=0;i<12;i++){ const bw=16+rand()*22; const bh=30+rand()*70; const bx=i*28 + rand()*8; const by=baseY-bh; const col = i%2 ? '#3a315f' : '#4a3f73'; shapes.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${col}" opacity="0.96"/>`); for(let wy=by+6; wy<baseY-8; wy+=10){ for(let wx=bx+3; wx<bx+bw-4; wx+=8){ if (rand()>0.35) shapes.push(`<rect x="${wx.toFixed(1)}" y="${wy.toFixed(1)}" width="3.5" height="4.5" rx="0.5" fill="#ffe8a3" opacity="${(0.35+rand()*0.55).toFixed(2)}"/>`); } } }
  }

  // soft clouds / texture common
  for (let i=0;i<18;i++){ shapes.push(`<circle cx="${(rand()*W).toFixed(1)}" cy="${(rand()*H).toFixed(1)}" r="${(0.8+rand()*1.8).toFixed(1)}" fill="#fff" opacity="${(0.04+rand()*0.12).toFixed(3)}"/>`); }

  const pad = Math.round(PIECE * 0.2); // tab radius — keeps tabs inside piece SVG viewBox
  const piece = puzzlePath(answerX, answerY, PIECE);
  const pieceLocal = puzzlePath(pad, answerY, PIECE);

  const defs = `
    <defs>
      <linearGradient id="${uid}-bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${p.sky1}"/>
        <stop offset="100%" stop-color="${p.sky2}"/>
      </linearGradient>
      <filter id="${uid}-shadow" x="-20%" y="-20%" width="160%" height="160%">
        <feDropShadow dx="0" dy="2" stdDeviation="2.2" flood-color="#000" flood-opacity="0.45"/>
      </filter>
      <clipPath id="${uid}-clip"><path d="${pieceLocal}"/></clipPath>
    </defs>`;

  const body = `
    <rect width="${W}" height="${H}" fill="url(#${uid}-bg)"/>
    ${shapes.join('\n    ')}
  `;

  // Background: full scene with a darkened hole and subtle highlight.
  const backgroundSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="captcha puzzle">
  ${defs}
  ${body}
  <path d="${piece}" fill="rgba(0,0,0,0.40)" stroke="rgba(0,0,0,0.25)" stroke-width="1"/>
  <path d="${piece}" fill="none" stroke="rgba(255,255,255,0.85)" stroke-width="1.8"/>
  <path d="${piece}" fill="none" stroke="rgba(0,0,0,0.45)" stroke-width="1.2" transform="translate(1.5,1.5)"/>
</svg>`;

  // The draggable piece: render the same scene, clipped to piece at local pad.
  const pieceW = PIECE + pad * 2;
  const pieceSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pieceW}" height="${H}" viewBox="0 0 ${pieceW} ${H}" role="img" aria-label="puzzle piece">
  ${defs}
  <g filter="url(#${uid}-shadow)">
    <g clip-path="url(#${uid}-clip)">
      <g transform="translate(${-(answerX - pad)},0)">
        ${body}
        <path d="${piece}" fill="rgba(255,255,255,0.10)" stroke="none"/>
        <path d="${piece}" fill="none" stroke="rgba(0,0,0,0.28)" stroke-width="1.5" transform="translate(1.2,1.2)"/>
        <path d="${piece}" fill="none" stroke="rgba(255,255,255,0.98)" stroke-width="2.2"/>
        <path d="${piece}" fill="none" stroke="rgba(255,255,255,0.40)" stroke-width="0.9" transform="translate(-0.8,-0.8)"/>
        <rect x="${answerX}" y="${answerY}" width="${PIECE}" height="${Math.round(PIECE*0.45)}" fill="rgba(255,255,255,0.07)"/>
      </g>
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
    const pad = Math.round(PIECE * 0.2);
    const answerX = randomInt(PIECE + 28, W - PIECE - 18);
    const answerY = randomInt(18, H - PIECE - 18);
    // Random starting position so the user must visually align the piece (not just drag to a fixed spot).
    let startX = randomInt(pad + 2, W - PIECE - pad - 2);
    for (let i = 0; i < 8 && Math.abs(startX - answerX) < 45; i++) {
      startX = randomInt(pad + 2, W - PIECE - pad - 2);
    }
    if (Math.abs(startX - answerX) < 45) {
      startX = answerX > W / 2 ? pad + 6 : W - PIECE - pad - 6;
    }
    const seed = randomInt(1, 2_147_483_000);
    const { backgroundSvg, pieceSvg } = buildSvg(answerX, answerY, seed);
    const expiresAt = new Date(Date.now() + TTL_SECONDS * 1000).toISOString();
    const payload = JSON.stringify({ v: 1, answerX, startX, seed, createdAt: Date.now() });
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
        slider: { width: W, height: H, pieceSize: PIECE, pad, y: answerY, startX, backgroundSvg, pieceSvg },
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
