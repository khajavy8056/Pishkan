/**
 * Theme contrast gate.
 *
 * Reads the primitive tokens from `src/styles.css` (`:root` for light, `.dark`
 * for the dark theme) plus the landing page's scoped tokens from
 * `src/styles/landing.css`, computes WCAG 2.1 contrast for the text/background
 * pairs the UI actually uses, and fails when a pair drops below its target.
 *
 *   node scripts/check-theme-contrast.mjs
 *
 * Limits: values must be plain hex colours (no color-mix) — that is how the
 * text and surface tokens are defined on purpose. Footer gradient stops are
 * represented by their worst-case hex composites (see `--footer-stop-*`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const css = fs.readFileSync(path.resolve(here, '../src/styles.css'), 'utf8');
const landingCss = fs.readFileSync(path.resolve(here, '../src/styles/landing.css'), 'utf8');

function block(source, selector) {
  const start = source.indexOf(selector);
  if (start === -1) throw new Error(`selector ${selector} not found`);
  let depth = 0;
  let i = source.indexOf('{', start);
  const from = i + 1;
  for (; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(from, i);
    }
  }
  throw new Error(`unterminated block ${selector}`);
}

function tokens(source) {
  const map = {};
  for (const match of source.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    map[match[1]] = match[2];
  }
  return map;
}

// styles.css wins every shared primitive (--canvas, --surface, …); landing.css
// only contributes its own scoped tokens (--lp-shell-*, and the footer stops
// resolved below), so the landing page's copies never shadow the app tokens.
const light = { ...tokens(block(landingCss, '\n.landing-shell {')), ...tokens(block(css, ':root {')) };
// Tailwind's built-in orange-50 is supplied by @theme rather than :root, so
// spell it out here for the gradient's light-theme end stop.
light['--color-orange-50'] = '#fff7ed';
const dark = {
  ...light,
  ...tokens(block(landingCss, '\n.dark .landing-shell,')),
  ...tokens(block(css, '\n.dark {')),
};

// Worst-case stops of the footer gradient (`--footer-bg` in landing.css). The
// light gradient runs #dfe8f5 → #c3d3ec; the dark one is translucent
// rgba(8 13 28 / 0.55) → rgb(4 7 15 / 0.97) over the dark canvas (#060c17),
// which composites to ≈ #060a16 → #04070f.
light['--footer-stop-a'] = '#dfe8f5';
light['--footer-stop-b'] = '#c3d3ec';
dark['--footer-stop-a'] = '#060a16';
dark['--footer-stop-b'] = '#04070f';

function rgb(hex) {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
}

function luminance(hex) {
  const [r, g, b] = rgb(hex).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

/** [label, foreground token, background token, minimum ratio] */
const pairs = [
  ['Body text on canvas', '--navy-900', '--canvas', 7],
  ['Body text on card', '--navy-900', '--surface', 7],
  ['Secondary text on card', '--navy-500', '--surface', 4.5],
  ['Fine print on card', '--navy-400', '--surface', 3.5],
  ['Table heading on header row', '--navy-600', '--surface-2', 4.5],
  ['Table text', '--navy-800', '--surface', 7],
  ['Link/accent on card', '--accent', '--surface', 4.5],
  ['Link/accent on light strip', '--accent', '--brand-50', 4.5],
  ['Primary button text', '--primary-fg', '--primary', 4.5],
  ['Sidebar text', '--shell-fg', '--shell', 7],
  ['Muted sidebar text', '--shell-muted', '--shell', 4.5],
  ['Success badge', '--color-emerald-700', '--color-emerald-50', 4.5],
  ['Error badge', '--color-rose-700', '--color-rose-50', 4.5],
  ['Acceptance warning', '--color-amber-900', '--color-amber-50', 4.5],
  ['Blog tips text on amber gradient stop', '--color-amber-900', '--color-amber-50', 4.5],
  ['Blog tips text on orange gradient stop', '--color-amber-900', '--color-orange-50', 4.5],
  ['OTP selected', '--brand-900', '--brand-50', 4.5],
  ['OTP empty', '--navy-900', '--surface', 4.5],
  ['Error text on surface', '--color-rose-700', '--surface', 4.5],
  ['Preset text on surface', '--brand-900', '--surface', 4.5],
  ['Warning badge', '--color-amber-800', '--color-amber-50', 4.5],
  ['Info badge', '--color-sky-700', '--color-sky-50', 4.5],
  ['White on brand button', '#ffffff', '--brand-700', 4.5],
  ['White on error badge', '#ffffff', '--color-rose-600', 4.5],
  ['White on success badge', '#ffffff', '--color-emerald-600', 4.5],
  ['White on warning badge', '#ffffff', '--color-amber-600', 4.5],
  // Per-surface checks: the same token behaves differently on card, raised and
  // sunken surfaces, so each combination actually used by the UI is verified.
  ['Muted text on raised surface', '--navy-500', '--surface-2', 4.5],
  ['Muted text on sunken surface', '--navy-500', '--surface-3', 4.5],
  ['Fine print on raised surface', '--navy-400', '--surface-2', 3.5],
  ['Fine print on sunken surface', '--navy-400', '--surface-3', 3.5],
  ['Fine print on canvas', '--navy-400', '--canvas', 3.5],
  ['Input placeholder on card', '--navy-400', '--surface', 3.5],
  // Landing footer: muted/heading text over both ends of the footer gradient.
  ['Footer muted text (gradient stop A)', '--lp-shell-muted', '--footer-stop-a', 4.5],
  ['Footer muted text (gradient stop B)', '--lp-shell-muted', '--footer-stop-b', 4.5],
  ['Footer heading text (gradient stop A)', '--lp-shell-text', '--footer-stop-a', 7],
  ['Footer heading text (gradient stop B)', '--lp-shell-text', '--footer-stop-b', 7],
];

let failed = 0;
for (const [themeName, theme] of [['Light', light], ['Dark', dark]]) {
  console.log(`\n${themeName}`);
  console.log('| Check | Foreground | Ratio | Limit | Result |');
  console.log('| --- | --- | --- | --- | --- |');
  for (const [label, fg, bg, min] of pairs) {
    const fgValue = fg.startsWith('#') ? fg : theme[fg];
    const bgValue = bg.startsWith('#') ? bg : theme[bg];
    if (!fgValue || !bgValue) {
      console.log(`| ${label} | ${bg} | — | ${min} | token not found |`);
      failed += 1;
      continue;
    }
    const ratio = contrast(fgValue, bgValue);
    const pass = ratio >= min;
    if (!pass) failed += 1;
    console.log(`| ${label} | ${bg} ${bgValue} | ${ratio.toFixed(2)}:1 | ${min}:1 | ${pass ? 'pass' : '**FAIL**'} |`);
  }
}

console.log(failed === 0 ? '\nAll color pairs pass the WCAG limit.' : `\n${failed} color pair(s) below the limit.`);
process.exit(failed === 0 ? 0 : 1);
