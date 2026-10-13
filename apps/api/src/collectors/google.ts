import type { CollectedItem, CollectionResult, CollectionSource, MonitoringTerm } from "../types";
import { dedupeItems, matchMonitoringTerms, parseConfig } from "./common";

interface GoogleSearchResponse {
  items?: Array<{ title?: string; link?: string; snippet?: string; displayLink?: string }>;
}

export async function collectGoogle(
  source: CollectionSource,
  terms: MonitoringTerm[],
  credentials: Record<string, string>,
): Promise<CollectionResult> {
  if (!credentials.apiKey || !credentials.searchEngineId) throw new Error("Credenciais do Google Search incompletas");
  const config = parseConfig(source.config_json);
  const maxTerms = Math.min(Math.max(Number(config.maxTermsPerRun ?? 10), 1), 20);
  const includeTerms = terms.filter((term) => term.action === "include").slice(0, maxTerms);
  const items: CollectedItem[] = [];
  let requestCount = 0;

  for (const term of includeTerms) {
    const query = `"${term.term}" Piauí`;
    const url = new URL("https://customsearch.googleapis.com/customsearch/v1");
    url.searchParams.set("key", credentials.apiKey);
    url.searchParams.set("cx", credentials.searchEngineId);
    url.searchParams.set("q", query);
    url.searchParams.set("num", String(Math.min(Number(config.resultsPerTerm ?? 10), 10)));
    url.searchParams.set("dateRestrict", String(config.dateRestrict ?? "d7"));
    url.searchParams.set("gl", "br");
    url.searchParams.set("hl", "pt-BR");
    url.searchParams.set("safe", "active");
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    requestCount += 1;
    if (!response.ok) throw new Error(`Google Search respondeu ${response.status}`);
    const data = await response.json<GoogleSearchResponse>();
    for (const result of data.items ?? []) {
      if (!result.link) continue;
      const title = result.title?.trim() || "Resultado encontrado no Google";
      const content = result.snippet?.trim() || title;
      const matchedTerms = matchMonitoringTerms(`${title} ${content}`, "google", terms);
      if (matchedTerms === null) continue;
      items.push({
        externalId: result.link,
        canonicalUrl: result.link,
        title,
        content,
        channel: "google",
        authorName: result.displayLink,
        matchedTerms: matchedTerms.length ? matchedTerms : [term.term],
      });
    }
  }
  return { items: dedupeItems(items), requestCount, providerCredits: 0, metadata: { queries: includeTerms.length } };
}
