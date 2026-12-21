/**
 * Theme contrast gate.
 *
 * Checks the design-token pairs below in both themes, then walks the actual
 * TS/TSX source and checks colour utilities that share a class string (plus
 * foreground utilities that inherit an explicit ancestor background). This
 * catches mismatches such as `text-amber-950` on the dark-mode amber-50 fill,
 * which a global dark-surface check cannot see.
 *
 *   node scripts/check-theme-contrast.mjs
 *
 * Opaque gradient stops are checked individually, and translucent foreground
 * colors are composited over their known surface. Dark translucent status fills
 * are checked over the lightest opaque panel token; other translucent or
 * ambiguous surfaces are not guessed and need explicit pairs below.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');
const tailwindColors = require('tailwindcss/colors');
const css = fs.readFileSync(path.resolve(here, '../src/styles.css'), 'utf8');
const landingCss = fs.readFileSync(path.resolve(here, '../src/styles/landing.css'), 'utf8');
const sourceRoot = path.resolve(here, '../src');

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

// styles.css wins shared primitives; landing.css contributes scoped tokens
// and the footer gradient stops below.
const light = {
  ...tokens(block(landingCss, '\n.landing-shell {')),
  ...tokens(block(css, ':root {')),
};
const dark = {
  ...light,
  ...tokens(block(landingCss, '\n.dark .landing-shell,')),
  ...tokens(block(css, '\n.dark {')),
};

// Worst-case stops of the footer gradient (`--footer-bg` in landing.css).
light['--footer-stop-a'] = '#dfe8f5';
light['--footer-stop-b'] = '#c3d3ec';
dark['--footer-stop-a'] = '#060a16';
dark['--footer-stop-b'] = '#04070f';

function oklchToHex(value) {
  const match = value.match(/oklch\(\s*([\d.]+)%?\s+([\d.]+)\s+([\d.]+)/i);
  if (!match) return null;
  const L = Number(match[1]) / (Number(match[1]) > 1 ? 100 : 1);
  const C = Number(match[2]);
  const hue = Number(match[3]) * Math.PI / 180;
  const a = C * Math.cos(hue);
  const b = C * Math.sin(hue);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const encoded = linear.map((channel) => {
    const clamped = Math.max(0, Math.min(1, channel));
    return clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * clamped ** (1 / 2.4) - 0.055;
  });
  return `#${encoded.map((channel) => Math.round(channel * 255).toString(16).padStart(2, '0')).join('')}`;
}

function normalizeHex(hex) {
  if (!hex || !hex.startsWith('#')) return null;
  const value = hex.slice(1);
  const full = value.length === 3 ? [...value].map((part) => part + part).join('') : value;
  if (![6, 8].includes(full.length)) return null;
  return `#${full.slice(0, 6).toLowerCase()}`;
}

function tailwindColor(name, shade) {
  const value = tailwindColors[name]?.[shade];
  if (typeof value !== 'string') return null;
  return normalizeHex(value) ?? oklchToHex(value);
}

const semanticAliases = {
  accent: '--accent',
  canvas: '--canvas',
  'canvas-2': '--canvas-2',
  ink: '--ink',
  text: '--text',
  surface: '--surface',
  'surface-2': '--surface-2',
  'surface-3': '--surface-3',
  primary: '--primary',
  'primary-hover': '--primary-hover',
  'primary-soft': '--primary-soft',
  'primary-fg': '--primary-fg',
  shell: '--shell',
  'shell-2': '--shell-2',
  'shell-fg': '--shell-fg',
  'shell-muted': '--shell-muted',
  'brand-text': '--brand-text',
  muted: '--muted',
  faint: '--faint',
  'lp-shell-text': '--lp-shell-text',
  'lp-shell-muted': '--lp-shell-muted',
};

function colorValue(name, theme) {
  if (!name) return null;
  if (name.startsWith('#')) return normalizeHex(name);
  if (name === 'white') return '#ffffff';
  if (name === 'black') return '#000000';

  const alias = semanticAliases[name];
  if (alias && theme[alias]) return normalizeHex(theme[alias]);

  let match = name.match(/^(navy|brand)-(\d{2,3})$/);
  if (match) {
    const token = `--${match[1]}-${match[2]}`;
    if (theme[token]) return normalizeHex(theme[token]);
    if (match[1] === 'brand') return tailwindColor('blue', match[2]);
  }

  match = name.match(/^([a-z]+)-(\d{2,3})$/);
  if (match) {
    const [, family, shade] = match;
    const token = `--color-${family}-${shade}`;
    if (theme[token]) return normalizeHex(theme[token]);
    return tailwindColor(family, shade);
  }
  return null;
}

function tokenValue(token, theme) {
  if (token.startsWith('#')) return normalizeHex(token);
  if (theme[token]) return normalizeHex(theme[token]);
  const match = token.match(/^--color-([a-z]+)-(\d{2,3})$/);
  if (match) return colorValue(`${match[1]}-${match[2]}`, theme);
  return null;
}

function rgb(hex) {
  const value = normalizeHex(hex).slice(1);
  return [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16) / 255);
}

function luminance(hex) {
  const [r, g, b] = rgb(hex).map((channel) => (
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  ));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground, background) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

function composite(foreground, background, alpha) {
  const foregroundChannels = rgb(foreground);
  const backgroundChannels = rgb(background);
  const channels = foregroundChannels.map((channel, index) => (
    channel * alpha + backgroundChannels[index] * (1 - alpha)
  ));
  return `#${channels.map((channel) => Math.round(channel * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** [label, foreground token/hex, background token/hex, minimum ratio] */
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
  ['Success badge text', '--color-emerald-700', '--color-emerald-50', 4.5],
  ['Error badge text', '--color-rose-700', '--color-rose-50', 4.5],
  ['Amber warning text on amber warning fill', '--color-amber-900', '--color-amber-50', 4.5],
  ['Blog tips text on amber gradient stop', '--color-amber-900', '--color-amber-50', 4.5],
  ['Blog tips text on orange gradient stop', '--color-amber-900', '--color-orange-50', 4.5],
  ['OTP selected', '--brand-900', '--brand-50', 4.5],
  ['OTP empty', '--navy-900', '--surface', 4.5],
  ['Error text on surface', '--color-rose-700', '--surface', 4.5],
  ['Preset text on surface', '--brand-900', '--surface', 4.5],
  ['Warning badge text', '--color-amber-800', '--color-amber-50', 4.5],
  ['Info badge text', '--color-sky-700', '--color-sky-50', 4.5],
  ['White on brand button', '#ffffff', '--brand-700', 4.5],
  ['White on brand hover button', '#ffffff', '--brand-600', 4.5],
  ['White on error badge', '#ffffff', '--color-rose-600', 4.5],
  ['White on success badge/control', '#ffffff', '--color-emerald-600', 4.5],
  ['White on warning badge', '#ffffff', '--color-amber-600', 4.5],
  ['Amber 950 text on white inset', '--color-amber-950', '#ffffff', 4.5],
  ['Amber 950 marker text on gold fill', '--color-amber-950', '--color-amber-400', 4.5],
  // The timed-service notice is a three-stop gradient. Dark mode replaces all
  // three stops (including its former white center) and uses the light ink token.
  ['Timed notice, light rose stop', '--color-rose-950', '--color-rose-50', 4.5, ['Light']],
  ['Timed notice, light center stop', '--color-rose-950', '#ffffff', 4.5, ['Light']],
  ['Timed notice, light amber stop', '--color-rose-950', '--color-amber-50', 4.5, ['Light']],
  ['Timed notice, dark rose stop', '--navy-900', '--color-rose-950', 4.5, ['Dark']],
  ['Timed notice, dark center stop', '--navy-900', '--surface', 4.5, ['Dark']],
  ['Timed notice, dark amber stop', '--navy-900', '--color-amber-950', 4.5, ['Dark']],
  // The pre-registration notice keeps a pale gradient in both themes.
  ['Pre-registration notice, fuchsia stop', '--color-fuchsia-950', '--color-fuchsia-50', 4.5],
  ['Pre-registration notice, white stop', '--color-fuchsia-950', '#ffffff', 4.5],
  ['Pre-registration notice, cyan stop', '--color-fuchsia-950', '--color-cyan-50', 4.5],
  // Per-surface checks: muted/fine text behaves differently on each surface.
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

