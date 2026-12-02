import { HttpError } from "../http";
import type { AuthUser, Env } from "../types";
import { byteLength, chunkSegments, sha256Text, type Chunk } from "./engine";

export const day = 86_400_000;
export const managers = ["platform_admin", "tenant_admin"] as const;
export const isManager = (user: AuthUser) => managers.some(role => role === user.role);
export const context = (user: AuthUser) => ({ tenantId: user.tenantId, actorId: user.id });
export const access = `EXISTS (SELECT 1 FROM memory_grants g
  JOIN users u ON u.id=g.actor_id AND u.tenant_id=g.tenant_id AND u.status='active'
  JOIN tenants t ON t.id=g.tenant_id AND t.status='active'
  WHERE g.tenant_id=d.tenant_id AND g.document_id=d.id AND g.actor_id=?
    AND (g.expires_at IS NULL OR g.expires_at>?))`;
export const manageAccess = access.replace("AND u.status='active'", "AND u.status='active' AND u.role IN ('platform_admin','tenant_admin')");
export const approveAccess = manageAccess.replace("AND u.status='active'", "AND u.status='active' AND u.can_approve=1");
export const current = "v.state='approved' AND v.approved_at<=? AND v.valid_from<=? AND (v.valid_until IS NULL OR v.valid_until>?)";

export function audit(env: Env, user: AuthUser, action: string, entity: string, metadata: object = {}, conditional = false) {
  return env.DB.prepare(`INSERT INTO audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,metadata_json)
    SELECT ?,?,?,?,'memory',?,? ${conditional ? "WHERE changes()=1" : ""}`)
    .bind(crypto.randomUUID(), user.tenantId, user.id, action, entity, JSON.stringify(metadata));
}

export type Upload = { title?: string; filename?: string; content?: string; locator?: string; validDays?: number; egress?: boolean };

function field(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || byteLength(value) > max ||
      /[\p{Cc}\p{Cf}]/u.test(value)) throw new HttpError(400, "Metadado documental inválido.");
  return value.trim();
}

export async function manifest(chunks: Pick<Chunk, "ordinal" | "locator" | "text">[]) {
  return sha256Text(JSON.stringify({ extractor: "utf8-plain-v1", chunks: chunks.map(c => [c.ordinal, c.locator, c.text]) }));
}

export async function inspectUpload(input: Upload) {
  const filename = field(input.filename, 200);
  if (!/^[^/\\]+\.txt$/iu.test(filename)) throw new HttpError(415, "Envie um arquivo .txt em UTF-8.");
  const locator = input.locator ? field(input.locator, 200) : "Localização não informada";
  const encoded = input.content;
  if (typeof encoded !== "string" || !encoded || encoded.length > 32000 || encoded.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) throw new HttpError(400, "Arquivo ausente ou inválido. Limite de 24.000 bytes.");
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new HttpError(415, "O arquivo precisa conter texto UTF-8 válido."); }
  if (!text.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(text) ||
      /<\s*(?:!doctype|\?xml|script\b|svg\b|iframe\b|object\b|embed\b|html\b|style\b)/iu.test(text))
    throw new HttpError(415, "O arquivo contém conteúdo incompatível com texto simples.");
  const chunks = chunkSegments([{ locator, text }]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return { filename, chunks, originalBytes: bytes.length, originalHash: Array.from(digest, b => b.toString(16).padStart(2, "0")).join(""), manifest: await manifest(chunks) };
}

export async function createVersion(env: Env, user: AuthUser, input: Upload, documentId?: string) {
  const now = Date.now();
  const id = documentId ?? crypto.randomUUID();
  const version = crypto.randomUUID();
  const days = input.validDays;
  if (days === undefined || !Number.isInteger(days) || days < 1 || days > 365)
    throw new HttpError(400, "Informe uma vigência entre 1 e 365 dias.");
  if (input.egress && user.role !== "platform_admin") throw new HttpError(403, "Envio externo exige operador da plataforma.");
  const statements = [];
  if (!documentId) {
    statements.push(env.DB.prepare(`INSERT INTO memory_documents(tenant_id,id,title,created_at)
      SELECT ?,?,?,? FROM users u JOIN tenants t ON t.id=u.tenant_id AND t.status='active'
      WHERE u.id=? AND u.tenant_id=? AND u.status='active' AND u.role IN ('platform_admin','tenant_admin')`)
      .bind(user.tenantId, id, field(input.title, 400), now, user.id, user.tenantId));
    statements.push(env.DB.prepare("INSERT INTO memory_grants(tenant_id,document_id,actor_id) VALUES(?,?,?)").bind(user.tenantId, id, user.id));
  } else if (!await env.DB.prepare(`SELECT 1 FROM memory_documents d WHERE d.tenant_id=? AND d.id=? AND ${manageAccess}`)
    .bind(user.tenantId, id, user.id, now).first()) throw new HttpError(404, "Documento indisponível.");
  const inspected = await inspectUpload(input);
  statements.push(env.DB.prepare(`UPDATE memory_documents AS d SET next_version=next_version+1
    WHERE d.tenant_id=? AND d.id=? AND ${manageAccess}`).bind(user.tenantId,id,user.id,now));
  statements.push(env.DB.prepare(`INSERT INTO memory_versions
    (tenant_id,document_id,id,version_no,kind,valid_from,valid_until,egress,
     content_sha256,source_locator,created_by,original_bytes,manifest_sha256)
    SELECT d.tenant_id,d.id,?,d.next_version,'institutional_reference',?,?,?,?,?,?,?,?
    FROM memory_documents d WHERE d.tenant_id=? AND d.id=? AND ${manageAccess}
      AND (?=0 OR EXISTS(SELECT 1 FROM users WHERE id=? AND tenant_id=d.tenant_id AND role='platform_admin'))`)
    .bind(version, now, now+days*day, Number(!!input.egress), inspected.originalHash, inspected.filename,
      user.id, inspected.originalBytes, inspected.manifest, user.tenantId, id, user.id, now, Number(!!input.egress),user.id));
  for (const chunk of inspected.chunks) statements.push(env.DB.prepare(`INSERT INTO memory_chunks
    (tenant_id,version_id,id,ordinal,locator,text,search_text) VALUES (?,?,?,?,?,?,?)`)
    .bind(user.tenantId, version, crypto.randomUUID(), chunk.ordinal, chunk.locator, chunk.text, chunk.searchText));
  statements.push(audit(env, user, "memory.draft_created", version, { documentId: id, manifest: inspected.manifest }));
  try { await env.DB.batch(statements); }
  catch (err) {
    if (err instanceof Error && err.message.includes("version_not_draft")) throw new HttpError(409, "O acesso mudou durante o cadastro.");
    throw err;
  }
  return { documentId: id, versionId: version, manifest: inspected.manifest };
}

export async function readMemoryEvidence(env: Env, user: AuthUser, chunk: string, version: string, now = Date.now()) {
  return env.DB.prepare(`SELECT c.id,c.text,c.locator,d.title,d.id AS documentId,v.id AS version,v.valid_until AS validUntil
    FROM memory_chunks c JOIN memory_versions v ON v.tenant_id=c.tenant_id AND v.id=c.version_id
    JOIN memory_documents d ON d.tenant_id=v.tenant_id AND d.id=v.document_id
    WHERE d.tenant_id=? AND c.id=? AND v.id=? AND v.egress=1 AND v.kind='institutional_reference'
      AND ${current} AND ${access}`).bind(user.tenantId, chunk, version, now,now,now,user.id,now)
    .first<{ id:string; text:string; locator:string; title:string; documentId:string; version:string; validUntil:number|null }>();
}
