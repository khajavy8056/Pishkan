import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BackupStorageGuide } from '../src/components/BackupStorageGuide';
import { api } from '../src/lib/api';

vi.mock('../src/lib/api', () => ({ api: { post: vi.fn(), get: vi.fn() }, ApiFailure: class extends Error {} }));
afterEach(() => { cleanup(); sessionStorage.clear(); vi.resetAllMocks(); });

const show = (unsaved = false) => render(<MemoryRouter><BackupStorageGuide unsaved={unsaved} /></MemoryRouter>);

describe('external backup setup guide', () => {
  it('provides safe official Google links and warns about unsupported destinations', () => {
    show();
    expect(screen.getByText(/هم‌زمان SFTP/)).toBeTruthy();
    expect(screen.getByText(/رمزگذاری نشده/)).toBeTruthy();
    const google = screen.getByRole('link', { name: /Google Cloud Console/ });
    expect(google.getAttribute('href')).toBe('https://console.cloud.google.com/');
    expect(google.getAttribute('rel')).toContain('noopener');
    expect(screen.getByText(/اثر انگشت کلید میزبان/)).toBeTruthy();
  });

  it('requires saved settings and shows the probe result', async () => {
    const rendered = show(true);
    const button = screen.getByRole('button', { name: /آزمایش مقصد تکی ذخیره‌شده/ });
    expect(button.hasAttribute('disabled')).toBe(true);
    rendered.rerender(<MemoryRouter><BackupStorageGuide unsaved={false} /></MemoryRouter>);
    vi.mocked(api.post).mockResolvedValueOnce({ data: { ok: true, message: 'بازخوانی موفق' } } as never);
    fireEvent.click(button);
    expect((await screen.findByRole('status')).textContent).toContain('بازخوانی موفق');
    expect(api.post).toHaveBeenCalledWith('/api/system/backups/external/test');
  });

  it('runs the selected complete restore drill and shows individual failures', async () => {
    const rendered = show(true);
    expect((screen.getByRole('button', { name: 'تست کامل Google Drive' }) as HTMLButtonElement).disabled).toBe(true);
    rendered.rerender(<MemoryRouter><BackupStorageGuide unsaved={false} /></MemoryRouter>);
    vi.mocked(api.post).mockResolvedValueOnce({ data: { id: 'job-one' } } as never);
    vi.mocked(api.get).mockResolvedValueOnce({ data: { status: 'failed', progress: 100, message: 'آزمون کامل نبود', result: { target: 'gdrive', steps: [{ name: 'بازیابی جداگانه', status: 'failed', message: 'دیسک پر است' }] } } } as never);
    fireEvent.click(screen.getByRole('button', { name: 'تست کامل Google Drive' }));
    expect((await screen.findByText(/دیسک پر است/)).textContent).toContain('بازیابی جداگانه');
    expect(api.post).toHaveBeenCalledWith('/api/system/backups/drills', { target: 'gdrive' });
    expect(api.get).toHaveBeenCalledWith('/api/system/backups/jobs/job-one');
  });

  it('resumes the last unfinished job after returning to settings', async () => {
    sessionStorage.setItem('pishkan.backup-drill-job', 'remembered-job');
    vi.mocked(api.get).mockResolvedValueOnce({ data: { status: 'done', progress: 100, message: 'آزمون کامل موفق بود', result: { target: 'local', steps: [] } } } as never);
    show();
    expect(await screen.findByText(/آزمون کامل موفق بود/)).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/api/system/backups/jobs/remembered-job');
    expect(sessionStorage.getItem('pishkan.backup-drill-job')).toBeNull();
  });

  it('tests each saved destination explicitly', async () => {
    show();
    vi.mocked(api.post).mockResolvedValueOnce({ data: { ok: true, target: 'gdrive', message: 'بازخوانی موفق' } } as never);
    fireEvent.click(screen.getByRole('button', { name: 'آزمایش Google Drive' }));
    expect((await screen.findByRole('status')).textContent).toContain('gdrive');
    expect(api.post).toHaveBeenCalledWith('/api/system/backups/external/test', { target: 'gdrive' });
  });
});
