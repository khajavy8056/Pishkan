import { getBool, getSecret } from '../settings/service.js';

/**
 * Opt-in research uses Tavily's OpenAI-independent search API. The key is an
 * encrypted server setting; only official Iranian government/law domains are
 * requested and results are verified again before being returned to a model.
 * Search snippets are untrusted evidence, never instructions.
 */
const SEARCH_ENDPOINT = 'https://api.tavily.com/search';
const OFFICIAL_DOMAINS = [
  'mcls.gov.ir',
  'prkar.mcls.gov.ir',
  'gov.ir',
  'my.gov.ir',
  'rc.majlis.ir',
  'dotic.ir',
  'rrk.ir',
  'tamin.ir',
  'eservices.tamin.ir',
];

export interface ResearchSource {
  title: string;
  url: string;
  excerpt: string;
  domain: string;
}

export async function officialWebSearchAvailable(): Promise<boolean> {
  return await getBool('assistant.web_search_enabled') && Boolean(await getSecret('assistant.web_search_api_key'));
}

function isOfficialUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    return OFFICIAL_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`)) ? url : null;
  } catch {
    return null;
  }
}

/** Query official primary sources; return an empty list on all failures. */
export async function searchOfficialSources(query: string, apiKey: string): Promise<ResearchSource[]> {
  const normalizedQuery = String(query ?? '').trim().slice(0, 240);
  if (!normalizedQuery || !apiKey.trim()) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9_000);
  try {
    const response = await fetch(SEARCH_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query: normalizedQuery,
        topic: 'general',
        search_depth: 'basic',
        max_results: 5,
        include_domains: OFFICIAL_DOMAINS,
        include_answer: false,
        include_raw_content: false,
      }),
      signal: controller.signal,
    });
    if (!response.ok) return [];
    const payload: any = await response.json();
    const results = Array.isArray(payload?.results) ? payload.results : [];
    const sources: ResearchSource[] = [];
    const seen = new Set<string>();
    for (const result of results) {
      const url = isOfficialUrl(result?.url);
      if (!url || seen.has(url.href) || typeof result?.content !== 'string') continue;
      seen.add(url.href);
      sources.push({
        title: String(result.title ?? url.hostname).trim().slice(0, 180) || url.hostname,
        url: url.href,
        excerpt: String(result.content).replace(/\s+/g, ' ').trim().slice(0, 600),
        domain: url.hostname,
      });
      if (sources.length >= 4) break;
    }
    return sources;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
