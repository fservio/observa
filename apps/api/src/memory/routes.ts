import {meteredEnvironment} from "../finops/dispatch";
import {productionInternal} from "../production";
import { corsHeaders, HttpError, json, readJson } from "../http";
import { enforceRequestRate } from "../shield/worker";
import type { AuthUser, Env } from "../types";
import { identifier, queryTerms } from "./engine";
import { searchMemory } from "./repository";
import { access, approveAccess, audit, context, createVersion, current, day, isManager, manageAccess, manifest, type Upload } from "./documents";

function memoryReleased(env: Env) {
  return env.APP_ENV === "staging" && env.MEMORY_ENABLED === "true" && env.MEMORY_RELEASE_APPROVED === "true";
}
export function memoryAvailable(env: Env) {
  if (env.MEMORY_PREVIEW_ENABLED === "true")
    return env.APP_ENV === "staging" && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/u.test(env.WEB_ORIGIN);
  return memoryReleased(env) || (productionInternal(env) && env.MEMORY_ENABLED==="true" && env.MEMORY_RELEASE_APPROVED==="true");
}
export function memoryEgress(env: Env) {
  return meteredEnvironment(env) && memoryAvailable(env) && env.MEMORY_AI_EGRESS_ENABLED === "true" && env.MEMORY_PREVIEW_ENABLED !== "true";
}