// The source walker does not guess translucent backgrounds. These status
// classes use 10% color overlays; composite them over the lightest dark panel
// token (`surface-3`) so the text pairs have an explicit, conservative check.
const darkOverlaySurface = tokenValue('--surface-3', dark);
const translucentStatusCases = [
  ['Dark CAPTCHA error hint on translucent rose fill', '--color-rose-300', '--color-rose-500', 'rose-error-hint'],
  ['Dark CAPTCHA error label on translucent rose fill', '--color-rose-800', '--color-rose-500', 'rose-error-label'],
  ['Dark CAPTCHA success hint on translucent emerald fill', '--color-emerald-300', '--color-emerald-500', 'emerald-success-hint'],
  ['Dark registration success text on translucent emerald fill', '--color-emerald-800', '--color-emerald-500', 'emerald-success-message'],
  ['Dark blog warning text on translucent amber fill', '--color-amber-900', '--color-amber-500', 'amber-blog-warning'],
];
for (const [label, foreground, fillToken, key] of translucentStatusCases) {
  const fill = tokenValue(fillToken, dark);
  if (!darkOverlaySurface || !fill) throw new Error(`missing dark translucent status token for ${label}`);
  const backgroundToken = `--contrast-${key}-background`;
  dark[backgroundToken] = composite(fill, darkOverlaySurface, 0.1);
  pairs.push([label, foreground, backgroundToken, 4.5, ['Dark']]);
}

