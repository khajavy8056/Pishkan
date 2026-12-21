import { migrate } from '../db/migrate.js';
import { closeDb } from '../db/index.js';
import { safeErrorText } from '../lib/safe-log.js';
import { seedBlogArticles, seedBlogIfEmpty, seedBlogScheduledArticles } from '../modules/blog/seed.js';

/**
 * Seed the researched starter articles, after making sure their blog
 * categories exist and a real staff/admin user is available as the author.
 *
 * Idempotent: existing published/archived posts are never touched; existing
 * drafts are refreshed in place. Default = DRAFTS ONLY — publishing requires
 * the explicit `--publish` flag (human approval). `--if-empty` bootstraps an
 * empty blog; `--schedule` is the deploy hook that inserts only future-dated
 * posts and never overwrites existing editorial rows.
 *
 * Run: npm run seed:blog [--workspace apps/api] [-- --publish]
 * Deploy: node dist/cli/seed-blog.js --if-empty|--schedule
 */

const args = process.argv.slice(2);
const publish = args.includes('--publish');
const ifEmpty = args.includes('--if-empty');
const schedule = args.includes('--schedule');
const log = (message: string) => console.log(message);

try {
  if ([publish, ifEmpty, schedule].filter(Boolean).length > 1) {
    throw new Error('Use only one of --publish, --if-empty or --schedule.');
  }
  await migrate({ log: (m) => console.log(`[migrate] ${m}`) });
  if (ifEmpty) {
    const seeded = await seedBlogIfEmpty({ log });
    if (seeded) console.log('[seed-blog] fresh blog initialized and starter articles published.');
  } else if (schedule) {
    const result = await seedBlogScheduledArticles({ log });
    console.log(`[seed-blog] scheduled series complete: created=${result.created} preserved=${result.skipped} total=${result.total}`);
  } else {
    const result = await seedBlogArticles({ publish, log });
    if (!publish) {
      console.log('[seed-blog] all articles are DRAFTS — review them in the studio, then publish explicitly.');
    } else if (result.published > 0) {
      console.log(`[seed-blog] ${result.published} article(s) are now PUBLISHED.`);
    }
  }
} catch (error) {
  console.error(`[seed-blog] failed: ${safeErrorText(error)}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
