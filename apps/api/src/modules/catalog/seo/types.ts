/**
 * SEO metadata authored for every catalogue service.
 *
 * Each service gets a researched Persian title, description, focus keyword,
 * supporting keywords, an H1, an answer-engine summary and real FAQs. The
 * blocks live in one file per category so reviewing a single domain does not
 * require scrolling through 190 unrelated entries.
 */
export interface SeedServiceSeo {
  metaTitle?: string;
  metaDescription?: string;
  keywords?: string[];
  focusKeyword?: string;
  h1Title?: string;
  aiSummary?: string;
  faq?: { question: string; answer: string }[];
}

export type ServiceSeoMap = Record<string, SeedServiceSeo>;