let failed = 0;
for (const [themeName, theme] of [['Light', light], ['Dark', dark]]) {
  console.log(`\n${themeName}`);
  console.log('| Check | Background | Ratio | Limit | Result |');
  console.log('| --- | --- | --- | --- | --- |');
  for (const [label, foreground, background, minimum, themeNames] of pairs) {
    if (themeNames && !themeNames.includes(themeName)) continue;
    const fg = tokenValue(foreground, theme);
    const bg = tokenValue(background, theme);
    if (!fg || !bg) {
      console.log(`| ${label} | ${background} | — | ${minimum}:1 | token not found |`);
      failed += 1;
      continue;
    }
    const ratio = contrast(fg, bg);
    const pass = ratio >= minimum;
    if (!pass) failed += 1;
    console.log(`| ${label} | ${background} ${bg} | ${ratio.toFixed(2)}:1 | ${minimum}:1 | ${pass ? 'pass' : '**FAIL**'} |`);
  }
}

const stateModifiers = new Set([
  'hover', 'focus', 'focus-visible', 'active', 'disabled', 'visited', 'checked',
  'group-hover', 'group-focus', 'group-focus-within', 'peer-checked',
]);

function splitVariants(className) {
  const parts = [];
  let current = '';
  let squareDepth = 0;
  for (const character of className) {
    if (character === '[') squareDepth += 1;
    if (character === ']') squareDepth = Math.max(0, squareDepth - 1);
    if (character === ':' && squareDepth === 0) {
      parts.push(current);
      current = '';
    } else current += character;
  }
  parts.push(current);
  return parts;
}

function normalizeUtilityColorName(name) {
  if (name.startsWith('[') && name.endsWith(']')) {
    const arbitrary = name.slice(1, -1);
    return /^#[\da-f]{3,8}$/i.test(arbitrary) ? arbitrary : null;
  }
  return name;
}

function isColorUtilityName(name) {
  return name.startsWith('#') || ['white', 'black'].includes(name)
    || Object.prototype.hasOwnProperty.call(semanticAliases, name)
    || /^[a-z]+-\d{2,3}$/.test(name);
}

