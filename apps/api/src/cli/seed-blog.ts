import { migrate } from '../db/migrate.js';
import { closeDb } from '../db/index.js';
import { safeErrorText } from '../lib/safe-log.js';
import { seedBlogArticles, seedBlogIfEmpty } from '../modules/blog/seed.js';

/**
 * Seed the researched starter articles, after making sure their blog
 * categories exist and a real staff/admin user is available as the author.
 *
 * Idempotent: existing published/archived posts are never touched; existing
 * drafts are refreshed in place. Default = DRAFTS ONLY — publishing requires
 * the explicit `--publish` flag (human approval). `--if-empty` is reserved for
 * deploy/bootstrap: publish the starter set only when there are zero posts;
 * existing drafts (including admin-unpublished posts) are never republished.
 *
 * Run: npm run seed:blog [--workspace apps/api] [-- --publish]
 * Deploy: node dist/cli/seed-blog.js --if-empty
 */

const args = process.argv.slice(2);
const publish = args.includes('--publish');
const ifEmpty = args.includes('--if-empty');
const log = (message: string) => console.log(message);

try {
  await migrate({ log: (m) => console.log(`[migrate] ${m}`) });
  if (ifEmpty) {
    const seeded = await seedBlogIfEmpty({ log });
    if (seeded) console.log('[seed-blog] fresh blog initialized and starter articles published.');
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
