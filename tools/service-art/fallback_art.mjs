#!/usr/bin/env node
/**
 * Compose the remaining category illustrations and group backdrops from the
 * existing clay icon masters.
 *
 * Every one of the 284 service icons already exists in the catalogue's look:
 * a matte-clay subject on a glossy blue disc, pastel studio backdrop. When the
 * image generator is unavailable, a category tile and a group backdrop can be
 * built from those same icons rather than drawn in a second, different style:
 *
 *   * the studio floor of an icon is flood-filled away, leaving the subject on
 *     transparency (the pale backdrop is uniform enough for a 14% tolerance),
 *   * the subject is placed on freshly drawn scenery: a soft studio gradient
 *     with two blurred clouds for the 4:3 category tile, and a wider sky with
 *     clay clouds and rolling green hills for the 16:9 backdrop,
 *   * an optional companion icon sits small beside the hero for categories
 *     that own several subjects.
 *
 * Outputs
 *   apps/mobile/assets/category_art/<slug>.webp   640x480
 *   services_media/backdrops/<group>.png          1584x672
 *
 * Run:  node tools/service-art/fallback_art.mjs [group ...]
 *       node tools/service-art/fallback_art.mjs --force   (redo existing backdrops)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ICONS = path.join(ROOT, 'services_media', 'icons');
const CATEGORY_OUT = path.join(ROOT, 'apps', 'mobile', 'assets', 'category_art');
const BACKDROP_OUT = path.join(ROOT, 'services_media', 'backdrops');

/**
 * group slug -> the icons that carry it.
 *
 * `category` is the hero (and an optional small companion) for the 4:3 tile;
 * `backdrop` is the hero and `companions` the two smaller subjects for the
 * wide banner. Every slug here is an existing master in services_media/icons.
 */
const GROUPS = {
  'labor-office': {
    category: ['labor-notice-registration'],
    backdrop: 'labor-notice-registration',
    companions: ['labor-award-objection', 'labor-identity-verification'],
  },
  'water-services': {
    category: ['water-connection-registration'],
    backdrop: 'water-connection-registration',
    companions: ['water-meter-replacement', 'water-debt-settlement'],
  },
  'gas-services': {
    category: ['gas-reconnection'],
    backdrop: 'gas-reconnection',
    companions: ['gas-meter-replacement', 'gas-bill-records'],
  },
  'electricity-services': {
    category: ['electricity-connection-establishment'],
    backdrop: 'electricity-connection-establishment',
    companions: ['electricity-meter-request', 'electricity-reissuance'],
  },
  'setad-services': {
    category: ['setad-bid-participation'],
    backdrop: 'setad-bid-participation',
    companions: ['setad-documents-download', 'setad-token-purchase'],
  },
  'municipal-services': {
    category: ['municipal-permit-request'],
    backdrop: 'municipal-permit-request',
    companions: ['municipal-fees-payment', 'municipal-permit-renewal'],
  },
  'isaar-services': {
    category: ['isaar-card-request'],
    backdrop: 'isaar-card-request',
    companions: ['isaar-livelihood-aid', 'isaar-sheba-registration'],
  },
  'heritage-services': {
    category: ['heritage-approval-request'],
    backdrop: 'heritage-approval-request',
    companions: ['heritage-license-request', 'heritage-feasibility-study'],
  },
  // The certificates category owns no service yet, so its tile is a pair of
  // the most certificate-like icons from the rest of the catalogue.
  certificates: {
    category: ['odd-plates-list-certificate', 'business-license-issue'],
    backdrop: null,
    companions: [],
  },
};

/**
 * True for a pixel that belongs to the icon's studio backdrop: the pale
 * blue-tinted backdrop of the renders, or the pure white frame some sheets
 * carry around the card. A white clay subject (envelope, certificate) is
 * neutral and slightly darker, so it is not swallowed.
 */
function backdropLike(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  if (lum >= 243 && max - min <= 8) return true; // white frame
  if (b - r >= 8 && lum >= 185 && max - min <= 62) return true; // pale blue studio
  return false;
}

/**
 * Flood-fill the studio backdrop out of an icon, returning a cut PNG.
 *
 * Runs in JS on the raw pixels instead of a fixed-tolerance ImageMagick fill:
 * the backdrop is a soft gradient and differs from icon to icon, while a
 * single global tolerance either left blue rectangles or ate white subjects.
 * Connectivity from the border is what makes the separation exact — the white
 * clay sheet in the middle of an icon is enclosed by a hard edge and stays.
 */
