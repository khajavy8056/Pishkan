import { describe, expect, it } from 'vitest';
import { sanitizeBlogHtml } from '../src/modules/blog/service.js';
import { csvCell } from '../src/lib/csv.js';
import { generateResetPassword } from '../src/lib/crypto.js';

describe('security regressions', () => {
  it('parses and sanitizes article markup for direct API writes', () => {
    const cleaned = sanitizeBlogHtml('<p>سلام <strong>دنیا</strong></p><img src=x onerror=alert(1)><a href="&#x6a;avascript:alert(1)">x</a><svg><script>alert(2)</script></svg><iframe src="https://evil.test"></iframe><a href="//evil.test">bad</a><img src="/api/public/blog/media/abc" alt="ok">');
    expect(cleaned).toContain('<strong>دنیا</strong>');
    expect(cleaned).toContain('src="/api/public/blog/media/abc"');
    expect(cleaned).not.toMatch(/onerror|javascript|<script|<svg|<iframe|\/\/evil/i);
  });
  it('generates a strong, varied one-time password', () => {
    const samples = Array.from({ length: 100 }, generateResetPassword);
    expect(new Set(samples).size).toBe(100);
    for (const p of samples) expect(p).toMatch(/^Aa[a-km-zA-HJ-NP-Z2-9]{6}#[a-km-zA-HJ-NP-Z2-9]{14}9$/);
  });
  it('prevents spreadsheet formulas in exported text cells without corrupting numbers', () => {
    for (const input of ['=1+1', '+cmd', '-cmd', '@cmd', '  =1+1', '\t=1+1', '\rtest']) {
      expect(csvCell(input)).toBe(`"'${input}"`);
    }
    expect(csvCell(-42)).toBe('"-42"');
    expect(csvCell('سلام,"دوست"')).toBe('"سلام,""دوست"""');
  });

});
