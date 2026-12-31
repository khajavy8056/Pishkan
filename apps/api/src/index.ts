import fs from 'node:fs';
import net from 'node:net';
import { env, assertProductionSafety } from './env.js';
import { createApp } from './http/app.js';
import { closeDb, getDb } from './db/index.js';
import { migrate } from './db/migrate.js';
import { ensureSettingDefaults } from './modules/settings/service.js';
import { ensureAdmin, upsertRolesOnly, seedCatalog, syncSystemRolePermissions } from './modules/catalog/seed.js';
import { ensureMediaDirs, recoverStuckMedia } from './modules/media/service.js';
import { isLanFirewallLeaseValid, isLanStrictMode, resolveListenHost } from './lib/server-bind.js';
import { safeErrorText } from './lib/safe-log.js';
import { startMetricsCollector, stopMetricsCollector } from './modules/monitoring/metrics.js';
import { evaluateAlerts } from './modules/monitoring/alerts.js';
import { startAlertScheduler, stopAlertScheduler } from './modules/monitoring/scheduler.js';
import { startAssignmentScheduler, stopAssignmentScheduler } from './modules/requests/scheduler.js';
import { startRequestVerificationCodeSweeper, stopRequestVerificationCodeSweeper } from './modules/requests/verification-code.js';
import { startTimedServiceScheduler, stopTimedServiceScheduler } from './modules/catalog/timed-service-scheduler.js';
import { startBackupScheduler, stopBackupScheduler } from './modules/system/scheduler.js';
import { startDeliverySweeper, stopDeliverySweeper } from './modules/notifications/sweeper.js';
import { startGuardScheduler, stopGuardScheduler } from './modules/guard/scheduler.js';
import { startCampaignWorker, stopCampaignWorker } from './modules/sms/campaigns.js';
import { startBroadcastQueueWorker, stopBroadcastQueueWorker } from './modules/notifications/broadcast-queue.js';
import { logEvent, setMinimumLevel, pruneLogsToPolicy } from './modules/logging/service.js';
import { getString } from './modules/settings/service.js';
import { advertiseOnBoot } from './modules/mobile/installed-release.js';
import { closeServerAfterDrain, trackActiveRequests } from './lib/http-drain.js';

function registerProcessHandlers() {
  process.on('unhandledRejection', (reason) => {
    console.error(`[process] unhandled rejection: ${safeErrorText(reason)}`);
    void logEvent({
      level: 'CRITICAL', category: 'server', action: 'process.unhandled_rejection', result: 'failure',
      message: 'Unhandled promise rejection occurred.', errorCode: 'unhandled_rejection',
      details: { error: safeErrorText(reason, 800), stage: 'runtime' },
    }).catch(() => undefined);
  });
  process.on('uncaughtException', (error) => {
    console.error(`[process] uncaught exception: ${safeErrorText(error)}`);
    void logEvent({
      level: 'EMERGENCY', category: 'server', action: 'process.uncaught_exception', result: 'failure',
      message: 'Unhandled process exception occurred; process state may be unreliable.', errorCode: 'uncaught_exception',
      details: { error: safeErrorText(error, 800), stage: 'runtime' },
    }).catch(() => undefined);
    // Give the log a moment to flush to file/journal, then exit.
    setTimeout(() => process.exit(1), 1000).unref();
  });
}