export async function memoryRoute(request: Request, env: Env, user: AuthUser, path: string) {
  if (!path.startsWith("/api/memory/")) return null;
  if (!memoryAvailable(env)) throw new HttpError(404, "Conhecimento institucional indisponível.");
  const headers = corsHeaders(request, env);
  const now = Date.now();
  const send = (body: unknown, status = 200) => json(body, status, headers);
  const db = env.DB;
  const method = request.method;
  const tenant = user.tenantId;
  const manager = isManager(user);
  const visibility = manager ? "" : "AND EXISTS (SELECT 1 FROM memory_versions visible WHERE visible.tenant_id=d.tenant_id AND visible.document_id=d.id AND visible.state<>'draft')";

  if (path === "/api/memory/search" && method === "POST") {
    await enforceRequestRate(request, env, "memory_search", 40, [tenant,user.id]);
    const { query } = await readJson<{ query?: string }>(request);
    if (typeof query !== "string") throw new HttpError(400, "Informe um termo de pesquisa.");
    try {
      if (!queryTerms(query).length) throw new Error("invalid_query");
      const rows = await searchMemory(db, context(user), query, "local", now);
      await audit(env, user, "memory.searched", "library", { returned: rows.length }).run();
      return send({ results: rows.map(r => ({ documentId:r.documentId, versionId:r.versionId, chunkId:r.chunkId,
        title:r.title, locator:r.locator, text:r.text, validUntil:r.validUntil })), limit: 8 });
    } catch (err) {
      if (err instanceof Error && ["invalid_query", "candidate_limit_refine_query"].includes(err.message))
        throw new HttpError(422, "Refine a consulta substituindo termos comuns por termos específicos. A busca excedeu o limite ou não contém termos pesquisáveis.");
      throw err;
    }
  }
  if (path === "/api/memory/documents" && method === "GET") {
    const { results } = await db.prepare(`SELECT d.id,d.title,d.revision,d.created_at AS createdAt,
      v.version_no AS liveVersion,v.valid_until AS validUntil FROM memory_documents d
      LEFT JOIN memory_versions v ON v.tenant_id=d.tenant_id AND v.document_id=d.id AND v.state='approved'
      WHERE d.tenant_id=? AND ${access} ${visibility} ORDER BY d.created_at DESC,d.id LIMIT 101`).bind(tenant,user.id,now).all();
    await audit(env,user,"memory.library_read","library",{ returned:Math.min(results.length,100) }).run();
    return send({ documents:results.slice(0,100),truncated:results.length>100,canManage:manager,
      canApprove:manager && user.canApprove,canRequestEgress:user.role==="platform_admin",egressEnabled:memoryEgress(env) });
  }
  if (path === "/api/memory/documents" && method === "POST") {
    if (!manager) throw new HttpError(403,"O cadastro exige administração da biblioteca.");
    await enforceRequestRate(request,env,"memory_upload",12,[tenant,user.id]);
    return send(await createVersion(env,user,await readJson<Upload>(request)),201);
  }

  const match = /^\/api\/memory\/documents\/([^/]+)(?:\/(grants|versions)(?:\/([^/]+)(?:\/(approve|egress|draft))?)?)?$/u.exec(path);
  const [, doc, collection, version, action] = match ?? [];
  if (!identifier(doc) || (version !== undefined && !identifier(version))) throw new HttpError(404,"Documento indisponível.");
  const document = await db.prepare(`SELECT d.id,d.title,d.revision FROM memory_documents d WHERE d.tenant_id=? AND d.id=? AND ${access} ${visibility}`)
    .bind(tenant,doc,user.id,now).first<{ id:string; title:string; revision:number }>();
  if (!document) throw new HttpError(404,"Documento indisponível.");

  if (method === "GET" && !collection) {
    const versions = await db.prepare(`SELECT v.id,v.version_no AS number,v.state,v.valid_from AS validFrom,v.valid_until AS validUntil,
      v.original_bytes AS originalBytes,v.content_sha256 AS hash,v.manifest_sha256 AS manifest,v.source_locator AS source,
      v.created_by AS author,v.approved_by AS reviewer,v.approved_at AS approvedAt,v.egress
      FROM memory_versions v JOIN memory_documents d ON d.tenant_id=v.tenant_id AND d.id=v.document_id
      WHERE d.tenant_id=? AND d.id=? AND ${access} ${manager ? "" : "AND v.state<>'draft'"}
      ORDER BY v.version_no DESC LIMIT 101`).bind(tenant,doc,user.id,now).all();
    const grants = manager ? (await db.prepare(`SELECT g.actor_id AS actorId,g.expires_at AS expiresAt
      FROM memory_grants g JOIN memory_documents d ON d.tenant_id=g.tenant_id AND d.id=g.document_id
      WHERE d.tenant_id=? AND d.id=? AND ${manageAccess} ORDER BY g.actor_id LIMIT 101`).bind(tenant,doc,user.id,now).all()).results : [];
    await audit(env,user,"memory.document_read",doc).run();
    return send({ ...document, versions:versions.results.slice(0,100), grants:grants.slice(0,100),
      truncated:versions.results.length>100 || grants.length>100 });
  }
  if (method === "GET" && collection === "versions" && version && !action) {
    const row = await db.prepare(`SELECT c.ordinal,c.locator,c.text FROM memory_chunks c
      JOIN memory_versions v ON v.tenant_id=c.tenant_id AND v.id=c.version_id
      JOIN memory_documents d ON d.tenant_id=v.tenant_id AND d.id=v.document_id
      WHERE d.tenant_id=? AND d.id=? AND v.id=? AND (${current} OR (v.state='draft' AND ${manageAccess}))
      AND ${access} ORDER BY c.ordinal`).bind(tenant,doc,version,now,now,now,user.id,now,user.id,now)
      .all<{ordinal:number;locator:string;text:string}>();
    if (!row.results.length) throw new HttpError(404,"Trechos indisponíveis.");
    await audit(env,user,"memory.excerpts_read",version,{documentId:doc}).run();
    return send({chunks:row.results});
  }
  if (!manager) throw new HttpError(403,"Esta ação exige administração do documento.");
  if (method === "POST" && collection === "versions" && !version) {
    await enforceRequestRate(request,env,"memory_upload",12,[tenant,user.id]);
    return send(await createVersion(env,user,await readJson<Upload>(request),doc),201);
  }

  if (method === "POST" && collection === "versions" && version && action === "approve") {
    if (!user.canApprove) throw new HttpError(403,"Aprovação indisponível para este usuário.");
    const input = await readJson<{ revision?: number; manifest?: string }>(request);
    if (!Number.isSafeInteger(input.revision) || !/^[a-f0-9]{64}$/u.test(input.manifest ?? "")) throw new HttpError(400,"Informe a revisão e o manifesto conferidos.");
    const chunks = await db.prepare(`SELECT c.ordinal,c.locator,c.text FROM memory_chunks c
      JOIN memory_versions v ON v.tenant_id=c.tenant_id AND v.id=c.version_id
      JOIN memory_documents d ON d.tenant_id=v.tenant_id AND d.id=v.document_id
      WHERE d.tenant_id=? AND d.id=? AND v.id=? AND v.state='draft' AND ${approveAccess}
      ORDER BY c.ordinal`).bind(tenant,doc,version,user.id,now).all<{ordinal:number;locator:string;text:string}>();
    if (!chunks.results.length || await manifest(chunks.results) !== input.manifest) throw new HttpError(409,"O manifesto ou a versão mudou.");
    const approvalAt = Date.now();
    const changed = await db.prepare(`UPDATE memory_versions AS v SET state='approved',approved_by=?,approved_at=?
      WHERE v.tenant_id=? AND v.document_id=? AND v.id=? AND v.state='draft' AND v.created_by<>?
      AND v.manifest_sha256=? AND v.valid_from<=? AND v.valid_until>?
      AND EXISTS(SELECT 1 FROM memory_documents d WHERE d.tenant_id=v.tenant_id AND d.id=v.document_id
        AND d.revision=? AND ${approveAccess})
      AND NOT EXISTS(SELECT 1 FROM memory_versions later WHERE later.tenant_id=v.tenant_id
        AND later.document_id=v.document_id AND later.version_no>v.version_no AND later.state<>'draft')
      RETURNING id`)
      .bind(user.id,approvalAt,tenant,doc,version,user.id,input.manifest,approvalAt,approvalAt,input.revision!,user.id,approvalAt).first<{ id:string }>();
    if (!changed) throw new HttpError(409,"A aprovação exige revisão atual e revisor distinto do autor.");
    return send({ revision:input.revision!+1 });
  }
  if (method === "PUT" && collection === "grants" && !version) {
    const input = await readJson<{actorId?:string;enabled?:boolean;days?:number|null}>(request);
    const {actorId, enabled, days} = input;
    if (!identifier(actorId) || actorId===user.id || typeof enabled!=="boolean" ||
        (days != null && (!Number.isSafeInteger(days)||days<1||days>365))) throw new HttpError(400,"Informe outro usuário e, se aplicável, validade entre 1 e 365 dias.");
    const expires = days == null ? null : now+days*day;
    const change = enabled ? db.prepare(`INSERT INTO memory_grants(tenant_id,document_id,actor_id,expires_at)
      SELECT d.tenant_id,d.id,u.id,? FROM memory_documents d JOIN users u ON u.tenant_id=d.tenant_id
      WHERE d.tenant_id=? AND d.id=? AND u.id=? AND u.status='active' AND ${manageAccess}
      ON CONFLICT(tenant_id,document_id,actor_id) DO UPDATE SET expires_at=excluded.expires_at`).bind(expires,tenant,doc,actorId,user.id,now)
      : db.prepare(`DELETE FROM memory_grants WHERE tenant_id=? AND document_id=? AND actor_id=?
      AND EXISTS (SELECT 1 FROM memory_documents d WHERE d.tenant_id=? AND d.id=? AND ${manageAccess})`)
        .bind(tenant,doc,actorId,tenant,doc,user.id,now);
    const [result] = await db.batch([change,audit(env,user,enabled?"memory.grant_set":"memory.grant_revoked",doc,{actorId,expires},true)]);
    if (!result.meta.changes) throw new HttpError(404,"Permissão ou usuário ativo indisponível nesta organização.");
    return send({ok:true});
  }
  if (method === "DELETE" && version && collection === "versions" && action === "draft") {
    // Only the author can discard the unapproved upload. Audit retains the non-content digest.
    const draft = `SELECT v.id FROM memory_versions v JOIN memory_documents d ON d.tenant_id=v.tenant_id AND d.id=v.document_id
      WHERE d.tenant_id=? AND d.id=? AND v.id=? AND v.state='draft' AND v.created_by=? AND ${manageAccess}`;
    const args = [tenant,doc,version,user.id,user.id,now];
    const [,deleted] = await db.batch([
      db.prepare(`DELETE FROM memory_chunks WHERE tenant_id=? AND version_id IN (${draft})`).bind(tenant,...args),
      db.prepare(`DELETE FROM memory_versions WHERE tenant_id=? AND id IN (${draft})`).bind(tenant,...args),
      audit(env,user,"memory.draft_discarded",version,{documentId:doc},true),
    ]);
    if (!deleted.meta.changes) throw new HttpError(404,"Rascunho indisponível para descarte.");
    return send({ok:true});
  }
  if (method === "DELETE" && version && collection === "versions" && (!action || action === "egress")) {
    const approve = action === undefined;
    if (approve && !user.canApprove) throw new HttpError(403,"Revogação de publicação exige um revisor.");
    const [result] = await db.batch([db.prepare(`UPDATE memory_versions AS v SET ${approve ? "state='revoked',egress=0" : "egress=0"}
      WHERE v.tenant_id=? AND v.document_id=? AND v.id=? AND v.state='approved' ${approve ? "" : "AND v.egress=1"}
      AND EXISTS (SELECT 1 FROM memory_documents d WHERE d.tenant_id=v.tenant_id AND d.id=v.document_id
        AND ${approve ? approveAccess : manageAccess})`).bind(tenant,doc,version,user.id,now),
      audit(env,user,approve?"memory.revoked":"memory.egress_revoked",version,{documentId:doc},true)]);
    if (result.meta.changes < 1) throw new HttpError(404,"Versão indisponível para revogação.");
    return send({ok:true});
  }
  throw new HttpError(404,"Opção documental indisponível.");
}
