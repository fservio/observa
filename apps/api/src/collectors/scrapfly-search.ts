import { articleHtmlText } from './article-extraction';
import type { CollectionResult, CollectionSource, Env, MonitoringTerm } from '../types';
import { matchMonitoringTerms, parseConfig, stripHtml } from './common';

export function searchConfig(input: Record<string, unknown>) {
  const integer = (key: string, fallback: number, min: number, max: number) => {
    const value = input[key] ?? fallback;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error(`Limite inválido: ${key} (${min} a ${max}).`);
    return value;
  };
  const days = integer('days', 7, 1, 30);
  return { mode: 'google_search', maxTermsPerRun: integer('maxTermsPerRun', 2, 1, 5), pagesPerTerm: integer('pagesPerTerm', 1, 1, 2),
    maxArticlesPerRun: integer('maxArticlesPerRun', 3, 0, 5), maxRequestsPerRun: integer('maxRequestsPerRun', 8, 1, 8),
    creditStop: integer('creditStop', 200, 1, 1000), days };
}
export function publicResultUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  try {
    const url = new URL(value); const host = url.hostname.toLowerCase().replace(/\.$/u, '');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port || !host.includes('.') ||
      /^[\d.]+$/u.test(host) || host.includes(':') || /(^|\.)(localhost|local|internal|test|invalid|onion)$/u.test(host) ||
      /(^|\.)(google\.[a-z.]+|googleusercontent\.com|gstatic\.com|instagram\.com|facebook\.com|youtube\.com)$/u.test(host)) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$)/iu.test(key)) url.searchParams.delete(key);
    url.searchParams.sort();
    return url.toString();
  } catch { return null; }
}
type RecordData = Record<string, unknown>;
const object = (v: unknown): RecordData => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as RecordData : {};
const valueText = (v: unknown, max = 500) => typeof v === 'string' ? stripHtml(v).slice(0, max) : '';
function applicable(term: MonitoringTerm) {
  try { const channels: unknown = JSON.parse(term.channels_json); return Array.isArray(channels) && channels.some((c) => c === 'all' || c === 'google'); }
  catch { return false; }
}