function parseColorUtility(className) {
  const parts = splitVariants(className);
  const utility = parts.pop() ?? '';
  const isBackground = utility.startsWith('bg-');
  const isForeground = utility.startsWith('text-');
  if ((!isBackground && !isForeground) || parts.includes('print')) return null;

  const rawValue = utility.slice(isBackground ? 3 : 5);
  if (!rawValue || ['transparent', 'current', 'inherit'].includes(rawValue)) return null;
  let name = rawValue;
  let alpha = 1;
  const alphaMatch = rawValue.match(/\/\[?([\d.]+)\]?$/);
  if (alphaMatch) {
    name = rawValue.slice(0, alphaMatch.index);
    const parsed = Number(alphaMatch[1]);
    alpha = parsed <= 1 ? parsed : parsed / 100;
  }
  name = normalizeUtilityColorName(name);
  if (!name || !isColorUtilityName(name) || name.startsWith('gradient-') || name.startsWith('opacity-')) return null;
  const darkMode = parts.includes('dark');
  const state = parts.filter((part) => stateModifiers.has(part)).join(':');
  return { kind: isBackground ? 'background' : 'foreground', name, alpha, darkMode, state, className };
}

function parseGradientStop(className) {
  const parts = splitVariants(className);
  const utility = parts.pop() ?? '';
  const match = utility.match(/^(from|via|to)-(.+)$/);
  if (!match || parts.includes('print')) return null;

  let [, position, name] = match;
  let alpha = 1;
  const alphaMatch = name.match(/\/\[?([\d.]+)\]?$/);
  if (alphaMatch) {
    name = name.slice(0, alphaMatch.index);
    const parsed = Number(alphaMatch[1]);
    alpha = parsed <= 1 ? parsed : parsed / 100;
  }
  name = normalizeUtilityColorName(name);
  if (!name || !isColorUtilityName(name) || ['transparent', 'current', 'inherit'].includes(name)) return null;
  const darkMode = parts.includes('dark');
  const state = parts.filter((part) => stateModifiers.has(part)).join(':');
  return { position, name, alpha, darkMode, state, className };
}

function classUtility(className) {
  const parts = splitVariants(className);
  if (parts.includes('print')) return null;
  return parts.at(-1) ?? '';
}

function utilityIsRelevant(className, themeName, state) {
  const parts = splitVariants(className);
  if (parts.includes('print') || (parts.includes('dark') && themeName !== 'Dark')) return false;
  const classState = parts.filter((part) => stateModifiers.has(part)).join(':');
  return classState === '' || classState === state;
}

function hasGradientDirection(classString, themeName, state) {
  return classString.split(/\s+/).some((className) => {
    if (!utilityIsRelevant(className, themeName, state)) return false;
    const utility = classUtility(className) ?? '';
    return /^(?:bg-gradient-to-|bg-linear-to-|bg-radial|bg-conic)/.test(utility);
  });
}

function hasGradientStop(classString, themeName, state) {
  return classString.split(/\s+/).some((className) => (
    utilityIsRelevant(className, themeName, state)
      && /^(?:from|via|to)-/.test(classUtility(className) ?? '')
  ));
}

function isPaintBackgroundUtility(utility) {
  return utility.startsWith('bg-')
    && !/^(?:bg-gradient-to-|bg-linear-to-|bg-radial|bg-conic|bg-clip-|bg-opacity-|bg-none$|bg-auto$|bg-cover$|bg-contain$|bg-center$|bg-top$|bg-bottom$|bg-left$|bg-right$|bg-fixed$|bg-local$|bg-scroll$)/.test(utility)
    && utility !== 'bg-transparent';
}

function hasBackgroundUtility(classString, themeName, state) {
  return classString.split(/\s+/).some((className) => (
    utilityIsRelevant(className, themeName, state)
      && isPaintBackgroundUtility(classUtility(className) ?? '')
  ));
}

function chooseUtility(candidates, themeName, state) {
  const matchingState = candidates.filter((candidate) => candidate.state === state || candidate.state === '');
  const active = matchingState.filter((candidate) => !candidate.darkMode || themeName === 'Dark');
  const darkOverride = themeName === 'Dark' ? active.filter((candidate) => candidate.darkMode) : [];
  return darkOverride.at(-1) ?? active.at(-1) ?? null;
}

