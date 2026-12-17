import { useEffect, useRef, useState } from 'react';
import { BellRing, ShieldAlert, X } from 'lucide-react';
import { Button, Modal, useToast } from './ui';
import { currentPushState, enablePush, pushFailureMessage, type EnablePushResult } from '../lib/push';
import { markPushGateSettled } from '../lib/pushGate';

const STAFF_DISMISS_KEY = 'pishkan.notifGate.sessionDismissed';
const CUSTOMER_DISMISS_KEY = 'pishkan.notifGate.customerDismissedAt';
const CUSTOMER_RETRY_MS = 7 * 24 * 60 * 60 * 1000;

function readSession(key: string): string | null {
  try { return sessionStorage.getItem(key); } catch { return null; }
}
function writeSession(key: string, value: string): void {
  try { sessionStorage.setItem(key, value); } catch { /* storage can be disabled */ }
}
function readLocal(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeLocal(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* storage can be disabled */ }
}

type GateState = 'checking' | 'ok' | 'prompt' | 'repair' | 'denied' | 'insecure' | 'server-off';

/**
 * A non-blocking device status hint. The gate is mounted once beside the
 * router, not inside each page shell, so navigation cannot replay the check or
 * reopen a permission dialog. Browser permission is requested only after an
 * explicit click; in-app notifications remain available regardless.
 */
