import { migrate } from '../db/migrate.js';
import { closeDb } from '../db/index.js';
import { seedBlogArticles } from '../modules/blog/seed.js';

/**
 * Seed the researched starter articles, after making sure their blog
 * categories exist and a real staff/admin user is available as the author.
 *
 * Idempotent: existing published/archived posts are never touched; existing
 * drafts are refreshed in place. Default = DRAFTS ONLY — publishing requires
 * the explicit `--publish` flag (human approval).
 *
 * Run: npm run seed:blog [--workspace apps/api] [-- --publish]
 */

const publish = process.argv.includes('--publish');

await migrate({ log: (m) => console.log(`[migrate] ${m}`) });
const result = await seedBlogArticles({ publish, log: (m) => console.log(m) });

if (!publish) {
  console.log('[seed-blog] all articles are DRAFTS — review them in the studio, then publish explicitly.');
} else if (result.published > 0) {
  console.log(`[seed-blog] ${result.published} article(s) are now PUBLISHED.`);
}
await closeDb();
