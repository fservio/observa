import { HttpError } from "../http";
import type { CollectionResult, CollectionSource, Env, MonitoringTerm } from '../types';
import { decodeXml, matchMonitoringTerms, sha256 } from './common';
import { ProviderQuotaError } from './errors';
import { hasPiauiEvidence } from './direct-web';

type Data = Record<string, any>;
export function instagramUrl(value: string): string | null {
  try {
    const u = new URL(value, 'https://www.instagram.com');
    if (u.protocol !== 'https:' || !['www.instagram.com', 'instagram.com'].includes(u.hostname) || u.port || u.username || u.password) return null;
    const m = u.pathname.match(/^\/(?:[\w.]{1,30}\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]+)\/?$/u);
    return m ? `https://www.instagram.com/p/${m[1]}/` : null;
  } catch { return null; }
}
function nodes(html: string): Data[] {
  const found: Data[] = []; let visited = 0;
  function walk(v: unknown, depth = 0) {
    if (!v || typeof v !== 'object' || depth > 40 || visited++ > 40000) return;
    if (!Array.isArray(v)) found.push(v as Data);
    for (const child of Object.values(v)) walk(child, depth + 1);
  }
  for (const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/giu)) {
    try { walk(JSON.parse(script[1] ?? '')); } catch { /* Not JSON data. */ }
  }
  return found;
}
export function discoverInstagramPosts(html: string, profile?: string, data = nodes(html)): string[] {
  const urls = new Set<string>();
  for (const match of html.matchAll(/href\s*=\s*["']([^"']+)["']/giu)) {
    const link = decodeXml(match[1]!);
    const url = instagramUrl(link);
    if (!url) continue;
    const owner = new URL(link,'https://www.instagram.com').pathname.match(/^\/([\w.]+)\/(?:p|reels?|tv)\//u)?.[1];
    if (!profile || !owner || owner.toLowerCase()===profile) urls.add(url);
  }
  for (const node of data) {
    // Current profile payloads use code/caption/user, older ones use shortcode.
    // A code alone can be a locale or navigation state, not a publication.
    const code = node.shortcode ?? node.code;
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(code) || !('edge_media_to_caption' in node || 'caption' in node || 'taken_at_timestamp' in node || 'taken_at' in node)) continue;
    const url = instagramUrl(`/p/${code}/`); if (url) urls.add(url);
  }
  return [...urls].slice(0,80);
}
export function extractInstagramPost(html: string, url: string, data = nodes(html)) {
  const canonicalUrl = instagramUrl(url);
  if (!canonicalUrl) return null;
  const code = canonicalUrl.split('/')[4];
  for (const node of data) {
    if ((node.shortcode ?? node.code) !== code) continue;
    const caption = node.edge_media_to_caption?.edges?.[0]?.node?.text ?? node.caption?.text;
    if (typeof caption !== 'string' || !caption.trim()) continue;
    const seconds = node.taken_at_timestamp ?? node.taken_at;
    const publishedAt = typeof seconds === 'number' && seconds > 0 && seconds * 1000 <= Date.now() ? new Date(seconds * 1000).toISOString() : undefined;
    const username = node.owner?.username ?? node.user?.username;
    return { content: caption.trim().slice(0, 30000), authorHandle: typeof username === 'string' ? username : undefined, publishedAt };
  }
  // Only a post-specific quoted caption, never the profile biography or page body.
  const metas = new Map<string, string>();
  for (const tag of html.matchAll(/<meta\b[^>]*>/giu)) {
    const attrs = new Map([...tag[0].matchAll(/([\w:-]+)\s*=\s*(["'])([\s\S]*?)\2/gu)].map(m => [m[1]!.toLowerCase(), decodeXml(m[3]!)]));
    metas.set(attrs.get('property') ?? attrs.get('name') ?? '', attrs.get('content') ?? '');
  }
  if (instagramUrl(metas.get('og:url') ?? '') !== canonicalUrl) return null;
  const quoted = metas.get('og:description')?.match(/:\s*["“]([\s\S]+)["”]\.?\s*$/u);
  return quoted ? { content: quoted[1]!.trim().slice(0, 30000), authorHandle: undefined, publishedAt: undefined } : null;
}

export async function instagramTermFingerprint(terms: MonitoringTerm[]) {
  return sha256(JSON.stringify(terms.map(t => [t.term, t.action]).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))));
}

// Triage already downloaded profile captions without opening a connection or reserving provider credits.
// Matches stay ready for the normal, tenant-scoped capture transaction and its provenance record.
export async function triageCachedCaptions(env: Env, tenant: string) {
  const eligible = `s.tenant_id=b.tenant_id AND s.id=b.source_id AND s.deleted_at IS NULL
    AND s.type='instagram' AND s.provider='scrapfly' AND s.status IN ('active','error')
    AND (p.mode='running' OR (p.mode='pilot' AND p.pilot_source_id=s.id))
    AND NOT EXISTS(SELECT 1 FROM instagram_collection_locks l WHERE l.source_id=s.id AND datetime(l.expires_at)>CURRENT_TIMESTAMP)`;
  const active = "FROM sources s JOIN managed_instagram_program p ON p.tenant_id=s.tenant_id WHERE "+eligible;
  const rows = await env.DB.prepare(`SELECT b.id,b.item_json FROM instagram_backlog b WHERE b.tenant_id=?
    AND b.state='pending' AND b.item_json IS NOT NULL AND EXISTS(SELECT 1 ${active}) ORDER BY b.id LIMIT 40`)
    .bind(tenant).all<{id:number;item_json:string}>();
  if (!rows.results.length) return;
  const {results:terms} = await env.DB.prepare(`SELECT * FROM monitoring_terms t WHERE t.tenant_id=? AND t.status='active'
    AND EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(t.channels_json) THEN t.channels_json ELSE '[]' END)
      WHERE value IN ('all','instagram'))`).bind(tenant).all<MonitoringTerm>();
  if (!terms.some(t=>t.action==='include' && t.term.trim())) return;
  const fingerprint = await instagramTermFingerprint(terms);
  const writes = rows.results.map(row => {
    let caption:unknown;
    try { caption=JSON.parse(row.item_json)?.content; } catch { /* Record unusable cache for a fresh source read. */ }
    const valid=typeof caption==='string' && caption.trim().length>0;
    const state=valid ? (matchMonitoringTerms(caption as string,'instagram',terms)?.length ? 'ready' : 'filtered') : 'pending';
    return env.DB.prepare(`UPDATE instagram_backlog AS b SET state=?,item_json=CASE WHEN ?='ready' THEN item_json END,
      term_fingerprint=?,updated_at=CURRENT_TIMESTAMP WHERE b.id=? AND b.tenant_id=? AND b.state='pending'
      AND b.item_json=? AND EXISTS(SELECT 1 ${active})`).bind(state,state,fingerprint,row.id,tenant,row.item_json);
  });
  await env.DB.batch(writes);
}

export async function collectInstagram(env: Env, source: CollectionSource, terms: MonitoringTerm[], credentials: Record<string, string>, runId: string, search?: {days:number; municipalities:string[]}, managed?: {beforeSend: () => Promise<void>; recovery?:boolean}): Promise<CollectionResult> {
  const applicable = terms.filter(t => {
    if (t.status === 'paused') return false;
    try { const channels = JSON.parse(t.channels_json); return Array.isArray(channels) && (channels.includes('all') || channels.includes('instagram')); } catch { return false; }
  });
  if (!applicable.some(t => t.action === 'include' && t.term.trim())) throw new Error('Cadastre ao menos um termo de inclusão ativo para Instagram antes de coletar.');
  const token = crypto.randomUUID();
  const locked = await env.DB.prepare(`INSERT INTO instagram_collection_locks(source_id, tenant_id, token, expires_at)
    VALUES (?, ?, ?, datetime('now', '+15 minutes')) ON CONFLICT(source_id) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at
    WHERE instagram_collection_locks.tenant_id = excluded.tenant_id AND datetime(instagram_collection_locks.expires_at) < CURRENT_TIMESTAMP RETURNING token`)
    .bind(source.id, source.tenant_id, token).first();
  if (!locked) throw new Error('Já existe uma coleta em andamento para este perfil.');
  try { return await collectInstagramLocked(env, source, applicable, credentials, runId, search, managed); }
  finally { await env.DB.prepare('DELETE FROM instagram_collection_locks WHERE source_id = ? AND tenant_id = ? AND token = ?').bind(source.id, source.tenant_id, token).run(); }
}

async function collectInstagramLocked(env: Env, source: CollectionSource, terms: MonitoringTerm[], credentials: Record<string, string>, runId: string, search?: {days:number;municipalities:string[]}, managed?: {beforeSend: () => Promise<void>; recovery?:boolean}): Promise<CollectionResult> {
  if (!credentials.apiKey) throw new Error('Chave Scrapfly não configurada.');
  let target: URL;
  try { target = new URL(source.base_url ?? ''); } catch { throw new Error('URL Instagram inválida.'); }
  if (target.protocol !== 'https:' || !['instagram.com', 'www.instagram.com'].includes(target.hostname) || target.username || target.password || target.port || !/^\/([\w.]+\/?|(?:p|reels?|tv)\/[\w-]+\/?)$/u.test(target.pathname)) throw new Error('Informe um perfil ou publicação pública do Instagram.');
  target.search = ''; target.hash = '';
  const items: CollectionResult['items'] = []; const warnings: string[] = [];
  let requests = 0, credits = 0, unknownCosts = 0, extracted = 0, filtered = 0, failed = 0, known = 0;
  const embedded = new Map<string, NonNullable<ReturnType<typeof extractInstagramPost>>>();
  const filteredExternalIds: string[] = [];
  const prior = search ? await env.DB.prepare(`SELECT COUNT(*) n, COALESCE(SUM(provider_credits),0) credits,
    COALESCE(SUM(CASE WHEN json_extract(metadata_json,'$.costKnown')=0 THEN 1 ELSE 0 END),0) unknown
    FROM collection_usage WHERE tenant_id=? AND source_id=? AND run_id=? AND provider='scrapfly' AND request_count>0`)
    .bind(source.tenant_id,source.id,runId).first<{n:number;credits:number;unknown:number}>() : null;
  const fingerprint = await instagramTermFingerprint(terms);
  const correlationId = managed ? (await sha256(runId)).slice(0, 24) : runId;
  async function scrape(url: string) {
    const endpoint = new URL('https://api.scrapfly.io/scrape');
    for (const [k, v] of Object.entries({ key: credentials.apiKey, url, asp: 'true', render_js: 'true', country: 'br', correlation_id: correlationId })) endpoint.searchParams.set(k, v);
    if (managed) {
      if (requests === 0) await managed.beforeSend();
      endpoint.searchParams.set('cost_budget','55');
    }
    let cost: number | null = null; let outcome = 'error'; let httpStatus: number | null = null; let errorCode: string | null = null; const start = Date.now(); requests++;
    try {
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(45000), redirect: managed ? "manual" : "follow" });
      httpStatus = response.status;
      const header = response.headers.get('X-Scrapfly-Api-Cost');
      if (header?.trim() && Number.isFinite(Number(header)) && Number(header) >= 0) cost = Number(header);
      const data = await response.json().catch(() => { throw new Error(`Scrapfly HTTP ${response.status}: resposta não JSON.`); }) as Data;
      const code = data.error?.code ?? data.result?.error?.code ?? response.headers.get('X-Scrapfly-Reject-Code');
      errorCode = typeof code === 'string' && /^[A-Z0-9_:.-]{1,120}$/u.test(code) ? code : null;
      if (managed && !response.ok) {
        const diagnostic = [data.message, data.error?.message, data.result?.error?.message,
          response.headers.get('X-Scrapfly-Reject-Description')].filter(value => typeof value === 'string').join(' ').slice(0, 4000);
        if (/correlation[_ -]id/i.test(diagnostic)) errorCode = 'REJECTED_CORRELATION_ID';
        else if (/api[_ -]key|authentication|unauthorized/i.test(diagnostic)) errorCode = 'REJECTED_API_KEY';
        else if (/cost[_ -]budget/i.test(diagnostic)) errorCode = 'REJECTED_COST_BUDGET';
        else if (/country|proxy[_ -]pool/i.test(diagnostic)) errorCode = 'REJECTED_COUNTRY_OR_PROXY';
      }
      if ((data.error?.code ?? data.result?.error?.code) === 'ERR::SCRAPE::QUOTA_LIMIT_REACHED') throw new ProviderQuotaError();
      const raw = typeof data.context?.cost === 'number' ? data.context.cost : data.context?.cost?.total;
      if (cost === null && typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) cost = raw;
      if (!response.ok || data.error || data.result?.success === false || data.result?.error || typeof data.result?.content !== 'string') throw new Error(`Scrapfly HTTP ${response.status}${errorCode ? ` (${errorCode})` : ''}: leitura não concluída.`);
      if (data.result.url && /\/accounts\/|\/challenge\//u.test(data.result.url)) throw new Error('Instagram redirecionou para login ou desafio; publicação não lida.');
      outcome = 'success'; return data.result.content as string;
    } catch (error) {
      if (error instanceof ProviderQuotaError) throw error;
      if (error instanceof Error && (error.message.startsWith('Scrapfly HTTP') || error.message.startsWith('Instagram redirecionou'))) throw error;
      errorCode = error instanceof Error && error.name === 'TimeoutError' ? 'CLIENT_TIMEOUT' : 'NETWORK_ERROR';
      throw new Error(errorCode === 'CLIENT_TIMEOUT' ? 'Scrapfly: tempo de espera de 45 segundos excedido; custo desconhecido.' : 'Scrapfly: falha de conexão; custo desconhecido.');
    }
    finally {
      credits += cost ?? 0; if (cost === null) unknownCosts++;
      await env.DB.prepare(`INSERT INTO collection_usage (id, tenant_id, run_id, source_id, provider, request_count, provider_credits, duration_ms, metadata_json) VALUES (?, ?, ?, ?, 'scrapfly', 1, ?, ?, ?)`)
        .bind(crypto.randomUUID(), source.tenant_id, runId, source.id, cost ?? 0, Date.now() - start, JSON.stringify({ mode: 'instagram_posts', outcome, httpStatus, errorCode, costKnown: cost !== null })).run();
    }
  }
  const direct = instagramUrl(target.toString());
  let urls: string[] = []; let discoveryError: Error | null = null;
  const profile=!direct && !search ? target.pathname.split('/')[1]?.toLowerCase() : undefined;
  const queued=managed?.recovery && profile ? await env.DB.prepare(
    "SELECT 1 FROM instagram_backlog WHERE tenant_id=? AND source_id=? AND state IN ('pending','ready') LIMIT 1"
  ).bind(source.tenant_id,source.id).first() : null;
  try {
    if (search || queued) urls = [];
    else if (direct) urls = [direct];
    else {
      const publicPage = managed?.recovery && profile ? new URL("/"+profile+"/embed/",target).href : target.href;
      const html = await scrape(publicPage);
      const data = nodes(html);
      urls = discoverInstagramPosts(html,profile,data);
      for (const url of urls) {
        const post = extractInstagramPost(html, url, data);
        const handle = target.pathname.split('/')[1]?.toLowerCase();
        // Never use biographies or recommendations from another profile.
        if (post?.authorHandle?.toLowerCase() === handle) embedded.set(url, post);
      }
    }
  }
  catch (error) { discoveryError = error instanceof Error ? error : new Error('Falha ao descobrir publicações.'); }
  if (urls.length) {
    const posts=urls.map(url=>({id:url.split('/')[4],url}));
    await env.DB.prepare(`INSERT OR IGNORE INTO instagram_backlog(tenant_id,source_id,external_id,canonical_url)
      SELECT ?1,?2,json_extract(value,'$.id'),json_extract(value,'$.url') FROM json_each(?3)`)
      .bind(source.tenant_id,source.id,JSON.stringify(posts)).run();
    const cached=[...embedded].map(([url,post])=>env.DB.prepare(`UPDATE instagram_backlog SET item_json=?,updated_at=CURRENT_TIMESTAMP
      WHERE tenant_id=? AND source_id=? AND canonical_url=? AND state='pending' AND item_json IS NULL`)
      .bind(JSON.stringify(post),source.tenant_id,source.id,url));
    if(cached.length) await env.DB.batch(cached);
  }
  // A changed term set can reconsider excluded captions; unchanged terms never re-download them.
  await env.DB.prepare(`UPDATE instagram_backlog SET state = 'pending', attempts = 0, updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = ? AND source_id = ? AND state = 'filtered' AND term_fingerprint <> ?`).bind(source.tenant_id, source.id, fingerprint).run();
  const backlog = await env.DB.prepare(`SELECT external_id, canonical_url, item_json, state FROM instagram_backlog
    WHERE tenant_id = ? AND source_id = ? AND state IN ('pending','ready')
    ${direct ? 'AND canonical_url = ?' : ''} ORDER BY (state='ready') DESC,(item_json IS NOT NULL) DESC,id LIMIT 100`)
    .bind(source.tenant_id, source.id, ...(direct ? [direct] : [])).all<{external_id:string;canonical_url:string;item_json:string|null;state:string}>();
  if (!search && !urls.length && !backlog.results.length) throw discoveryError ??
    new HttpError(502,'Nenhuma publicação individual extraída do perfil público.','instagram_no_public_links');
  if (!search && !queued && !urls.length) warnings.push('Descoberta do perfil indisponível; processando links já guardados.');
  if (discoveryError && !(discoveryError instanceof ProviderQuotaError)) warnings.push(discoveryError.message);
  if (discoveryError instanceof ProviderQuotaError) warnings.push(discoveryError.message);
  let attempted = 0;
  for (const entry of backlog.results) {
    const url = entry.canonical_url;
    if (discoveryError instanceof ProviderQuotaError && !entry.item_json) break;
    if (attempted >= 5) break;
    if (managed && !entry.item_json && requests >= 2) continue;
    if (!entry.item_json && (credits >= 200 || unknownCosts)) continue;
    if (search && !entry.item_json && ((prior?.n??0)+requests>=5 || (prior?.credits??0)+credits>=200 || prior?.unknown)) continue;
    const existing = await env.DB.prepare('SELECT id FROM mentions WHERE tenant_id = ? AND (canonical_url = ? OR (channel = \'instagram\' AND external_id = ?))').bind(source.tenant_id, url, url.split('/')[4]).first();
    if (existing) {
      known++;
      await env.DB.prepare("UPDATE instagram_backlog SET state = 'processed', item_json = NULL, updated_at = CURRENT_TIMESTAMP WHERE tenant_id = ? AND source_id = ? AND external_id = ?").bind(source.tenant_id,source.id,entry.external_id).run();
      continue;
    }
    attempted++;
    let post: ReturnType<typeof extractInstagramPost>;
    try {
      const fetchUrl = direct === url ? target.toString() : url;
      post = entry.item_json ? JSON.parse(entry.item_json) : extractInstagramPost(await scrape(fetchUrl), url);
      if (!post) throw new Error('Legenda indisponível.');
    } catch (error) {
      if (error instanceof ProviderQuotaError) {
        warnings.push(error.message);
        break;
      }
      failed++;
      const reason = error instanceof Error ? error.message : 'Publicação indisponível ou sem legenda extraída.';
      if (!warnings.includes(reason)) warnings.push(reason);
      await env.DB.prepare(`UPDATE instagram_backlog SET attempts = attempts + 1, state = CASE WHEN attempts + 1 >= 3 THEN 'failed' ELSE 'pending' END,
        last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE tenant_id = ? AND source_id = ? AND external_id = ?`)
        .bind(reason,source.tenant_id,source.id,entry.external_id).run();
      continue;
    }
    if (profile && post.authorHandle && post.authorHandle.toLowerCase() !== profile) {
      await env.DB.prepare("UPDATE instagram_backlog SET state='filtered', item_json=NULL,term_fingerprint=?,last_error='Autoria de outro perfil.',updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND source_id=? AND external_id=?")
        .bind(fingerprint,source.tenant_id,source.id,entry.external_id).run();
      continue;
    }
    extracted++;
    const matchedTerms = matchMonitoringTerms(post!.content, 'instagram', terms);
    const outsideWindow = search && post!.publishedAt && Date.parse(post!.publishedAt) < Date.now()-search.days*86400000;
    if (matchedTerms === null || !matchedTerms.length || outsideWindow) {
      filtered++; filteredExternalIds.push(entry.external_id);
      await env.DB.prepare("UPDATE instagram_backlog SET state = 'filtered', item_json = NULL, term_fingerprint = ?, last_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE tenant_id = ? AND source_id = ? AND external_id = ?")
        .bind(fingerprint,source.tenant_id,source.id,entry.external_id).run();
      continue;
    }
    if (search && !hasPiauiEvidence(post!.content,search.municipalities)) {
      await env.DB.prepare("UPDATE instagram_backlog SET state='failed',item_json=NULL,last_error='Localização no Piauí não comprovada na legenda original.',updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND source_id=? AND external_id=?")
        .bind(source.tenant_id,source.id,entry.external_id).run();
      warnings.push('Publicação com localidade ambígua preservada como pendência técnica, sem classificação.');
      continue;
    }
    // Keep matching text until mention persistence succeeds. A retry reuses it without a paid fetch.
    await env.DB.prepare("UPDATE instagram_backlog SET state = 'ready', item_json = ?, term_fingerprint = ?, last_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE tenant_id = ? AND source_id = ? AND external_id = ?")
      .bind(JSON.stringify(post),fingerprint,source.tenant_id,source.id,entry.external_id).run();
    items.push({ ...post!, externalId: entry.external_id, canonicalUrl: url, title: post!.content.slice(0, 150), channel: 'instagram', matchedTerms });
  }
  const remaining = await env.DB.prepare("SELECT COUNT(*) AS n FROM instagram_backlog WHERE tenant_id = ? AND source_id = ? AND state = 'pending'").bind(source.tenant_id,source.id).first<{n:number}>();
  const failures = await env.DB.prepare("SELECT COUNT(*) AS n FROM instagram_backlog WHERE tenant_id = ? AND source_id = ? AND state = 'failed'").bind(source.tenant_id,source.id).first<{n:number}>();
  if (failed) warnings.push(`${failed} publicação(ões) sem legenda extraída ou indisponível(is).`);
  if (filtered) warnings.push(`${filtered} publicação(ões) lida(s), mas excluída(s) pelos termos de monitoramento da legenda. Imagens e falas de vídeos não são analisadas.`);
  if (unknownCosts) warnings.push('Custo não informado: novas requisições suspensas.');
  if (credits >= 200) warnings.push('Limiar de 200 créditos atingido; a última chamada pode ultrapassá-lo.');
  if (attempted >= 5 && remaining!.n) warnings.push('Limite de 5 publicações atingido; cobertura parcial do perfil.');
  if (remaining!.n) warnings.push(`${remaining!.n} link(s) guardado(s) para os próximos ciclos.`);
  if (failures!.n) warnings.push(`${failures!.n} publicação(ões) com três falhas; novas tentativas automáticas suspensas.`);
  if (!extracted && !known) warnings.push('Nenhuma legenda extraída: não é possível concluir que não há reclamações.');
  return { items, requestCount: requests, providerCredits: credits, metadata: { usageRecorded: true, mode: 'instagram_posts', discovered: urls.length, extracted, filtered, filteredExternalIds, failed, known, pending: remaining!.n, exhausted: failures!.n, warnings } };
}
