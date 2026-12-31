import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { NewYearCard } from '../src/components/new-year-card';

/**
 * The corner card is only allowed on screen when the code it prints would be
 * accepted at checkout, so these tests cover both halves of that promise: it
 * stays hidden for every non-active answer, and when it does appear it shows the
 * real code the API sent — never a hard-coded "20% off" sentence.
 */

const ACTIVE = {
  ok: true,
  data: {
    enabled: true,
    active: true,
    code: 'TAK2027',
    percent: 20,
    title: 'تخفیف ۲۰٪ سال نو میلادی',
    minAmount: 0,
    startsAt: '2026-12-28T00:00:00.000Z',
    expiresAt: '2027-01-10T23:59:59.000Z',
    reason: 'active',
  },
};

let payload: unknown = ACTIVE;

const mount = (search = '') => render(
  <MemoryRouter initialEntries={[`/${search}`]}>
    <NewYearCard />
  </MemoryRouter>,
);

const LABEL = 'تبریک سال نو و کد تخفیف';

/** The card waits 1.2 s so it never competes with the page's first paint. */
const shown = async () => {
  const card = await screen.findByLabelText(LABEL, {}, { timeout: 4000 });
  await waitFor(() => expect(card.className).toContain('translate-y-0'), { timeout: 4000 });
  return card;
};

/** Nothing should be on screen — assert over a window longer than the delay. */
const staysHidden = async () => {
  await new Promise((resolve) => setTimeout(resolve, 1600));
  expect(screen.queryByLabelText(LABEL)).toBeNull();
};

describe('New Year corner card', () => {
  beforeEach(() => {
    payload = ACTIVE;
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => payload,
    } as unknown as Response)));
    window.localStorage.clear();
    document.body.removeAttribute('data-new-year-card');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the code the API advertises, not a hard-coded percentage', async () => {
    mount();
    const card = await shown();

    expect(screen.getByText('TAK2027')).toBeTruthy();
    expect(screen.getByText(/20٪ تخفیف/)).toBeTruthy();
    // It parks above the phone's dock and the chat button instead of covering them.
    expect(card.className).toContain('bottom-[calc(9.25rem');
    // …and it asks the «back to top» button to step aside while it is up.
    expect(document.body.dataset.newYearCard).toBe('true');
  });

  it('stays off the page when the code cannot be redeemed right now', async () => {
    payload = { ok: true, data: { ...ACTIVE.data, active: false, reason: 'expired' } };
    mount();
    await staysHidden();
  });

  it('stays off the page when the office switched the card off', async () => {
    payload = { ok: true, data: { ...ACTIVE.data, enabled: false, active: false, code: null, reason: 'disabled' } };
    mount();
    await staysHidden();
  });

  it('keeps a scheduled code visible for the owner preview only', async () => {
    payload = { ok: true, data: { ...ACTIVE.data, active: false, reason: 'scheduled' } };

    mount();
    await staysHidden();

    mount('?ny=1');
    await shown();
    expect(screen.getByText('TAK2027')).toBeTruthy();
    expect(screen.getByText(/پیش‌نمایش مدیر/)).toBeTruthy();
  });

  it('closes for the day and remembers it', async () => {
    mount();
    await shown();

    fireEvent.click(screen.getByLabelText('بستن کارت تبریک'));
    await waitFor(() => expect(screen.queryByLabelText(LABEL)).toBeNull());
    expect(window.localStorage.getItem('pishkan.newyear.card.dismissed'))
      .toBe(new Date().toISOString().slice(0, 10));
    expect(document.body.dataset.newYearCard).toBeUndefined();

    // A later page view on the same day does not greet again.
    mount();
    await staysHidden();
  });

  it('closes on Escape too, so the keyboard is never trapped by a greeting', async () => {
    mount();
    await shown();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText(LABEL)).toBeNull());
  });

  it('copies the code and confirms it', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    mount();
    await shown();

    fireEvent.click(screen.getByText('کپی'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('TAK2027'));
    expect(await screen.findByText('کپی شد')).toBeTruthy();
  });
});