async function cutIcon(slug, scratch) {
  const source = path.join(ICONS, `${slug}.png`);
  if (!fs.existsSync(source)) throw new Error(`missing icon master: ${source}`);
  const out = path.join(scratch, `${slug}.cut.png`);
  if (fs.existsSync(out)) return out;

  const { data, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H, channels: C } = info;
  for (let i = 3; i < data.length; i += C) data[i] = 255;

  const seen = new Uint8Array(W * H);
  const stack = [];
  const push = (idx) => {
    if (seen[idx]) return;
    const i = idx * C;
    if (!backdropLike(data[i], data[i + 1], data[i + 2])) return;
    seen[idx] = 1;
    stack.push(idx);
  };
  for (let x = 0; x < W; x += 1) {
    push(x);
    push((H - 1) * W + x);
  }
  for (let y = 0; y < H; y += 1) {
    push(y * W);
    push(y * W + W - 1);
  }
  while (stack.length) {
    const idx = stack.pop();
    data[idx * C + 3] = 0;
    const x = idx % W;
    const y = (idx / W) | 0;
    if (x > 0) push(idx - 1);
    if (x < W - 1) push(idx + 1);
    if (y > 0) push(idx - W);
    if (y < H - 1) push(idx + W);
  }

  await sharp(data, { raw: { width: W, height: H, channels: C } }).png().toFile(out);
  return out;
}

/** Pastel studio backdrop of the existing 4:3 category tiles. */
function studioSvg(w, h) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#f4fafe"/>
      <stop offset=".5" stop-color="#dceffd"/>
      <stop offset="1" stop-color="#b3def8"/>
    </linearGradient>
    <radialGradient id="bloom" cx=".5" cy=".36" r=".62">
      <stop offset="0" stop-color="#ffffff" stop-opacity=".85"/>
      <stop offset=".6" stop-color="#ffffff" stop-opacity=".22"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <filter id="cloud"><feGaussianBlur stdDeviation="${Math.round(w * 0.014)}"/></filter>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#g)"/>
  <rect width="${w}" height="${h}" fill="url(#bloom)"/>
  <g fill="#ffffff" opacity=".62" filter="url(#cloud)">
    <ellipse cx="${w * 0.15}" cy="${h * 0.13}" rx="${w * 0.11}" ry="${h * 0.07}"/>
    <ellipse cx="${w * 0.86}" cy="${h * 0.11}" rx="${w * 0.085}" ry="${h * 0.065}"/>
  </g>
</svg>`;
}

/** Wide hero scenery of the existing 16:9 group backdrops. */
function heroSvg(w, h) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#f7fcff"/>
      <stop offset=".4" stop-color="#d7eefc"/>
      <stop offset="1" stop-color="#9ed5f4"/>
    </linearGradient>
    <filter id="cloud"><feGaussianBlur stdDeviation="${Math.round(h * 0.026)}"/></filter>
    <filter id="hill"><feGaussianBlur stdDeviation="${Math.round(h * 0.008)}"/></filter>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#sky)"/>
  <g fill="#ffffff" opacity=".88" filter="url(#cloud)">
    <ellipse cx="${w * 0.13}" cy="${h * 0.17}" rx="${w * 0.1}" ry="${h * 0.095}"/>
    <ellipse cx="${w * 0.18}" cy="${h * 0.12}" rx="${w * 0.06}" ry="${h * 0.085}"/>
    <ellipse cx="${w * 0.085}" cy="${h * 0.22}" rx="${w * 0.055}" ry="${h * 0.07}"/>
    <ellipse cx="${w * 0.78}" cy="${h * 0.19}" rx="${w * 0.09}" ry="${h * 0.09}"/>
    <ellipse cx="${w * 0.84}" cy="${h * 0.24}" rx="${w * 0.07}" ry="${h * 0.075}"/>
    <ellipse cx="${w * 0.93}" cy="${h * 0.16}" rx="${w * 0.06}" ry="${h * 0.075}"/>
  </g>
  <g filter="url(#hill)">
    <ellipse cx="${w * 0.08}" cy="${h * 1.04}" rx="${w * 0.3}" ry="${h * 0.29}" fill="#8fc570"/>
    <ellipse cx="${w * 0.92}" cy="${h * 1.06}" rx="${w * 0.32}" ry="${h * 0.31}" fill="#7db65d"/>
    <ellipse cx="${w * 0.32}" cy="${h * 1.12}" rx="${w * 0.26}" ry="${h * 0.22}" fill="#a7d486"/>
    <ellipse cx="${w * 0.7}" cy="${h * 1.14}" rx="${w * 0.28}" ry="${h * 0.24}" fill="#9bcf78"/>
    <ellipse cx="${w * 0.5}" cy="${h * 1.16}" rx="${w * 0.55}" ry="${h * 0.26}" fill="#96ca73"/>
  </g>
  <g fill="#ffffff" opacity=".7">
    <ellipse cx="${w * 0.17}" cy="${h * 0.955}" rx="${w * 0.028}" ry="${h * 0.03}"/>
    <ellipse cx="${w * 0.79}" cy="${h * 0.96}" rx="${w * 0.024}" ry="${h * 0.026}"/>
  </g>
</svg>`;
}

