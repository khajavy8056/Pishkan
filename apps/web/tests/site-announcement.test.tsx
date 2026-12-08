import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SiteAnnouncement } from '../src/components/SiteAnnouncement';
import { SiteContext } from '../src/lib/site';

function show(settings: Record<string, string>) {
  return render(<MemoryRouter><SiteContext.Provider value={{ site: null, loading: false, reload: async () => {}, setting: (key) => settings[key] ?? '' }}><SiteAnnouncement /></SiteContext.Provider></MemoryRouter>);
}

describe('site announcement', () => {
  it('shows a configurable accessible link and readable text on a light background', () => {
    show({ 'site.support_notice': 'خبر تازه', 'broadcast.site_color': '#ffffff', 'broadcast.site_link': '/services', 'broadcast.site_button': 'مشاهده خدمات' });
    expect(screen.getByRole('link', { name: 'مشاهده خدمات' }).getAttribute('href')).toBe('/services');
    expect(screen.getByText('خبر تازه').closest('div')?.parentElement?.getAttribute('style')).toContain('rgb(17, 24, 39)');
  });
  it('refuses an unsafe destination and hides empty announcements', () => {
    const { unmount } = show({ 'site.support_notice': 'خبر', 'broadcast.site_link': '//evil.example', 'broadcast.site_button': 'برو' });
    expect(screen.queryByRole('link')).toBeNull();
    unmount();
    const { container } = show({ 'site.support_notice': '  ' });
    expect(container.textContent).toBe('');
  });
});