function minimumForForeground(foreground, visibleText) {
  if (!visibleText) return 3;
  // Existing project guidance reserves these two muted steps for fine print;
  // the token-pair table separately verifies them against every real surface.
  if (/^(?:navy|slate)-(?:300|400)$/.test(foreground.name)) return 3.5;
  return 4.5;
}

function visibleTextInJsx(node) {
  if (!node) return false;
  if (ts.isJsxText(node)) return node.getText().trim().length > 0;
  if (ts.isJsxExpression(node)) return Boolean(node.expression) && node.expression.kind !== ts.SyntaxKind.JsxEmptyExpression;
  if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return node.children.some(visibleTextInJsx);
  if (ts.isJsxSelfClosingElement(node)) return false;
  return false;
}

function classStringsFromAttribute(attribute, sourceFile) {
  if (!attribute?.initializer) return [];
  const values = [];
  function visit(node) {
    if (ts.isStringLiteralLike(node)) values.push(node.text);
    else if (ts.isTemplateExpression(node)) {
      values.push(node.head.text);
      for (const span of node.templateSpans) values.push(span.literal.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(attribute.initializer);
  return values.filter((value) => value.trim().length > 0);
}

function combineClassAlternatives(left, right) {
  const combined = [];
  for (const leftValue of left) {
    for (const rightValue of right) {
      combined.push(`${leftValue} ${rightValue}`.trim());
      if (combined.length >= 32) return [...new Set(combined)];
    }
  }
  return [...new Set(combined)];
}

function classExpressionAlternatives(node) {
  if (!node) return [''];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)
    || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node)) {
    return classExpressionAlternatives(node.expression);
  }
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    let alternatives = [node.head.text];
    for (const span of node.templateSpans) {
      alternatives = combineClassAlternatives(alternatives, classExpressionAlternatives(span.expression));
      alternatives = combineClassAlternatives(alternatives, [span.literal.text]);
    }
    return alternatives;
  }
  if (ts.isConditionalExpression(node)) {
    return [...classExpressionAlternatives(node.whenTrue), ...classExpressionAlternatives(node.whenFalse)].slice(0, 32);
  }
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      return ['', ...classExpressionAlternatives(node.right)].slice(0, 32);
    }
    if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      return [...classExpressionAlternatives(node.left), ...classExpressionAlternatives(node.right)].slice(0, 32);
    }
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return combineClassAlternatives(
        classExpressionAlternatives(node.left), classExpressionAlternatives(node.right),
      );
    }
  }
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.reduce((alternatives, element) => (
      combineClassAlternatives(alternatives, classExpressionAlternatives(element))
    ), ['']);
  }
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.reduce((alternatives, property) => {
      if (!ts.isPropertyAssignment(property)) return alternatives;
      const key = ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)
        ? property.name.text : '';
      if (!key || property.initializer.kind === ts.SyntaxKind.FalseKeyword
        || (ts.isStringLiteralLike(property.initializer) && !property.initializer.text)) return alternatives;
      const valueAlternatives = property.initializer.kind === ts.SyntaxKind.TrueKeyword
        ? [key] : ['', key];
      return combineClassAlternatives(alternatives, valueAlternatives);
    }, ['']);
  }
  if (ts.isCallExpression(node)) {
    return node.arguments.reduce((alternatives, argument) => (
      combineClassAlternatives(alternatives, classExpressionAlternatives(argument))
    ), ['']);
  }
  return [''];
}

function hasOpaqueClassValue(node) {
  if (!node) return false;
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)
    || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node)) {
    return hasOpaqueClassValue(node.expression);
  }
  if (ts.isIdentifier(node)) return !['undefined', 'null', 'true', 'false'].includes(node.text);
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return false;
  if (ts.isConditionalExpression(node)) {
    return hasOpaqueClassValue(node.whenTrue) || hasOpaqueClassValue(node.whenFalse);
  }
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      return hasOpaqueClassValue(node.right);
    }
    return hasOpaqueClassValue(node.left) || hasOpaqueClassValue(node.right);
  }
  if (ts.isTemplateExpression(node)) return node.templateSpans.some((span) => hasOpaqueClassValue(span.expression));
  if (ts.isArrayLiteralExpression(node)) return node.elements.some(hasOpaqueClassValue);
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.some((property) => (
      ts.isPropertyAssignment(property) && hasOpaqueClassValue(property.initializer)
    ));
  }
  if (ts.isCallExpression(node)) return node.arguments.some(hasOpaqueClassValue);
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return true;
  return false;
}

