/**
 * Shape of the 29 researched seed articles (mission: professional blog).
 * Everything here maps onto the 094 content model; ordinary seeds stay drafts
 * by default, while explicitly scheduled articles carry a future UTC timestamp.
 */

export interface SeedSource { title: string; url: string }
export interface SeedFaq { q: string; a: string }
export interface SeedSuggestion {
  proposedTitle: string;
  mainKeyword: string;
  anchorText: string;
  location: string;
  reason: string;
  priority: 'high' | 'medium' | 'low';
  status: 'suggested' | 'planned' | 'produced' | 'linked';
}

export interface SeedArticle {
  slug: string;
  title: string;
  subtitle: string;
  excerpt: string;
  /** blog category slug — created by the runner if missing */
  categorySlug: string;
  categoryTitle: string;
  categoryIcon: string;
  categoryColor: string;
  /** Primary search intent. Related phrases are stored in `tags`. */
  mainKeyword: string;
  tags: string[];
  coverUrl: string;
  coverAlt: string;
  content: string;
  sources: SeedSource[];
  /** fact-check date (ISO, YYYY-MM-DD) */
  reviewDate: string;
  /** Optional future publish time as an ISO-8601 UTC timestamp. */
  scheduledAt?: string;
  faq: SeedFaq[];
  tips: string[];
  cta: { serviceSlug: string; title: string; body: string; buttonText: string };
  seoTitle: string;
  seoDescription: string;
  writerNotes: string;
  linkSuggestions: SeedSuggestion[];
}

export interface SeedCategory {
  slug: string;
  title: string;
  description: string;
  icon: string;
  color: string;
}

/** The ten blog categories used by the 29 seed articles. */
export const SEED_BLOG_CATEGORIES: SeedCategory[] = [
  { slug: 'insurance-social', title: 'بیمه و تأمین اجتماعی', description: 'سوابق، اعتراض، بیمه بیکاری و بیمه سلامت؛ راهنمای خدمات سازمان‌های بیمه‌گر', icon: 'shield-plus', color: '#1d4ed8' },
  { slug: 'tax-companies', title: 'مالیات و امور شرکت‌ها', description: 'ثبت شرکت، کد اقتصادی، اظهارنامه و تبصره ماده ۱۰۰', icon: 'calculator', color: '#7c3aed' },
  { slug: 'vehicle-transport', title: 'خودرو و حمل‌ونقل', description: 'خلافی، تعویض پلاک و خدمات پلیس راهور', icon: 'car-front', color: '#b45309' },
  { slug: 'banking-loans', title: 'بانکی و وام', description: 'وام ازدواج، فرزندآوری، رتبه اعتباری و اوراق بهادار', icon: 'landmark', color: '#1e40af' },
  { slug: 'exams-jobs', title: 'استخدام و آزمون‌ها', description: 'کنکور، آزمون‌های استخدامی و کارت ورود به جلسه', icon: 'graduation-cap', color: '#0369a1' },
  { slug: 'judicial-admin', title: 'قضایی و اداری', description: 'ثبت‌نام ثنا، گواهی سوء پیشینه و خدمات قضایی', icon: 'scale', color: '#334155' },
  { slug: 'welfare-subsidy', title: 'یارانه و حمایت اجتماعی', description: 'کالابرگ الکترونیکی، دهک‌بندی و اعتراض به یارانه', icon: 'hand-coins', color: '#0e7490' },
  { slug: 'gold-jewelry', title: 'طلا و جواهرات', description: 'طلای آبشده، خرید و فروش امن و راهنمای سرمایه‌گذاری', icon: 'gem', color: '#b45309' },
  { slug: 'licenses-guilds', title: 'مجوزها و اصناف', description: 'پروانه کسب، تمدید و درگاه ملی مجوزها', icon: 'store', color: '#c2410c' },
  { slug: 'housing-land', title: 'مسکن و اجاره', description: 'راهنمای اجاره‌نامه، سامانه‌های مسکن و تسهیلات مستأجران', icon: 'house', color: '#0f766e' },
];
