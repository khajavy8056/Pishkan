/** Escape one spreadsheet cell, including formula injection, not just CSV syntax.
 * Numeric values remain numeric (including negative amounts). Text is protected
 * even after leading whitespace/control characters, as spreadsheet apps vary in
 * which characters they trim before interpreting a formula.
 */
export function csvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  if (typeof value !== 'number' && (/^[\s\u0000-\u001f\u007f]*[=+\-@]/u.test(text) || /^[\t\r\n]/.test(text))) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}