function classNameAlternatives(attribute, sourceFile) {
  if (!attribute?.initializer) return [];
  const initializer = attribute.initializer;
  if (ts.isStringLiteralLike(initializer)) return [initializer.text];
  if (ts.isJsxExpression(initializer)) {
    if (hasOpaqueClassValue(initializer.expression)) return null;
    return classExpressionAlternatives(initializer.expression)
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
  }
  return [];
}

function jsxElementForAttribute(attribute) {
  const opening = attribute.parent?.parent;
  if (!opening) return null;
  if (ts.isJsxSelfClosingElement(opening)) return opening;
  return ts.isJsxOpeningElement(opening) ? opening.parent : null;
}

function classAttributeForElement(element, sourceFile) {
  if (!element) return null;
  const opening = ts.isJsxElement(element) ? element.openingElement
    : ts.isJsxSelfClosingElement(element) ? element
      : null;
  return opening?.attributes.properties.find((property) => (
    ts.isJsxAttribute(property) && property.name.getText(sourceFile) === 'className'
  )) ?? null;
}

function parentJsxElement(element) {
  let parent = element?.parent;
  while (parent && !ts.isJsxElement(parent) && !ts.isJsxFragment(parent)) parent = parent.parent;
  return parent ?? null;
}

function translucentStatusPaint(selected, themeName, theme) {
  // Status tints such as dark:bg-rose-500/10 sit on dark panels. Use the
  // lightest opaque panel token as their base so inherited text is checked
  // against a conservative composite, instead of silently skipping the pair.
  if (themeName !== 'Dark' || selected.alpha > 0.2
    || !/^(?:rose|emerald|amber)-\d{2,3}$/.test(selected.name)) return null;
  const fill = colorValue(selected.name, theme);
  const surface = tokenValue('--surface-3', theme);
  if (!fill || !surface) return null;
  return {
    kind: 'solid',
    name: `${selected.name}/${selected.alpha} over --surface-3`,
    hex: composite(fill, surface, selected.alpha),
  };
}

function paintForClassString(classString, themeName, state) {
  const classes = classString.split(/\s+/).filter(Boolean);
  const theme = themeName === 'Dark' ? dark : light;

  if (hasGradientDirection(classString, themeName, state)) {
    const rawStops = classes.filter((className) => (
      utilityIsRelevant(className, themeName, state)
        && /^(?:from|via|to)-/.test(classUtility(className) ?? '')
    ));
    const parsedStops = rawStops.map(parseGradientStop).filter(Boolean);
    if (!rawStops.length || parsedStops.length !== rawStops.length) return { kind: 'unknown' };

    const stops = ['from', 'via', 'to'].map((position) => (
      chooseUtility(parsedStops.filter((stop) => stop.position === position), themeName, state)
    )).filter(Boolean);
    if (!stops.length || stops.some((stop) => stop.alpha !== 1)) return { kind: 'unknown' };
    const resolvedStops = stops.map((stop) => ({
      name: `${stop.position}-${stop.name}`,
      hex: colorValue(stop.name, theme),
    }));
    if (resolvedStops.some((stop) => !stop.hex)) return { kind: 'unknown' };
    return { kind: 'gradient', stops: resolvedStops };
  }

  const rawBackgrounds = classes.filter((className) => (
    utilityIsRelevant(className, themeName, state)
      && isPaintBackgroundUtility(classUtility(className) ?? '')
  ));
  const backgrounds = rawBackgrounds.map(parseColorUtility).filter((utility) => (
    utility?.kind === 'background'
  ));
  const selected = chooseUtility(backgrounds, themeName, state);
  if (selected) {
    if (selected.alpha !== 1) {
      return translucentStatusPaint(selected, themeName, theme) ?? { kind: 'unknown' };
    }
    const hex = colorValue(selected.name, theme);
    return hex ? { kind: 'solid', name: selected.name, hex } : { kind: 'unknown' };
  }
  if (rawBackgrounds.length || hasGradientStop(classString, themeName, state)) return { kind: 'unknown' };
  return null;
}