export function NotificationGate({ kind }: { kind: 'customer' | 'staff' | 'admin' }) {
  const { notify } = useToast();
  const [state, setState] = useState<GateState>('checking');
  const [busy, setBusy] = useState(false);
  const attempt = useRef(0);
  useEffect(() => () => { attempt.current += 1; }, []);
  const [failure, setFailure] = useState<EnablePushResult>('error');
  const [guideOpen, setGuideOpen] = useState(false);
  const isStaffSide = kind !== 'customer';

  useEffect(() => {
    let active = true;
    (async () => {
      const push = await currentPushState();
      if (!active) return;

      // If the user already dismissed a staff reminder in this tab, don't
      // resurrect it while moving between panel routes or after a refresh.
      if (isStaffSide && readSession(STAFF_DISMISS_KEY)) { setState('ok'); return; }
      if (push === 'subscribed' || push === 'unsupported') { setState('ok'); return; }
      // A transient status-check failure (API timeout, flaky network) must
      // never nag on load — the next page load simply retries the check.
      if (push === 'unknown') { setState('ok'); return; }
      if (push === 'insecure') { setState(isStaffSide ? 'insecure' : 'ok'); return; }
      if (push === 'denied') { setState(isStaffSide ? 'denied' : 'ok'); return; }
      if (push === 'unsubscribed') {
        // A past browser grant is reused silently. This never calls
        // requestPermission; if the worker/server cannot be repaired, show a
        // small status hint instead of a modal or an error toast.
        const result = await enablePush();
        if (!active) return;
        if (result === 'subscribed') {
          setState('ok');
          return;
        }
        if (result === 'server-off') { setState('server-off'); return; }
        if (result === 'unsupported') { setState('ok'); return; }
        if (result === 'insecure') { setState(isStaffSide ? 'insecure' : 'ok'); return; }
        if (result === 'denied') { setState(isStaffSide ? 'denied' : 'ok'); return; }
        // A silent background repair that failed stays quiet on purpose.
        // Permission is already granted, so the amber card would only
        // reappear on every load with nothing actionable in it (the usual
        // cause is the device's push service being unreachable). The next
        // load retries the registration in the background, and an explicit
        // click below still surfaces the failure for diagnosis.
        setState('ok');
        return;
      }

      // 'default' means no browser decision has been made. Offer a compact,
      // optional prompt; never cover the panel or force a modal.
      if (isStaffSide) setState('prompt');
      else {
        const dismissedAt = Number(readLocal(CUSTOMER_DISMISS_KEY) ?? 0);
        setState(dismissedAt && Date.now() - dismissedAt < CUSTOMER_RETRY_MS ? 'ok' : 'prompt');
      }
    })().catch(() => {
      if (active) setState('ok'); // notification diagnostics must fail open
    });
    return () => { active = false; };
  }, [isStaffSide]);

  const activate = async () => {
    const id = ++attempt.current;
    setBusy(true);
    try {
      const result = await enablePush(true);
      if (id !== attempt.current) return;
      if (result === 'subscribed') {
        setState('ok');
        setGuideOpen(false);
        notify('اعلان‌های این دستگاه فعال شد.', 'success');
        return;
      }
      if (result === 'denied') { setState('denied'); return; }
      if (result === 'server-off') { setState('server-off'); return; }
      if (result === 'unsupported') { setState('ok'); return; }
      if (result === 'insecure') { setState('insecure'); return; }

      // Re-read the real browser state before displaying any warning. A valid
      // existing subscription wins over a transient subscribe/API error.
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const actual = await currentPushState();
        if (id !== attempt.current) return;
        if (actual === 'subscribed' || actual === 'unsupported') { setState('ok'); return; }
      }
      setFailure(result);
      setState(typeof Notification !== 'undefined' && Notification.permission === 'granted' ? 'repair' : 'prompt');
    } catch {
      if (id !== attempt.current) return;
      // No toast: the persistent inline hint is enough, and it doesn't block work.
      setState(typeof Notification !== 'undefined' && Notification.permission === 'granted' ? 'repair' : 'prompt');
    } finally { if (id === attempt.current) setBusy(false); }
  };

  const dismiss = () => {
    attempt.current += 1;
    setBusy(false);
    if (isStaffSide) writeSession(STAFF_DISMISS_KEY, '1');
    else writeLocal(CUSTOMER_DISMISS_KEY, String(Date.now()));
    setGuideOpen(false);
    setState('ok');
  };

  // The browser's permission dialog can finish after the bounded wait, or the
  // user can grant permission in site settings. On return, resume registration
  // without requiring a reload or another permission prompt.
  useEffect(() => {
    if (state !== 'prompt' || busy) return;
    const resume = () => {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') void activate();
    };
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    // Permission can change after the timed-out attempt but before this effect
    // reattaches the listeners. Inspect it once so that event is not lost.
    resume();
    return () => { window.removeEventListener('focus', resume); document.removeEventListener('visibilitychange', resume); };
  }, [state, busy]);

  // The tour can proceed as soon as the non-blocking hint has been decided.
  useEffect(() => {
    const settledNow = state !== 'checking' && !(state === 'denied' && guideOpen);
    if (settledNow) markPushGateSettled();
  }, [state, guideOpen]);

  if (state === 'checking' || state === 'ok') return null;

  const prompt = state === 'prompt';
  const deniedGuide = (
    <Modal open={guideOpen} onClose={() => setGuideOpen(false)} title="راهنمای فعال‌سازی اعلان در مرورگر"
      footer={<Button onClick={() => setGuideOpen(false)}>متوجه شدم</Button>}>
      <div className="space-y-3 text-sm leading-7 text-navy-700">
        <p>مرورگر شما اعلان‌های این سامانه را مسدود کرده است. برای بازکردن آن:</p>
        <ol className="list-decimal space-y-1.5 pr-5">
          <li>کنار نوار نشانی مرورگر، روی آیکون تنظیمات سایت بزنید.</li>
          <li>گزینهٔ «اعلان‌ها» (Notifications) را روی «مجاز» (Allow) بگذارید.</li>
          <li>صفحه را تازه‌سازی کنید و از همین‌جا دوباره تلاش کنید.</li>
        </ol>
      </div>
    </Modal>
  );

  return (
    <>
      {deniedGuide}
      <div className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+5.25rem)] z-[45] sm:inset-x-auto sm:right-4 sm:w-[22rem] sm:bottom-5" role={prompt ? 'status' : 'alert'} aria-label="وضعیت اعلان‌های این دستگاه">
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50/95 p-3 shadow-lg backdrop-blur-md">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-700" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-amber-900">
              {prompt ? 'اعلان‌های این دستگاه هنوز فعال نشده' : state === 'repair' ? 'اتصال اعلان نیاز به ترمیم دارد' : state === 'server-off' ? 'ارسال اعلان در تنظیمات سامانه خاموش است' : state === 'denied' ? 'اعلان در تنظیمات مرورگر مسدود است' : state === 'insecure' ? 'این نشانی امن نیست' : 'اعلان‌های این دستگاه فعال نیست'}
            </p>
            <p className="mt-0.5 text-[11px] leading-5 text-amber-900/80">
              {busy
                ? 'در حال فعال‌سازی؛ اگر مرورگر اجازهٔ اعلان خواست، آن را تأیید کنید.'
                : prompt && failure === 'permission-timeout'
                ? pushFailureMessage(failure)
                : prompt
                ? isStaffSide
                  ? 'برای دریافت اعلان فوری پرونده و پیام، هر زمان خواستید فعال‌سازی را بزنید. می‌توانید هم‌زمان با کار در سامانه ادامه دهید.'
                  : 'اگر مایلید، اعلان تغییر وضعیت پرونده و پاسخ پیام را روی این دستگاه دریافت کنید.'
                : state === 'repair'
                  ? pushFailureMessage(failure)
                  : state === 'server-off'
                  ? 'اجازه و اشتراک این دستگاه بررسی شد، اما ارسال سراسری اعلان در تنظیمات مدیر خاموش است. مدیر سامانه باید آن را فعال کند؛ زدن دوبارهٔ دکمه در این دستگاه مشکل را برطرف نمی‌کند.'
                : state === 'denied'
                    ? 'اجازه از تنظیمات سایت مرورگر بسته شده است. برای راهنمای بازکردن آن بزنید.'
                    : state === 'insecure'
                      ? 'اعلان مرورگر در نشانی‌های بدون HTTPS پشتیبانی نمی‌شود؛ زنگولهٔ داخل سامانه همچنان در دسترس است.'
                      : 'برای دریافت اعلان‌های فوری، اتصال دستگاه را دوباره امتحان کنید.'}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {state === 'denied' ? (
                <Button size="sm" onClick={() => setGuideOpen(true)}>راهنمای فعال‌سازی</Button>
              ) : state !== 'insecure' && state !== 'server-off' ? (
                <Button size="sm" loading={busy} onClick={() => void activate()}>
                  <BellRing className="size-4" /> {prompt ? 'فعال‌سازی' : 'تلاش دوباره'}
                </Button>
              ) : null}
              {prompt && <Button size="sm" variant="ghost" onClick={dismiss}>بعداً</Button>}
              {!prompt && <button type="button" aria-label="بستن یادآوری" className="grid size-8 place-items-center rounded-lg text-amber-800 transition hover:bg-amber-100" onClick={dismiss}><X className="size-4" /></button>}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
