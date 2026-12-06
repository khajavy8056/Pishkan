import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { sanitizeHtml, isSafeArticleUrl } from '../src/lib/sanitize';
import { RichTextEditor } from '../src/components/RichTextEditor';
import { ToastProvider } from '../src/components/ui';

describe('article HTML security', () => {
  it('removes active content and protocol-relative or backslash URLs', () => {
    const clean = sanitizeHtml('<p>سلام <b>جهان</b><img src="//evil.test/a" onerror="alert(1)"><a href="/\\\\evil.test">bad</a><a href="&#x6a;avascript:alert(1)">bad</a><svg onload="alert(1)"></svg><img src="/api/public/blog/media/1"></p>');
    expect(clean).toContain('<b>جهان</b>');
    expect(clean).toContain('/api/public/blog/media/1');
    expect(clean).not.toMatch(/evil|onerror|javascript|svg/);
    expect(isSafeArticleUrl('https://example.test/img', true)).toBe(true);
    expect(isSafeArticleUrl('//evil.test', true)).toBe(false);
    expect(isSafeArticleUrl('/\\evil.test')).toBe(false);
    expect(isSafeArticleUrl('mailto:hi@example.test', true)).toBe(false);
  });
  it('cleans legacy editor values, pasted HTML and prevents dropped markup', () => {
    const exec = vi.fn();
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    const { container } = render(<ToastProvider><RichTextEditor value={'<p>ok<img src=x onerror=alert(1)></p>'} onChange={() => {}} /></ToastProvider>);
    const editor = container.querySelector('[contenteditable="true"]')!;
    expect(editor.innerHTML).not.toContain('onerror');
    fireEvent.paste(editor, { clipboardData: { getData: (type: string) => type === 'text/html' ? '<b>hi</b><img src=x onerror=alert(1)>' : '' } });
    expect(exec).toHaveBeenCalledWith('insertHTML', false, expect.stringContaining('<b>hi</b>'));
    expect(exec.mock.calls[0][2]).not.toContain('onerror');
    expect(fireEvent.drop(editor)).toBe(false);
  });
});
