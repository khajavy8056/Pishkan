/**
 * Bilingual message helper for the installer/manager engine.
 *
 * `windows/lib/*.mjs` is shared between two front-ends:
 *   - the Persian WinForms GUI (installer-gui.ps1 / manager-gui.ps1), which sets
 *     PISHKAN_LANG=fa for the child processes it spawns — office staff read Persian;
 *   - every terminal: the console installer (setup-console.mjs), the manager CLI,
 *     selftest/integration tests, npm scripts — these must be English.
 *
 * Rule: anything this engine prints to a terminal is English. The GUI opts into
 * Persian with PISHKAN_LANG=fa. That is the same "terminal English, panel Persian"
 * split the product uses elsewhere, and the seed of a full bilingual UI.
 *
 * Default is `en` on purpose: a code path that forgets to set the variable
 * still cannot leak Persian into a terminal.
 *
 * Usage (single line only — the tools/checks/terminal_english.py gate relies on it):
 *   bi('بررسی سیستم', 'System check')
 *   bi(`مسیر ${dir} یافت نشد`, `Path not found: ${dir}`)
 */
export const LANG = (process.env.PISHKAN_LANG || 'en').trim().toLowerCase().startsWith('fa') ? 'fa' : 'en';

/** Pick the Persian or the English variant of a message. */
export function bi(fa, en) {
  return LANG === 'fa' ? fa : en;
}