async function buildCategory(group, spec, scratch) {
  const W = 640;
  const H = 480;
  const layers = [];
  const edge = Math.round(H * 0.97);
  const scaled = await sharp(await cutIcon(spec.category[0], scratch)).resize(edge, edge, { fit: 'contain' }).png().toBuffer();

  if (spec.category[1] && fs.existsSync(path.join(ICONS, `${spec.category[1]}.png`))) {
    const smallEdge = Math.round(H * 0.4);
    const small = await sharp(await cutIcon(spec.category[1], scratch)).resize(smallEdge, smallEdge, { fit: 'contain' }).png().toBuffer();
    layers.push({ input: small, left: W - smallEdge - Math.round(W * 0.015), top: H - smallEdge - Math.round(H * 0.03) });
  }
  layers.push({ input: scaled, left: Math.round((W - edge) / 2), top: Math.round(H - edge + Math.round(H * 0.01)) });

  await sharp(Buffer.from(studioSvg(W, H)))
    .composite(layers)
    .webp({ quality: 88 })
    .toFile(path.join(CATEGORY_OUT, `${group}.webp`));
}

async function buildBackdrop(group, spec, scratch) {
  const W = 1584;
  const H = 672;
  const layers = [];

  const heroEdge = Math.round(H * 0.98);
  const hero = await sharp(await cutIcon(spec.backdrop, scratch)).resize(heroEdge, heroEdge, { fit: 'contain' }).png().toBuffer();
  layers.push({ input: hero, left: Math.round(W / 2 - heroEdge / 2), top: Math.round(H - heroEdge + Math.round(H * 0.015)) });

  const sides = [
    { left: 0.2, scale: 0.72 },
    { left: 0.8, scale: 0.66 },
  ];
  for (let i = 0; i < Math.min(spec.companions.length, sides.length); i += 1) {
    const slug = spec.companions[i];
    if (!fs.existsSync(path.join(ICONS, `${slug}.png`))) continue;
    const edge = Math.round(H * sides[i].scale);
    const img = await sharp(await cutIcon(slug, scratch)).resize(edge, edge, { fit: 'contain' }).png().toBuffer();
    layers.push({
      input: img,
      left: Math.round(W * sides[i].left - edge / 2),
      top: Math.round(H - edge * 0.96 - H * 0.04),
    });
  }

  const out = path.join(BACKDROP_OUT, `${group}.png`);
  // Never replace an already-drawn master. The six missing backdrops are the
  // only ones this script exists to fill; a later generated picture must not
  // be silently overwritten by the fallback scenery.
  if (fs.existsSync(out) && !process.argv.includes('--force')) {
    console.log(`backdrop  ${group}  exists, skipped`);
    return;
  }
  await sharp(Buffer.from(heroSvg(W, H)))
    .composite(layers)
    .png()
    .toFile(out);
}

async function main() {
  const args = process.argv.slice(2);
  const filter = args.filter((a) => !a.startsWith('-'));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pishkan-art-'));
  fs.mkdirSync(CATEGORY_OUT, { recursive: true });
  fs.mkdirSync(BACKDROP_OUT, { recursive: true });

  for (const [group, spec] of Object.entries(GROUPS)) {
    if (filter.length && !filter.includes(group)) continue;
    await buildCategory(group, spec, scratch);
    console.log(`category  ${group}  <- ${spec.category.join(' + ')}`);
    if (spec.backdrop) {
      await buildBackdrop(group, spec, scratch);
      console.log(`backdrop  ${group}  <- ${spec.backdrop} + ${spec.companions.join(' + ')}`);
    }
  }
  fs.rmSync(scratch, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
