import { extractPortalArticle } from './article-extraction';
import type { CollectionResult, CollectionSource, MonitoringTerm } from "../types";
import { matchMonitoringTerms, parseConfig, sha256, stripHtml } from "./common";

interface ScrapflyResponse {
  result?: { content?: string; url?: string };
  context?: { cost?: { total?: number } | number };
}

function meta(html: string, property: string): string {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const first = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["']`, "iu"));
  const second = html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["']`, "iu"));
  return (first?.[1] ?? second?.[1] ?? "").trim();
}

export async function collectScrapfly(
  source: CollectionSource,
  terms: MonitoringTerm[],
  credentials: Record<string, string>,
  runId: string,
): Promise<CollectionResult> {
  if (!source.base_url) return { items: [], requestCount: 0, providerCredits: 0, metadata: { skipped: "missing_url" } };
  if (!credentials.apiKey) throw new Error("Chave da Scrapfly não configurada");
  const config = parseConfig(source.config_json);
  const endpoint = new URL("https://api.scrapfly.io/scrape");
  endpoint.searchParams.set("key", credentials.apiKey);
  endpoint.searchParams.set("url", source.base_url);
  endpoint.searchParams.set("asp", String(config.antiScrapingProtection ?? true));
  endpoint.searchParams.set("render_js", String(config.renderJs ?? true));
  endpoint.searchParams.set("proxy_pool", String(config.proxyPool ?? "public_datacenter_pool"));
  endpoint.searchParams.set("country", String(config.country ?? "br"));
  endpoint.searchParams.set("lang", "pt-BR,pt");
  endpoint.searchParams.set("format", "clean_html");
  endpoint.searchParams.set("correlation_id", runId);
  endpoint.searchParams.append("tags[]", `tenant:${source.tenant_id}`);
  endpoint.searchParams.append("tags[]", `source:${source.id}`);

  const response = await fetch(endpoint, { signal: AbortSignal.timeout(90_000) });
  const headerCredits = Number(response.headers.get("X-Scrapfly-Api-Cost") ?? 0);
  if (!response.ok) throw new Error(`Scrapfly respondeu ${response.status}`);
  const data = await response.json<ScrapflyResponse>();
  const html = data.result?.content ?? "";
  const article = source.type === 'instagram' ? null : extractPortalArticle(html, data.result?.url || source.base_url);
  const title = article?.title || meta(html, "og:title") || meta(html, "twitter:title") || source.name;
  const description = source.type === "instagram" ? meta(html, "og:description") || meta(html, "description") || stripHtml(html).slice(0, 8_000) : article?.content ?? "";
  const matchedTerms = matchMonitoringTerms(`${title} ${description}`, source.type === "instagram" ? "instagram" : "web", terms);
  const contextCredits = typeof data.context?.cost === "number" ? data.context.cost : Number(data.context?.cost?.total ?? 0);
  if (!matchedTerms?.length || !description) {
    return { items: [], requestCount: 1, providerCredits: headerCredits || contextCredits };
  }
  return {
    items: [{
      externalId: await sha256(`${source.base_url}:${description}`),
      canonicalUrl: data.result?.url || source.base_url,
      title,
      content: description,
      channel: source.type === "instagram" ? "instagram" : "web",
      municipality: source.municipality ?? undefined,
      territory: source.territory ?? undefined,
      matchedTerms,
    }],
    requestCount: 1,
    providerCredits: headerCredits || contextCredits,
    metadata: { renderJs: config.renderJs ?? true, proxyPool: config.proxyPool ?? "public_datacenter_pool" },
  };
}
