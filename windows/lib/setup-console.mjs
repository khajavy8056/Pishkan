#!/usr/bin/env node
/**
 * Pishkan — console installer (fallback for the graphical installer).
 *
 *   node windows/lib/setup-console.mjs [--root <path>] [--port 3000]
 *
 * Used when the WinForms window cannot start (locked-down PowerShell, Server
 * Core, remote session without GUI) and by the automated tests, which pipe the
 * answers in. It collects the same information as the GUI and then runs the very
 * same engine (windows/lib/installer.mjs) with the same guarantees.
 *
 * Password input: when the terminal supports raw mode the password is read
 * without echo; otherwise the prompt says so explicitly.
 */
import { createInterface } from 'node:readline';
import { bi } from './i18n.mjs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DEFAULT_PORT, DEFAULT_ROOT, compareVersions, envFilePath, MIN_NODE_VERSION, parseArgs } from './common.mjs';
import { readEnvFile } from './envfile.mjs';

const args = parseArgs();
const ROOT = path.resolve(args.get('root', DEFAULT_ROOT));

/**
 * One line queue for the whole session: a readline interface per question loses
 * buffered input when stdin is a pipe (the automated test does exactly that).
 */
const lines = createInterface({ input: process.stdin, terminal: false });
const pendingLines = [];
const lineWaiters = [];
lines.on('line', (line) => {
  if (lineWaiters.length) lineWaiters.shift()(line);
  else pendingLines.push(line);
});

function nextLine() {
  if (pendingLines.length) return Promise.resolve(pendingLines.shift());
  return new Promise((resolve) => lineWaiters.push(resolve));
}

async function ask(question, fallback = '') {
  process.stdout.write(question);
  const answer = (await nextLine()).trim();
  return answer || fallback;
}

async function askHidden(question) {
  if (!process.stdin.isTTY) {
    process.stdout.write(bi(`${question}(ورودی متنی است و نمایش داده می‌شود) `, `${question}(input is visible text) `));
    return (await nextLine()).trim();
  }
  return new Promise((resolve) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (char) => {
      if (char === '\r' || char === '\n') {
        stdin.removeListener('data', onData);
        stdin.setRawMode(false);
        stdin.pause();
        process.stdout.write('\n');
        resolve(value);
        return;
      }
      if (char === '\u0003') {
        process.stdout.write('\n');
        process.exit(130);
      }
      if (char === '\u007f' || char === '\b') {
        if (value.length) {
          value = value.slice(0, -1);
          process.stdout.write('\b \b');
        }
        return;
      }
      value += char;
      process.stdout.write('*');
    };
    stdin.on('data', onData);
  });
}

function validate(username, password, confirm) {
  if (!/^[a-zA-Z0-9._-]{3,60}$/.test(username)) return bi('نام کاربری باید ۳ تا ۶۰ کاراکتر و شامل حروف انگلیسی، رقم، نقطه، زیرخط یا خط تیره باشد.', "The username must be 3 to 60 characters and may contain English letters, digits, dots, underscores or hyphens.");
  if (password.length < 10) return bi('رمز عبور باید حداقل ۱۰ کاراکتر باشد.', "The password must be at least 10 characters.");
  if (!/[A-Za-z\u0600-\u06FF]/.test(password) || !/\d/.test(password)) return bi('رمز عبور باید ترکیبی از حرف و رقم باشد.', "The password must combine letters and digits.");
  if (password !== confirm) return bi('رمز عبور و تکرار آن یکسان نیستند.', "The password and its confirmation do not match.");
  return '';
}

