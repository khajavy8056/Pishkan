import type { SeedArticle, SeedCategory } from './types.js';
import { SEED_BLOG_CATEGORIES } from './types.js';
import { PART1A } from './part1a.js';
import { PART1B } from './part1b.js';
import { PART1C } from './part1c.js';
import { PART2A } from './part2a.js';
import { PART2B } from './part2b.js';
import { PART3A } from './part3a.js';
import { PART3B } from './part3b.js';
import { PART4A } from './part4a.js';
import { PART4B } from './part4b.js';
import { PART5A } from './part5a.js';
import { PART5B } from './part5b.js';
import { PART5C } from './part5c.js';
import { PART6A } from './part6a.js';
import { PART6B } from './part6b.js';
import { PART6C } from './part6c.js';

/** دسته‌بندی‌های بلاگ که توسط seed ایجاد می‌شوند. */
export const SEED_CATEGORIES: SeedCategory[] = SEED_BLOG_CATEGORIES;

/**
 * مجموعه مقالات seed؛ پنج مقالهٔ دارای scheduledAt فقط هنگام اجرای seed
 * زمان‌بندی‌شده به‌صورت published با تاریخ آینده درج می‌شوند.
 */
export const SEED_ARTICLES: SeedArticle[] = [
  ...PART1A,
  ...PART1B,
  ...PART1C,
  ...PART2A,
  ...PART2B,
  ...PART3A,
  ...PART3B,
  ...PART4A,
  ...PART4B,
  ...PART5A,
  ...PART5B,
  ...PART5C,
  ...PART6A,
  ...PART6B,
  ...PART6C,
];

export type { SeedArticle, SeedCategory, SeedSource, SeedFaq, SeedSuggestion } from './types.js';
