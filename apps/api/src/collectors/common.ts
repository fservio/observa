import type { CollectedItem, MonitoringTerm } from "../types";

export function parseConfig(value: string): Record<string, unknown> {
  try {
    return JSON.parse(value || "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function normalizeText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/gu, "").toLocaleLowerCase("pt-BR");
}

function termChannels(term: MonitoringTerm): string[] {
  try {
    const value = JSON.parse(term.channels_json) as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : ["all"];
  } catch {
    return ["all"];
  }
}

export function matchMonitoringTerms(text: string, channel: string, terms: MonitoringTerm[]): string[] | null {
  const comparable = normalizeText(text);
  const applicable = terms.filter((term) => {
    const channels = termChannels(term);
    return channels.includes("all") || channels.includes(channel);
  });
  const excluded = applicable
    .filter((term) => term.action === "exclude")
    .some((term) => comparable.includes(normalizeText(term.term)));
  if (excluded) return null;

  const includeTerms = applicable.filter((term) => term.action === "include");
  if (includeTerms.length === 0) return [];
  const matches = includeTerms.filter((term) => comparable.includes(normalizeText(term.term))).map((term) => term.term);
  return matches.length > 0 ? matches : null;
}

export function decodeXml(value: string): string {
  return value
    .replace(/^<!\[CDATA\[|\]\]>$/gu, "")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .trim();
}

export function stripHtml(value: string): string {
  return decodeXml(value.replace(/<script[\s\S]*?<\/script>/giu, " ").replace(/<style[\s\S]*?<\/style>/giu, " ").replace(/<[^>]+>/gu, " "))
    .replace(/\s+/gu, " ")
    .trim();
}

export function dedupeItems(items: CollectedItem[]): CollectedItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.channel}:${item.externalId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