function contrastPair(foreground, backgroundName, backgroundHex, classString, file, line, themeName, visibleText) {
  // Low-opacity fills/strokes on empty icon-only wrappers are decorative; they
  // are not foreground text or essential non-text content.
  if (!visibleText && foreground.alpha < 0.15) return null;
  const theme = themeName === 'Dark' ? dark : light;
  const baseForeground = colorValue(foreground.name, theme);
  if (!baseForeground || !backgroundHex) return null;
  const fg = foreground.alpha === 1
    ? baseForeground
    : composite(baseForeground, backgroundHex, foreground.alpha);
  const minimum = minimumForForeground(foreground, visibleText);
  const ratio = contrast(fg, backgroundHex);
  return {
    checked: 1,
    failure: ratio < minimum ? {
      mode: themeName,
      ratio,
      minimum,
      foreground: foreground.name,
      background: backgroundName,
      file,
      line,
      classString: classString.replace(/\s+/g, ' ').trim(),
    } : null,
  };
}

function directPairFailures(classString, themeName, file, line, visibleText) {
  const utilities = classString.split(/\s+/).map(parseColorUtility).filter(Boolean);
  const foregrounds = utilities.filter((utility) => utility.kind === 'foreground');
  const gradientStops = classString.split(/\s+/).map(parseGradientStop).filter(Boolean);
  if (!foregrounds.length) return { checked: 0, failures: [] };

  const states = new Set(['', ...utilities.map((utility) => utility.state).filter(Boolean),
    ...gradientStops.map((utility) => utility.state).filter(Boolean)]);
  let checked = 0;
  const failures = [];
  for (const state of states) {
    const foreground = chooseUtility(foregrounds, themeName, state);
    if (!foreground) continue;
    const paint = paintForClassString(classString, themeName, state);
    if (!paint || paint.kind === 'unknown') continue;
    const pairsToCheck = paint.kind === 'gradient'
      ? paint.stops
      : [{ name: paint.name, hex: paint.hex }];
    for (const background of pairsToCheck) {
      const result = contrastPair(
        foreground, background.name, background.hex, classString, file, line, themeName, visibleText,
      );
      if (!result) continue;
      checked += result.checked;
      if (result.failure) failures.push(result.failure);
    }
  }
  return { checked, failures };
}

function paintSignature(paint) {
  if (paint.kind === 'solid') return `solid:${paint.hex}`;
  if (paint.kind === 'gradient') return `gradient:${paint.stops.map((stop) => stop.hex).join(',')}`;
  return 'unknown';
}

function nearestAncestorPaint(element, sourceFile, themeName, state) {
  let ancestor = parentJsxElement(element);
  while (ancestor) {
    const attribute = classAttributeForElement(ancestor, sourceFile);
    const alternatives = classNameAlternatives(attribute, sourceFile);
    if (alternatives === null) return { kind: 'unknown' };
    if (alternatives?.length) {
      const paints = alternatives.map((classString) => paintForClassString(classString, themeName, state));
      if (paints.some((paint) => paint?.kind === 'unknown')) return { kind: 'unknown' };
      if (paints.every((paint) => paint === null)) {
        ancestor = parentJsxElement(ancestor);
        continue;
      }
      if (paints.some((paint) => paint === null)) return { kind: 'unknown' };
      const signatures = new Set(paints.map(paintSignature));
      return signatures.size === 1 ? paints[0] : { kind: 'unknown' };
    }
    ancestor = parentJsxElement(ancestor);
  }
  return null;
}