async function main() {
  process.stdout.write(bi('\n=== نصب Pishkan روی ویندوز (حالت متنی) ===\n', "\n=== Pishkan on Windows (text mode) ===\n"));
  process.stdout.write(bi(`نسخه Node.js: ${process.versions.node}\n`, `Node.js version: ${process.versions.node}\n`));
  if (compareVersions(process.versions.node, MIN_NODE_VERSION) < 0) {
    process.stdout.write(bi(`Node.js باید ${MIN_NODE_VERSION} یا جدیدتر باشد.\n`, `Node.js must be ${MIN_NODE_VERSION} or newer.\n`));
    process.exit(1);
  }

  const root = path.resolve(await ask(bi(`مسیر نصب [${ROOT}]: `, `Install path [${ROOT}]: `), ROOT));
  const existingEnv = readEnvFile(envFilePath(root));
  const defaultPort = Number(existingEnv.PORT) || DEFAULT_PORT;
  const portAnswer = await ask(bi(`پورت برنامه [${defaultPort}]: `, `App port [${defaultPort}]: `), String(defaultPort));
  const port = Number.parseInt(portAnswer, 10) || defaultPort;
  const existingLan = String(existingEnv.LAN_ACCESS ?? '').toLowerCase() === 'true';
  const lanPrompt = existingLan
    ? bi('دسترسی گوشی در Wi‑Fi خصوصی را فعال نگه دارید؟ (Y/n؛ نیازمند Administrator): ', "Keep phone access on private Wi‑Fi enabled? (Y/n; needs Administrator): ")
    : bi('دسترسی گوشی در Wi‑Fi خصوصی را فعال می‌کنید؟ (y/N؛ نیازمند Administrator): ', "Enable phone access on private Wi‑Fi? (y/N; needs Administrator): ");
  const lanAnswer = await ask(lanPrompt, existingLan ? 'y' : 'n');
  const lanAccess = /^(y|yes|بله|ب)$/i.test(lanAnswer);

  // Public link. Default off: it needs a Microsoft account and it is the one
  // step that leaves the machine, so it must never be a silent default.
  const existingTunnel = String(existingEnv.TUNNEL_ENABLED ?? '').toLowerCase() === 'true';
  process.stdout.write(bi('\nلینک عمومی برای نمایش (از اینترنت، برای کارفرما): ابزار رسمی مایکروسافت، نیازمند ورود با حساب مایکروسافت یا گیت‌هاب.\n', "Public link for demos (from the internet, for the client): Microsoft’s official tool, requires signing in with a Microsoft or GitHub account.\n"));
  const tunnelAnswer = await ask(
    existingTunnel ? bi('لینک عمومی فعال بماند؟ (Y/n): ', "Keep the public link enabled? (Y/n): ") : bi('لینک عمومی فعال شود؟ (y/N): ', "Enable the public link? (y/N): "),
    existingTunnel ? 'y' : 'n',
  );
  const tunnel = /^(y|yes|بله|ب)$/i.test(tunnelAnswer);

  let admin = null;
  for (;;) {
    const fullName = await ask(bi('نام و نام خانوادگی مدیر کل [مدیر کل محلی]: ', "Super-admin full name (default: مدیر کل محلی): "), 'مدیر کل محلی');
    const username = await ask(bi('نام کاربری مدیر کل [admin]: ', "Super-admin username [admin]: "), 'admin');
    const password = await askHidden(bi('رمز عبور مدیر کل (حداقل ۱۰ کاراکتر، حرف و رقم): ', "Super-admin password (at least 10 characters, letters and digits): "));
    const confirm = await askHidden(bi('تکرار رمز عبور: ', "Repeat the password: "));
    const problem = validate(username, password, confirm);
    if (problem) {
      process.stdout.write(`✗ ${problem}\n\n`);
      continue;
    }
    admin = { fullName, username, password };
    break;
  }

  process.stdout.write(bi('\nشروع نصب…\n', "\nStarting the install…\n"));
  const child = spawn(process.execPath, [
    path.join(path.dirname(new URL(import.meta.url).pathname), 'installer.mjs'),
    '--root', root, '--json-lines', '--job-stdin',
  ], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] });

  child.stdin.end(`${JSON.stringify({ port, admin, lanAccess, tunnel, cleanInstall })}\n`);

  let lastKey = '';
  let ok = false;
  const reader = createInterface({ input: child.stdout });
  for await (const line of reader) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      process.stdout.write(`${line}\n`);
      continue;
    }
    if (event.type === 'step') {
      const key = `${event.id}:${event.status}:${event.message}`;
      if (key === lastKey) continue;
      lastKey = key;
      const mark = event.status === 'ok' ? '✓' : event.status === 'fail' ? '✗' : event.status === 'skip' ? '–' : '…';
      process.stdout.write(`  [${String(event.progress).padStart(3)}%] ${mark} ${event.title}${event.message ? ` — ${event.message}` : ''}\n`);
    } else if (event.type === 'log') {
      process.stdout.write(`         ${event.message}\n`);
    } else if (event.type === 'retry') {
      process.stdout.write(bi(`         تلاش دوباره ${event.attempt}/${event.attempts}…\n`, `Retrying ${event.attempt}/${event.attempts}…\n`));
    } else if (event.type === 'result') {
      ok = Boolean(event.ok);
      if (event.ok) {
        process.stdout.write(bi(`\nنصب کامل شد. آدرس همین رایانه: ${event.report.url}\nورود مدیر و کارکنان: ${event.report.adminLoginUrl ?? `${event.report.url}/login-admin`}\n`, `\nInstall complete. This PC’s address: ${event.report.url}\nAdmin and staff sign-in: ${event.report.adminLoginUrl ?? `${event.report.url}/login-admin`}\n`));
        if (event.report.tunnel?.publicUrl) {
          // The one line the operator is looking for; keep it visually apart
          // from the local addresses so it is not pasted by mistake.
          process.stdout.write(`\n────────────────────────────────────────\n`);
          process.stdout.write(bi(`لینک عمومی (برای کارفرما — از هر جایی باز می‌شود):\n${event.report.tunnel.publicUrl}\n`, `Public link (for the client — opens from anywhere):\n${event.report.tunnel.publicUrl}\n`));
          process.stdout.write(bi(`(نمایش/آزمون؛ بار اول ممکن است صفحهٔ هشدار مایکروسافت ظاهر شود)\n`, `(Demo/test; Microsoft’s warning page may appear the first time)\n`));
          process.stdout.write(`────────────────────────────────────────\n`);
        } else if (tunnel) {
          process.stdout.write(bi('لینک عمومی ساخته نشد؛ نصب سالم است. از Pishkan Manager دکمهٔ «لینک عمومی / تونل» را بزنید.\n', "The public link was not created; the install is healthy. Press “Public link / tunnel” in Pishkan Manager.\n"));
        }
        if (event.report.lanAccess) {
          const urls = event.report.mobileUrls ?? [];
          process.stdout.write(urls.length
            ? bi(`آدرس‌های Wi‑Fi خصوصی: ${urls.join('، ')}\n`, `Private Wi‑Fi addresses: ${urls.join(', ')}\n`)
            : bi('LAN فعال است؛ برای دیدن آدرس به Wi‑Fi خصوصی وصل شوید و Pishkan Manager را تازه‌سازی کنید.\n', "LAN is enabled; connect to the private Wi‑Fi to see the address and refresh Pishkan Manager.\n"));
        } else process.stdout.write(bi('دسترسی LAN خاموش است (loopback-only).\n', "LAN access is off (loopback-only).\n"));
        process.stdout.write(bi(`گزارش نصب: ${path.join(root, '.data', 'install-report.json')}\n`, `Install report: ${path.join(root, '.data', 'install-report.json')}\n`));
      } else {
        process.stdout.write(bi(`\nنصب ناموفق بود: ${event.error?.message ?? ''}\n`, `\nInstall failed: ${event.error?.message ?? ''}\n`));
        process.stdout.write(bi(`گزارش خطا: ${path.join(root, '.data', 'install-error.json')}\n`, `Error report: ${path.join(root, '.data', 'install-error.json')}\n`));
      }
    }
  }
  const code = await new Promise((resolve) => child.on('close', resolve));
  process.exit(ok && code === 0 ? 0 : 1);
}

main().catch((error) => {
  process.stderr.write(bi(`خطای نصب‌کننده: ${error?.message ?? error}\n`, `Installer error: ${error?.message ?? error}\n`));
  process.exit(2);
});