export async function collectScrapflySearch(env: Env, source: CollectionSource, allTerms: MonitoringTerm[], credentials: Record<string, string>, runId: string): Promise<CollectionResult> {
  if (!credentials.apiKey) throw new Error('Chave da Scrapfly não configurada.');
  const config = searchConfig(parseConfig(source.config_json));
  const terms = allTerms.filter(applicable);
  const rank: Record<string, number> = { critical: 0, high: 1, normal: 2, low: 3 };
  const include = terms.filter((t) => t.action === 'include').sort((a, b) => (rank[a.priority] ?? 3) - (rank[b.priority] ?? 3) || a.term.localeCompare(b.term)).slice(0, config.maxTermsPerRun);
  if (!include.length) throw new Error('Cadastre ao menos um termo ativo de inclusão para Google ou todos os canais.');
  let requests = 0; let credits = 0; let unknownCosts = 0; let pagesSucceeded = 0; let articleAttempts = 0; let skippedKnown = 0;
  const warnings: string[] = []; const candidates = new Map<string, { title: string; snippet: string }>();
  const items: CollectionResult['items'] = [];
  const canRequest = () => requests < config.maxRequestsPerRun && credits < config.creditStop && unknownCosts === 0;
  async function scrape(target: string, model: string) {
    const endpoint = new URL('https://api.scrapfly.io/scrape');
    for (const [key, value] of Object.entries({ key: credentials.apiKey, url: target, asp: 'true', render_js: 'true', country: 'br', lang: 'pt-BR,pt', extraction_model: model, correlation_id: runId })) endpoint.searchParams.set(key, value);
    requests++;
    const start = Date.now(); let cost: number | null = null; let status: number | null = null; let outcome = 'error';
    try {
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(45_000) }); status = response.status;
      const header = response.headers.get('X-Scrapfly-Api-Cost');
      if (header !== null && Number.isFinite(Number(header)) && Number(header) >= 0) cost = Number(header);
      const data = object(await response.json()); const context = object(data.context);
      const rawCost = typeof context.cost === 'number' ? context.cost : object(context.cost).total;
      if (cost === null && typeof rawCost === 'number' && Number.isFinite(rawCost) && rawCost >= 0) cost = rawCost;
      const result = object(data.result);
      if (!response.ok || result.success === false || result.error || data.error) throw new Error('Falha na coleta.');
      const extracted = object(result.extracted_data);
      if (!extracted.data || typeof extracted.data !== 'object' || Array.isArray(extracted.data)) throw new Error('Extração estruturada ausente.');
      outcome = 'success'; return object(extracted.data);
    } catch { throw new Error(`Scrapfly: ${model === 'article' ? 'matéria' : 'busca'} não concluída${status ? ` (HTTP ${status})` : ' (rede ou tempo limite)'}.`); }
    finally {
      credits += cost ?? 0; if (cost === null) unknownCosts++;
      // Account for each attempt, including failures, before another paid request.
      await env.DB.prepare(`INSERT INTO collection_usage (id, tenant_id, run_id, source_id, provider, request_count, provider_credits, items_found, items_created, duration_ms, metadata_json)
        VALUES (?, ?, ?, ?, 'scrapfly', 1, ?, 0, 0, ?, ?)`)
        .bind(crypto.randomUUID(), source.tenant_id, runId, source.id, cost ?? 0, Date.now() - start,
          JSON.stringify({ mode: 'google_search', stage: model, outcome, httpStatus: status, costKnown: cost !== null })).run();
    }
  }
  for (const term of include) {
    for (let page = 0; page < config.pagesPerTerm && canRequest(); page++) {
      const google = new URL('https://www.google.com/search');
      const query = `${term.match_type === 'phrase' ? `"${term.term.replaceAll('"', '')}"` : term.term} ${term.municipality ?? ''} Piauí`;
      for (const [key, value] of Object.entries({ q: query, hl: 'pt-BR', gl: 'br', num: '10', start: String(page * 10), tbs: `qdr:d${config.days}` })) google.searchParams.set(key, value);
      try {
        const data = await scrape(google.toString(), 'search_engine_results');
        // Current documented model uses results; organic_results supports older output.
        const rows = data.results ?? data.organic_results;
        if (!Array.isArray(rows)) throw new Error('Formato de resultados não reconhecido; valide o modelo de extração da Scrapfly.');
        pagesSucceeded++;
        for (const raw of rows.slice(0, 10)) {
          const row = object(raw); const url = publicResultUrl(row.url ?? row.link);
          if (url && !candidates.has(url)) candidates.set(url, { title: valueText(row.title), snippet: valueText(row.snippet, 2000) });
        }
        if (!rows.length) break;
      } catch (e) { warnings.push((e as Error).message); }
    }
  }
  if (!pagesSucceeded) throw new Error(warnings[0] ?? 'Busca interrompida pelos limites configurados.');
  for (const [url, candidate] of candidates) {
    if (!canRequest() || articleAttempts >= config.maxArticlesPerRun) break;
    const known = await env.DB.prepare('SELECT id FROM mentions WHERE tenant_id = ? AND canonical_url = ? LIMIT 1').bind(source.tenant_id, url).first();
    if (known) { skippedKnown++; continue; }
    // Exclusions on snippets prevent fetching obvious out-of-scope results. Positive
    // matching happens on the extracted article, never solely on the search query.
    if (matchMonitoringTerms(`${candidate.title} ${candidate.snippet}`, 'google', terms.filter((t) => t.action === 'exclude')) === null) continue;
    articleAttempts++;
    try {
      const data = await scrape(url, 'article');
      const content = articleHtmlText(typeof data.article_body_html === 'string' ? data.article_body_html : typeof data.article_body === 'string' ? data.article_body : '').slice(0,30000);
      if (!content) throw new Error('Matéria sem corpo extraído; resumo do Google não foi tratado como notícia integral.');
      const title = valueText(data.headline) || candidate.title || 'Matéria encontrada na busca';
      const matched = matchMonitoringTerms(`${title} ${content}`, 'google', terms);
      if (!matched?.length) continue;
      // Preserve the fetched URL, not an AI-guessed canonical URL or publication time.
      items.push({ externalId: url, canonicalUrl: url, title, content, channel: 'google', authorName: valueText(data.author) || new URL(url).hostname, matchedTerms: matched });
    } catch (e) { warnings.push((e as Error).message); }
  }
  if (unknownCosts) warnings.push('Custo ausente em resposta do provedor: novas requisições suspensas nesta execução. Confira o extrato Scrapfly.');
  if (credits >= config.creditStop) warnings.push('Limiar de créditos atingido. A última requisição pode ultrapassar o limiar.');
  return { items, requestCount: requests, providerCredits: credits, metadata: { mode: 'google_search', usageRecorded: true, warnings,
    queriesSelected: include.length, pagesSucceeded, discovered: candidates.size, articleAttempts, skippedKnown, unknownCosts,
    limitReached: requests >= config.maxRequestsPerRun || articleAttempts >= config.maxArticlesPerRun, publicationTimeUnavailable: true } };
}
