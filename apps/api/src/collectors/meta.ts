import type { CollectedItem, CollectionResult, CollectionSource, MonitoringTerm } from "../types";
import { dedupeItems, matchMonitoringTerms } from "./common";

interface MetaResponse {
  data?: Array<{
    id: string;
    caption?: string;
    permalink?: string;
    timestamp?: string;
    comments?: { data?: Array<{ id: string; text?: string; username?: string; timestamp?: string }> };
  }>;
}

export async function collectMeta(
  source: CollectionSource,
  terms: MonitoringTerm[],
  credentials: Record<string, string>,
): Promise<CollectionResult> {
  const { accessToken, accountId, apiVersion } = credentials;
  if (!accessToken || !accountId || !apiVersion) {
    throw new Error("Credenciais da Meta incompletas: informe conta, token e versão da API");
  }
  if (!/^v\d+\.\d+$/u.test(apiVersion)) throw new Error("Versão da API Meta inválida");
  const url = new URL(`https://graph.facebook.com/${apiVersion}/${encodeURIComponent(accountId)}/media`);
  url.searchParams.set("access_token", accessToken);
  url.searchParams.set("limit", "25");
  url.searchParams.set("fields", "id,caption,permalink,timestamp,comments.limit(50){id,text,username,timestamp}");
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`API da Meta respondeu ${response.status}`);
  const data = await response.json<MetaResponse>();
  const items: CollectedItem[] = [];
  for (const post of data.data ?? []) {
    const postText = post.caption?.trim() ?? "";
    const postMatches = matchMonitoringTerms(postText, "instagram", terms);
    if (postText && postMatches !== null) {
      items.push({ externalId: post.id, canonicalUrl: post.permalink ?? source.base_url ?? "", title: "Publicação no perfil oficial", content: postText, channel: "instagram", publishedAt: post.timestamp, matchedTerms: postMatches });
    }
    for (const comment of post.comments?.data ?? []) {
      const content = comment.text?.trim() ?? "";
      const matchedTerms = matchMonitoringTerms(content, "instagram", terms);
      if (!content || matchedTerms === null) continue;
      items.push({
        externalId: comment.id,
        canonicalUrl: post.permalink ?? source.base_url ?? "",
        title: "Comentário no Instagram oficial",
        content,
        channel: "instagram",
        authorName: comment.username,
        authorHandle: comment.username ? `@${comment.username}` : undefined,
        publishedAt: comment.timestamp,
        matchedTerms,
      });
    }
  }
  return { items: dedupeItems(items), requestCount: 1, providerCredits: 0 };
}
