import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HeroSlider } from '../src/components/landing/HeroSlider';
import { HeroSlidesEditor } from '../src/components/HeroSlidesEditor';
import { SiteContext } from '../src/lib/site';
import { ToastProvider } from '../src/components/ui';
import { api } from '../src/lib/api';
import { DEFAULT_HERO_SLIDES, parseHeroSlides, safeHeroUrl } from '../src/lib/hero-slider';

function slider(settings: Record<string, string> = {}) {
  return render(<SiteContext.Provider value={{ site: null, loading: false, reload: async () => {}, setting: (key) => settings[key] ?? '' }}><HeroSlider brandName="پیشخوان" /></SiteContext.Provider>);
}

describe('hero slider', () => {
  it('preserves the legacy building and switches to the Android slide, hiding missing store links', () => {
    slider({ 'landing.hero_image_url': '/images/custom.webp', 'landing.app_bazaar_url': 'https://cafebazaar.ir/app/example' });
    expect(screen.getByRole('img', { name: 'کارهای اداری‌تان را به ما بسپارید' }).getAttribute('src')).toBe('/images/custom.webp');
    fireEvent.click(screen.getByRole('button', { name: 'اسلاید بعدی' }));
    expect(screen.getByText('اپلیکیشن پیشخوان، همیشه همراه شما')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'دانلود نسخه اندروید' }));
    expect(screen.getByRole('link', { name: 'کافه‌بازار' }).getAttribute('href')).toContain('cafebazaar.ir');
    expect(screen.queryByRole('link', { name: 'مایکت' })).toBeNull();
    const directLink = screen.getByRole('link', { name: 'دانلود مستقیم' });
    expect(directLink.getAttribute('href')).toBe('/downloads/pishkan-android-latest.apk');
    expect(directLink.hasAttribute('download')).toBe(true);
    expect(directLink.getAttribute('target')).toBeNull();
  });
  it('renders transparent artwork and independent decorative layers', () => {
    slider();
    const image = screen.getByRole('img', { name: 'کارهای اداری‌تان را به ما بسپارید' });
    expect(image.getAttribute('src')).toContain('hero-building-cutout.webp');
    expect(image.parentElement?.classList.contains('hero-slider-frame--cutout')).toBe(true);
    expect(document.querySelectorAll('.hero-art-layer')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'اسلاید بعدی' }));
    expect(screen.getByRole('img', { name: 'اپلیکیشن پیشخوان، همیشه همراه شما' }).getAttribute('src')).toContain('hero-phone-cutout.webp');
    expect(document.querySelectorAll('.hero-art-layer')).toHaveLength(3);
  });
  it('includes a third slide composed solely of service illustrations', () => {
    slider();
    fireEvent.click(screen.getByRole('button', { name: /نمایش اسلاید ۳/ }));
    expect(screen.getByText('خدمات متنوع، یک پیشخوان')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'آشنایی با خدمات' }).getAttribute('href')).toBe('/services');
    expect(document.querySelectorAll('.hero-art-layer')).toHaveLength(5);
    expect(document.querySelector('.hero-slider-frame')).toBeNull();
  });
  it('accepts more than twelve slides and supports copying a slide', () => {
    const slides = Array.from({ length: 20 }, (_, i) => ({ ...DEFAULT_HERO_SLIDES[0]!, id: `slide-${i}` }));
    const onChange = vi.fn();
    render(<ToastProvider><HeroSlidesEditor value={JSON.stringify(slides)} onChange={onChange} onImageUploaded={() => {}} /></ToastProvider>);
    expect(screen.getByRole('button', { name: 'اسلاید جدید' }).hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'تکثیر اسلاید 1' }));
    const copied = JSON.parse(onChange.mock.lastCall![0]);
    expect(copied).toHaveLength(21);
    expect(copied[1].id).not.toBe(copied[0].id);
    expect(copied[1].layers[0].id).not.toBe(copied[0].layers[0].id);
  });
  it('adds the new design without deleting saved custom slides and requires confirmation', () => {
    const saved = [{ ...DEFAULT_HERO_SLIDES[0]!, id: 'custom', title: 'custom title' }];
    const onChange = vi.fn();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      render(<ToastProvider><HeroSlidesEditor value={JSON.stringify(saved)} onChange={onChange} onImageUploaded={() => {}} /></ToastProvider>);
      const button = screen.getByRole('button', { name: 'افزودن طرح جدید بدون حذف اسلایدهای قبلی' });
      fireEvent.click(button);
      expect(onChange).not.toHaveBeenCalled();
      confirm.mockReturnValue(true);
      fireEvent.click(button);
      const updated = JSON.parse(onChange.mock.lastCall![0]);
      expect(updated).toHaveLength(4);
      expect(updated.slice(0, 3).map((slide: {title: string}) => slide.title)).toEqual(DEFAULT_HERO_SLIDES.map((slide) => slide.title));
      expect(updated[3]).toEqual(saved[0]);
      expect(new Set(updated.map((slide: {id: string}) => slide.id)).size).toBe(4);
    } finally { confirm.mockRestore(); }
  });
  it('validates imported JSON on the server and places it in the draft only after confirmation', async () => {
    const example = JSON.stringify([DEFAULT_HERO_SLIDES[0]]);
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { value: example } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      const onChange = vi.fn();
      render(<ToastProvider><HeroSlidesEditor value="[]" onChange={onChange} onImageUploaded={() => {}} /></ToastProvider>);
      fireEvent.change(screen.getByLabelText('JSON اسلایدر'), { target: { value: example } });
      fireEvent.click(screen.getByRole('button', { name: 'بررسی و جایگزینی پیش‌نویس', hidden: true }));
      await waitFor(() => expect(onChange).toHaveBeenCalledWith(example));
      expect(post).toHaveBeenCalledWith('/api/settings/admin/validate-hero-slides', { value: example });
    } finally { post.mockRestore(); confirm.mockRestore(); }
  });
  it('shows the download menu without inventing links and closes it with Escape', () => {
    slider({ 'landing.app_myket_url': 'https://myket.ir/app/example', 'landing.app_android_url': 'https://example.com/app.apk' });
    fireEvent.click(screen.getByRole('button', { name: 'اسلاید بعدی' }));
    const trigger = screen.getByRole('button', { name: 'دانلود نسخه اندروید' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('link', { name: 'مایکت' }).getAttribute('href')).toBe('https://myket.ir/app/example');
    expect(screen.getByRole('link', { name: 'دانلود مستقیم' }).getAttribute('href')).toBe('/downloads/pishkan-android-latest.apk');
    expect(screen.queryByRole('link', { name: /github/i })).toBeNull();
    expect(screen.queryByRole('link', { name: 'کافه‌بازار' })).toBeNull();
    expect(screen.getByText('به‌زودی')).toBeTruthy();
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });
  it('does not rotate while the download choices are open', () => {
    vi.useFakeTimers();
    try {
      slider({ 'landing.hero_slide_interval': '4' });
      fireEvent.click(screen.getByRole('button', { name: 'اسلاید بعدی' }));
      fireEvent.click(screen.getByRole('button', { name: 'دانلود نسخه اندروید' }));
      act(() => vi.advanceTimersByTime(12000));
      expect(screen.getByText('اپلیکیشن پیشخوان، همیشه همراه شما')).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });
  it('rotates over the artwork and lets users pause and explicitly resume', () => {
    vi.useFakeTimers();
    try {
      slider({ 'landing.hero_slide_interval': '4' });
      fireEvent.mouseEnter(document.querySelector('.hero-art-layers')!);
      act(() => vi.advanceTimersByTime(4000));
      expect(screen.getByText('اپلیکیشن پیشخوان، همیشه همراه شما')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'توقف پخش خودکار اسلایدها' }));
      act(() => vi.advanceTimersByTime(8000));
      expect(screen.getByText('اپلیکیشن پیشخوان، همیشه همراه شما')).toBeTruthy();
      fireEvent.focus(screen.getByRole('button', { name: 'شروع پخش خودکار اسلایدها' }));
      fireEvent.click(screen.getByRole('button', { name: 'شروع پخش خودکار اسلایدها' }));
      act(() => vi.advanceTimersByTime(4000));
      expect(screen.getByText('خدمات متنوع، یک پیشخوان')).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });
  it('waits for keyboard focus on controls to leave unless playback was explicitly started', () => {
    vi.useFakeTimers();
    try {
      slider({ 'landing.hero_slide_interval': '4' });
      const next = screen.getByRole('button', { name: 'اسلاید بعدی' });
      fireEvent.focus(next);
      fireEvent.click(next);
      act(() => vi.advanceTimersByTime(8000));
      expect(screen.getByText('اپلیکیشن پیشخوان، همیشه همراه شما')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'توقف پخش خودکار اسلایدها' }));
      fireEvent.click(screen.getByRole('button', { name: 'شروع پخش خودکار اسلایدها' }));
      act(() => vi.advanceTimersByTime(4000));
      expect(screen.getByText('خدمات متنوع، یک پیشخوان')).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });
  it('keeps autoplay paused while focus remains after the mouse leaves', () => {
    vi.useFakeTimers();
    try {
      slider({ 'landing.hero_slide_interval': '4' });
      const region = screen.getByRole('region', { name: 'تصاویر معرفی' });
      const next = screen.getByRole('button', { name: 'اسلاید بعدی' });
      fireEvent.mouseEnter(region);
      fireEvent.focus(next);
      fireEvent.mouseLeave(region);
      act(() => vi.advanceTimersByTime(5000));
      expect(screen.queryByText('اپلیکیشن پیشخوان، همیشه همراه شما')).toBeNull();
      fireEvent.blur(next, { relatedTarget: null });
      act(() => vi.advanceTimersByTime(4000));
      expect(screen.getByText('اپلیکیشن پیشخوان، همیشه همراه شما')).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });
  it('falls back to the building when every slide is disabled or the list is empty', () => {
    slider({ 'landing.hero_slides': '[]' });
    expect(screen.getByRole('img', { name: 'پیشخوان' }).getAttribute('src')).toContain('landing-hero-building');
    expect(screen.queryByRole('button', { name: 'اسلاید بعدی' })).toBeNull();
  });
  it('rejects unsafe URLs and distinguishes unconfigured defaults from an empty list', () => {
    expect(parseHeroSlides('null')).toEqual(DEFAULT_HERO_SLIDES);
    expect(parseHeroSlides('[]')).toEqual([]);
    for (const value of ['javascript:alert(1)', '//evil.test/x', '/\\evil.test']) expect(safeHeroUrl(value)).toBe('');
  });
  it('edits a slide as structured settings, with explicit activation and ordering controls', () => {
    const onChange = vi.fn();
    render(<ToastProvider><HeroSlidesEditor value="null" onChange={onChange} onImageUploaded={() => {}} /></ToastProvider>);
    fireEvent.change(screen.getAllByLabelText('عنوان اسلاید')[0]!, { target: { value: 'معرفی دفتر' } });
    expect(JSON.parse(onChange.mock.lastCall![0])[0].title).toBe('معرفی دفتر');
    expect(screen.getByRole('button', { name: 'پایین بردن اسلاید 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'اسلاید جدید' })).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'افزودن لایه' })[0]!);
    const created = JSON.parse(onChange.mock.lastCall![0]);
    expect(created[0].layers).toHaveLength(4);
    expect(created[0].layers[3].effect).toBe('float');
  });
});