function inheritedPairFailures(classString, element, sourceFile, file, line, themeName, visibleText) {
  const utilities = classString.split(/\s+/).map(parseColorUtility).filter(Boolean);
  const foregrounds = utilities.filter((utility) => utility.kind === 'foreground');
  const ownPaint = paintForClassString(classString, themeName, '');
  if (!foregrounds.length || ownPaint || !element) return { checked: 0, failures: [] };

  const states = new Set(['', ...foregrounds.map((utility) => utility.state).filter(Boolean)]);
  let checked = 0;
  const failures = [];
  for (const state of states) {
    const foreground = chooseUtility(foregrounds, themeName, state);
    if (!foreground) continue;
    const paint = nearestAncestorPaint(element, sourceFile, themeName, state);
    if (!paint || paint.kind === 'unknown') continue;
    const fgPairs = paint.kind === 'gradient'
      ? paint.stops
      : [{ name: paint.name, hex: paint.hex }];
    for (const background of fgPairs) {
      const result = contrastPair(
        foreground, background.name, background.hex, classString, file, line, themeName, visibleText,
      );
      if (!result) continue;
      checked += result.checked;
      if (result.failure) failures.push(result.failure);
    }
  }
  return { checked, failures };
}

function isInsideJsxClassName(node, sourceFile) {
  let parent = node.parent;
  while (parent) {
    if (ts.isJsxAttribute(parent)) {
      return parent.name.getText(sourceFile) === 'className';
    }
    if (ts.isJsxElement(parent) || ts.isJsxSelfClosingElement(parent)) return false;
    parent = parent.parent;
  }
  return false;
}

function walkSourceFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkSourceFiles(fullPath));
    else if (/\.tsx?$/.test(entry.name)) files.push(fullPath);
  }
  return files;
}

let scannedStrings = 0;
let scannedSourcePairs = 0;
const sourceFailures = [];
for (const file of walkSourceFiles(sourceRoot)) {
  const source = fs.readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

  function visit(node) {
    if (ts.isStringLiteralLike(node) && !isInsideJsxClassName(node, sourceFile)) {
      const value = node.text;
      const parsed = value.split(/\s+/).some((part) => parseColorUtility(part));
      if (parsed) {
        scannedStrings += 1;
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        // Class-list literals outside JSX are tested as text-bearing utilities.
        for (const themeName of ['Light', 'Dark']) {
          const result = directPairFailures(value, themeName, file, line + 1, true);
          scannedSourcePairs += result.checked;
          sourceFailures.push(...result.failures);
        }
      }
    }

    if (ts.isJsxAttribute(node) && node.name.getText(sourceFile) === 'className') {
      const element = jsxElementForAttribute(node);
      const visibleText = visibleTextInJsx(element);
      const sourceStrings = classStringsFromAttribute(node, sourceFile);
      const classStrings = classNameAlternatives(node, sourceFile) ?? sourceStrings;
      const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      for (const classString of classStrings) {
        for (const themeName of ['Light', 'Dark']) {
          const direct = directPairFailures(classString, themeName, file, position.line + 1, visibleText);
          scannedSourcePairs += direct.checked;
          sourceFailures.push(...direct.failures);
          const inherited = inheritedPairFailures(
            classString, element, sourceFile, file, position.line + 1, themeName, visibleText,
          );
          scannedSourcePairs += inherited.checked;
          sourceFailures.push(...inherited.failures);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
}

if (sourceFailures.length) {
  console.log('\nSource-derived foreground/background combinations');
  const seen = new Set();
  for (const failure of sourceFailures) {
    const relative = path.relative(path.resolve(here, '..'), failure.file).replaceAll(path.sep, '/');
    const key = `${failure.mode}|${failure.foreground}|${failure.background}|${relative}|${failure.line}|${failure.classString}`;
    if (seen.has(key)) continue;
    seen.add(key);
    console.log(
      `FAIL ${failure.mode} ${failure.ratio.toFixed(2)}:1 (min ${failure.minimum}:1) `
      + `${failure.foreground} on ${failure.background} — ${relative}:${failure.line} `
      + `[${failure.classString}]`,
    );
  }
  failed += seen.size;
}

console.log(`\nScanned ${scannedStrings} class-string literals and ${scannedSourcePairs} explicit source colour pairs across both themes.`);
console.log(failed === 0 ? 'All checked color pairs meet the configured contrast minimums.' : `${failed} color pair check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