async function bootstrap() {
  registerProcessHandlers();
  const problems = assertProductionSafety();
  if (problems.length) {
    console.error('[boot] unsafe production configuration:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }

  fs.mkdirSync(env.uploadDir, { recursive: true });
  fs.mkdirSync(env.backupDir, { recursive: true });
  ensureMediaDirs();

  await getDb();
  const applied = await migrate({ log: (m) => console.log(`[boot] ${m}`) });
  if (applied.applied.length) console.log(`[boot] applied ${applied.applied.length} migration(s)`);

  // Resume image jobs interrupted by a crash or deploy. Never blocks startup.
  recoverStuckMedia({ log: (m) => console.log(`[boot] ${m}`) })
    .catch((err) => console.error(`[boot] media recovery failed: ${safeErrorText(err)}`));

  await ensureSettingDefaults();
  await upsertRolesOnly();
  const upgradedRoles = await syncSystemRolePermissions();
  if (upgradedRoles) console.log(`[boot] roles: ${upgradedRoles} system role(s) received the wallet/monitoring permission set`);
  await seedCatalog((m) => console.log(`[boot] ${m}`));
  // Ship the researched blog with a completely fresh install — ONLY while not
  // a single article exists (same idempotent idea as the catalogue seed), so a
  // later restart never touches the office's drafts, edits or unpublishes.
  const { seedBlogIfEmpty } = await import('./modules/blog/seed.js');
  await seedBlogIfEmpty({ log: (m) => console.log(`[boot] ${m}`) })
    .then((seeded) => { if (seeded) console.log('[boot] blog: starter articles seeded and published'); })
    .catch((error) => { console.error(`[boot] blog seed failed: ${safeErrorText(error)}`); });
  // Starter banners for the customer app on a completely fresh install
  // (no-op afterwards; the same idempotent pattern as the catalogue seed).
  const { seedDefaultBanners, upgradeStarterBanners } = await import('./modules/mobile/service.js');
  await seedDefaultBanners((m) => console.log(`[boot] ${m}`)).catch((error) => {
    console.error(`[boot] starter banners failed: ${safeErrorText(error)}`);
  });
  // An install seeded before the five-slide set keeps its first-generation
  // cards until this runs once. Idempotent, and it only rewrites cards the
  // office has never edited.
  await upgradeStarterBanners((m) => console.log(`[boot] ${m}`)).catch((error) => {
    console.error(`[boot] starter banner upgrade failed: ${safeErrorText(error)}`);
  });
  // Requirements seeded before they carried a `documentType` cannot be matched
  // to anything in the customer's archive, so «ذخیره مدارک» looks like it did
  // nothing and every new request asks for the same national card again. This
  // files the types the titles already imply. Idempotent; it never overwrites a
  // type the office set by hand.
  // Customers who signed up before the «نام و نام خانوادگی» field was split into
  // the profile's two name columns were asked for their family name again on
  // their first visit to the profile. Fill the columns once, at boot, so the
  // stored record matches what they already told us.
  const { backfillProfileNames } = await import('./modules/profiles/service.js');
  await backfillProfileNames((m) => console.log(`[boot] ${m}`)).catch((error) => {
    console.warn('[boot] profile name backfill skipped:', safeErrorText(error));
  });

  const { backfillServiceDocumentTypes, backfillServiceSeo, backfillServiceGuide } = await import('./modules/catalog/service.js');
  await backfillServiceDocumentTypes((m) => console.log(`[boot] ${m}`)).catch((error) => {
    console.error(`[boot] document type backfill failed: ${safeErrorText(error)}`);
  });
  // Rows seeded before the authored SEO blocks (catalog/seo/) existed carry an
  // empty or legacy inline block; this copies the authored metadata in once,
  // leaving anything the office already edited untouched.
  await backfillServiceSeo((m) => console.log(`[boot] ${m}`)).catch((error) => {
    console.error(`[boot] service SEO backfill failed: ${safeErrorText(error)}`);
  });
  // Services seeded before the guide column existed get the derived guide
  // once; any guide the office has authored is left exactly as it is.
  await backfillServiceGuide((m) => console.log(`[boot] ${m}`)).catch((error) => {
    console.error(`[boot] service guide backfill failed: ${safeErrorText(error)}`);
  });
  // The New Year campaign: clamp the code to seven days, schedule the app banner
  // for exactly that window, and announce it once. Idempotent, and the only step
  // that changes anything the customer's phone reads from the server — no app
  // update involved. See modules/promo/new-year-campaign.ts.
  // Fire-and-forget on purpose: the campaign is a nicety, and the fan-out can
  // take a while on a large customer list — the API must start serving first.
  void import('./modules/promo/new-year-campaign.js')
    .then(({ ensureNewYearCampaign }) => ensureNewYearCampaign())
    .then((report) => {
      if (!report.applied && report.reason !== 'ok') return;
      console.log(`[boot] new-year campaign: ${report.reason}` +
        (report.window ? ` window=${report.window.startsAt}..${report.window.expiresAt}` : '') +
        (report.banner ? ` banner=${report.banner}` : '') +
        (report.announced ? ` announced=${report.announced}` : ''));
    })
    .catch((error) => console.error(`[boot] new-year campaign failed: ${safeErrorText(error)}`));

  setMinimumLevel(await getString('monitoring.log_level').catch(() => 'INFO'));

  if (env.bootstrapAdmin.username && env.bootstrapAdmin.password) {
    await ensureAdmin(
      {
        username: env.bootstrapAdmin.username,
        password: env.bootstrapAdmin.password,
        fullName: env.bootstrapAdmin.fullName,
        mobile: env.bootstrapAdmin.mobile,
      },
      (m) => console.log(`[boot] ${m}`),
    );
  }

  const app = await createApp();
  void logEvent({
    level: 'INFO', category: 'server', action: 'server.boot.ready', result: 'success',
    message: 'API service is ready to accept requests after startup.',
    details: { stage: 'boot', version: env.version, nodeEnv: env.nodeEnv, dbDriver: env.dbDriver },
  }).catch(() => undefined);
  // Simple LAN mode (default): an explicit installer opt-in
  // (HOST=0.0.0.0 + LAN_ACCESS=true) is enough to serve the office Wi-Fi; the
  // firewall rule is best-effort and must never stop the service. Strict mode
  // (PISHKAN_LAN_STRICT=true) keeps the original fail-closed behaviour where
  // the launcher must continuously refresh a verified firewall lease.
  const lanStrict = isLanStrictMode();
  const lanAccessRequested = process.platform === 'win32'
    && env.host.trim().toLowerCase() === '0.0.0.0'
    && process.env.LAN_ACCESS?.trim().toLowerCase() === 'true';
  const firewallLeaseFile = process.env.PISHKAN_LAN_FIREWALL_STATUS_FILE;
  const firewallLeaseToken = process.env.PISHKAN_LAN_FIREWALL_TOKEN;
  const firewallLeasePort = Number(process.env.PISHKAN_LAN_FIREWALL_PORT ?? env.port);
  const firewallLeaseValid = () => firewallLeasePort === env.port && isLanFirewallLeaseValid(
    firewallLeaseFile, firewallLeaseToken, firewallLeasePort,
  );
  const listenHost = resolveListenHost(env.host);
  if (lanStrict && lanAccessRequested && (listenHost !== '0.0.0.0' || !firewallLeaseValid())) {
    throw new Error('Strict LAN mode: the Windows firewall verification lease is missing, expired, or invalid.');
  }
  if (listenHost !== env.host) {
    console.warn('[boot] Windows safety: binding to loopback because LAN opt-in was not fully present.');
  } else if (!lanStrict && lanAccessRequested && listenHost === '0.0.0.0') {
    console.log('[boot] LAN simple mode: serving the local network on 0.0.0.0 (sign-in required; firewall rule is best-effort).');
  }
  // Monitoring runs in-process: one metric sample per interval plus the alert
  // evaluator. Both are unref'd so they never keep a test process alive.
  await startMetricsCollector().catch((error) => {
    console.error(`[boot] metrics collector failed: ${safeErrorText(error)}`);
  });
  startAlertScheduler();
  startAssignmentScheduler();
  startBackupScheduler();
  startRequestVerificationCodeSweeper();
  startTimedServiceScheduler();
  // Re-sends notices that never reached a device, and escalates the urgent ones to
  // SMS. Safe to leave running: with nothing unconfirmed it is one indexed query a minute.
  startDeliverySweeper();
  // Takh Pishkhan Guard: periodic integrity/uploads scans, dependency audit,
  // retention. Cheap when nothing is due (a settings read + timestamp check).
  startGuardScheduler();
  startCampaignWorker();
  await startBroadcastQueueWorker();
  // Messenger outbox drain (best-effort retry for failed bot notifications).
  try {
    const { drainMessengerOutbox } = await import('./modules/messages/messengers/service.js');
    const messengerOutboxTimer = setInterval(() => {
      void drainMessengerOutbox().catch(() => undefined);
    }, 60_000);
    messengerOutboxTimer.unref?.();
    setTimeout(() => { void drainMessengerOutbox().catch(() => undefined); }, 30_000).unref?.();
  } catch {
    console.warn('[boot] messenger outbox worker not started');
  }
  await evaluateAlerts({ notify: true }).catch((error) => {
    console.error(`[boot] alert evaluation failed: ${safeErrorText(error)}`);
  });

  // Log retention policy (7 days): prune DB logs and daily file archives.
  const logPruneTimer = setInterval(() => {
    void pruneLogsToPolicy().then((r) => {
      if (r.dbRemoved > 0 || r.filesRemoved.length > 0 || r.fileErrors.length > 0) {
        void logEvent({
          level: r.fileErrors.length > 0 ? 'WARNING' : 'INFO',
          category: 'background', action: 'log.retention.prune',
          result: r.fileErrors.length > 0 ? 'partial' : 'success',
          message: 'Automatic old-log cleanup completed.',
          details: { stage: 'scheduler', dbRemoved: r.dbRemoved, filesRemoved: r.filesRemoved.length, fileErrors: r.fileErrors.length },
        });
      }
    }).catch((error) => {
      void logEvent({
        level: 'WARNING', category: 'background', action: 'log.retention.prune', result: 'failure',
        message: 'Automatic log cleanup failed.', errorCode: 'log_prune_failed',
        details: { stage: 'scheduler', error: safeErrorText(error) },
      });
    });
  }, 6 * 60 * 60_000);
  logPruneTimer.unref?.();
  setTimeout(() => { void pruneLogsToPolicy().catch(() => undefined); }, 60_000).unref?.();

  const server = app.listen(env.port, listenHost, () => {
    console.log(`[boot] Pishkan API ${env.version} listening on http://${listenHost}:${env.port} (${env.nodeEnv}, db=${env.dbDriver})`);
    // The APK on disk is the only thing a phone can actually download, so it —
    // not a number typed into a form — decides the advertised version. Doing it
    // here means the panel is already correct the first time an operator opens it
    // after a deploy, instead of a release quietly sitting unused.
    void advertiseOnBoot({
      info: (message) => console.log(`[boot] ${message}`),
      warn: (message) => console.warn(`[boot] ${message}`),
    });
    void logEvent({
      level: 'NOTICE', category: 'server', action: 'server.listen', result: 'success',
      message: `API is listening on ${listenHost}:${env.port}.`,
      details: { stage: 'boot', host: listenHost, port: env.port, version: env.version },
    }).catch(() => undefined);
  });
  const requestDrain = trackActiveRequests(server);
  server.on('error', (error) => {
    // e.g. EADDRINUSE from a leftover process: land a clear line in the error
    // log (which the Windows manager now surfaces) instead of a bare stack.
    console.error(`[boot] server error: ${safeErrorText(error)}`);
    void logEvent({
      level: 'EMERGENCY', category: 'server', action: 'server.listen.error', result: 'failure',
      message: 'Failed to start HTTP listener.', errorCode: 'listen_error',
      details: { stage: 'boot', error: safeErrorText(error, 800), host: listenHost, port: env.port },
    }).catch(() => undefined);
    setTimeout(() => process.exit(1), 500).unref();
  });

  let shuttingDown = false;
  let leaseTimer: NodeJS.Timeout | null = null;
  const shutdown = (signal: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (leaseTimer) clearInterval(leaseTimer);
    clearInterval(logPruneTimer);
    stopMetricsCollector();
    stopAlertScheduler();
    stopAssignmentScheduler();
    stopBackupScheduler();
    stopDeliverySweeper();
    stopRequestVerificationCodeSweeper();
    stopTimedServiceScheduler();
    stopGuardScheduler();
    stopCampaignWorker();
    stopBroadcastQueueWorker();
    void logEvent({
      level: 'NOTICE', category: 'server', action: 'server.shutdown', result: 'success',
      message: `Service is shutting down (${signal}).`,
      details: { stage: 'shutdown', signal, exitCode },
    }).catch(() => undefined);
    // Notification streams are durable/replayable; end them politely so clients
    // reconnect to the new process and the HTTP request count can reach zero.
    void import('./modules/notifications/delivery.js').then(({ liveHub }) => liveHub.closeAll()).catch(() => undefined);
    console.log(`[shutdown] received ${signal}; waiting for ${requestDrain.count} active HTTP request(s)`);
    // Stop accepting new connections, then wait for every in-flight response.
    // If the listener cannot confirm a complete drain, keep the database open
    // and leave this process alive for operator intervention rather than
    // sacrificing a request that may still be writing durable work.
    void closeServerAfterDrain(server, requestDrain).then(async () => {
      console.log('[shutdown] active HTTP requests drained; closing the database');
      try {
        await closeDb();
        console.log('[shutdown] database closed; waiting for the process to become idle');
      } catch (error) {
        console.error(`[shutdown] database close failed; process remains alive: ${safeErrorText(error)}`);
        void logEvent({
          level: 'EMERGENCY', category: 'server', action: 'server.shutdown.database_close_failed', result: 'failure',
          message: 'The database could not be confirmed closed after the HTTP drain.',
          errorCode: 'database_close_failed', details: { stage: 'shutdown', signal, error: safeErrorText(error, 800) },
        }).catch(() => undefined);
      }
    }).catch((error) => {
      console.error(`[shutdown] could not confirm a safe HTTP drain; waiting for operator intervention: ${safeErrorText(error)}`);
      void logEvent({
        level: 'EMERGENCY', category: 'server', action: 'server.shutdown.drain_failed', result: 'failure',
        message: 'The HTTP server did not confirm a safe drain; the process remains alive for operator intervention.',
        errorCode: 'http_drain_unconfirmed', details: { stage: 'shutdown', signal, error: safeErrorText(error, 800) },
      }).catch(() => undefined);
    });
  };

  // Strict mode only: PowerShell/Windows Firewall inspection remains in the
  // Windows launcher. The cross-platform API trusts its short-lived lease and
  // closes the listener if that independent watchdog stops refreshing it. In
  // the default simple mode nothing here can shut the office service down.
  if (lanStrict && lanAccessRequested && listenHost === '0.0.0.0') {
    leaseTimer = setInterval(() => {
      if (firewallLeaseValid() || shuttingDown) return;
      console.error('[boot] Windows safety: firewall lease expired; closing the LAN listener.');
      shutdown('firewall-lease', 1);
    }, 1_000);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  /**
   * Optional local control channel (`PISHKAN_CONTROL_PIPE`).
   *
   * Windows cannot deliver SIGTERM to a detached child process, so the local
   * launcher opens a pipe (a named pipe on Windows, a unix socket elsewhere),
   * connects to it and sends "shutdown". The server answers "bye" and runs the
   * exact same graceful shutdown as SIGTERM: stop accepting requests, close the
   * database, exit 0.
   *
   * The channel is off unless the variable is set, only accepts the words
   * "shutdown" and "ping", and never exposes data.
   */
  const controlPipe = process.env.PISHKAN_CONTROL_PIPE;
  if (controlPipe) {
    const control = net.createServer((socket) => {
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        for (const line of chunk.split('\n')) {
          const command = line.trim();
          if (command === 'shutdown') {
            socket.end('bye\n');
            shutdown('control-pipe');
          } else if (command === 'ping') {
            socket.write('pong\n');
          }
        }
      });
      socket.on('error', () => undefined);
    });
    control.on('error', (error: NodeJS.ErrnoException) => {
      console.error(`[boot] control pipe failed: ${safeErrorText(error)}`);
    });
    if (process.platform !== 'win32' && fs.existsSync(controlPipe)) {
      // A stale unix socket from a crashed process would block listen().
      try { fs.unlinkSync(controlPipe); } catch { /* ignore */ }
    }
    control.listen(controlPipe, () => console.log('[boot] control pipe ready'));
    control.unref();
  }
}

bootstrap().catch((err) => {
  console.error(`[boot] fatal: ${safeErrorText(err)}`);
  void logEvent({
    level: 'EMERGENCY', category: 'server', action: 'server.boot.fatal', result: 'failure',
    message: 'Service startup failed with a critical error.', errorCode: 'boot_fatal',
    details: { stage: 'boot', error: safeErrorText(err, 800) },
  }).catch(() => undefined);
  setTimeout(() => process.exit(1), 500).unref();
});
