import { articleHtmlText } from './article-extraction';
import type { CollectionResult, CollectionSource, MonitoringTerm } from "../types";
import { decodeXml, dedupeItems, matchMonitoringTerms, stripHtml } from "./common";

function tag(block: string, names: string[]): string {
  for (const name of names) {
    const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "iu"));
    if (match?.[1]) return decodeXml(match[1]);
  }
  return "";
}

export async function collectRss(source: CollectionSource, terms: MonitoringTerm[]): Promise<CollectionResult> {
  if (!source.base_url) throw new Error('Configure o endereço do feed RSS.');
  const response = await fetch(source.base_url, { signal: AbortSignal.timeout(20_000), headers: { Accept: "application/rss+xml, application/atom+xml, text/xml" } });
  if (!response.ok) throw new Error(`RSS respondeu ${response.status}`);
  return parseRssFeed(await response.text(), source, terms);
}

export function parseRssFeed(xml: string, source: CollectionSource, terms: MonitoringTerm[], excerptOnly = false): CollectionResult {
  const fields = excerptOnly ? ["description", "summary"] : ["content:encoded", "content", "description", "summary"];
  const blocks = [...xml.matchAll(/<(?:item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/(?:item|entry)>/giu)].map((match) => match[1] ?? "");
  const items = blocks.slice(0, 50).flatMap((block) => {
    const title = stripHtml(tag(block, ["title"]));
    const text = articleHtmlText(tag(block, fields));
    const content = excerptOnly ? text.slice(0, 1800) : text;
    const hrefMatch = block.match(/<link[^>]+href=["']([^"']+)["']/iu);
    const canonicalUrl = tag(block, ["link", "guid", "id"]) || hrefMatch?.[1] || source.base_url || "";
    const publishedAt = tag(block, ["pubDate", "published", "updated", "dc:date"]);
    const matchedTerms = matchMonitoringTerms(`${title} ${content}`, "rss", terms);
    if (!matchedTerms?.length || (!title && !content)) return [];
    return [{
      externalId: tag(block, ["guid", "id"]) || canonicalUrl,
      canonicalUrl,
      title: title || "Conteúdo encontrado em RSS",
      content: content || title,
      channel: "rss",
      publishedAt: publishedAt && Number.isFinite(Date.parse(publishedAt)) ? new Date(publishedAt).toISOString() : undefined,
      municipality: source.municipality ?? undefined,
      territory: source.territory ?? undefined,
      matchedTerms,
    }];
  });
  return { items: dedupeItems(items), requestCount: 1, providerCredits: 0 };
}
