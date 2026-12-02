import type { AuthUser, Env } from "../types";
import { HttpError } from "../http";
import { rankAuthorized } from "./retrieval";
import type { Context, Evidence } from "./core";

interface ApprovedRow {
  id: string;
  version: number;
  link_version: number;
  public_message: string;
  valid_until: string;
}

export function minimizePublicMessage(value: string) {
  return value
    .replace(/[\p{L}\p{N}_.+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, "[e-mail omitido]")
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}[-. ]?\d{2}\b/gu, "[documento omitido]")
    .replace(/(?:\+55\s*)?(?:\(\d{2}\)\s*|\b\d{2}\s+)?\b\d{4,5}[- ]?\d{4}\b/gu, "[contato omitido]")
    .replace(/https?:\/\/\S+/giu, "[link omitido]")
    .trim();
}

export async function evidenceForMention(env: Env, user: AuthUser, mentionId: string) {
  // No mention bodies, author fields, private confirmation source or incident title is selected.
  const row = await env.DB.prepare(`SELECT i.id, i.version, l.version AS link_version,
    i.public_message, i.valid_until
    FROM mentions m JOIN mention_incident_links l ON l.mention_id = m.id AND l.tenant_id = m.tenant_id
    JOIN operational_incidents i ON i.id = l.incident_id AND i.tenant_id = l.tenant_id
      AND m.municipality_code = i.municipality_code
    JOIN users u ON u.id = ? AND u.tenant_id = m.tenant_id AND u.status = 'active'
      AND u.role IN ('platform_admin', 'tenant_admin', 'operator')
    WHERE m.id = ? AND m.tenant_id = ? AND m.status <> 'dismissed'
      AND i.status IN ('confirmed', 'in_progress', 'normalized')
      AND i.confirmed_by IS NOT NULL AND i.confirmed_at IS NOT NULL
      AND datetime(i.valid_until) > CURRENT_TIMESTAMP AND trim(i.public_message) <> ''
    LIMIT 1`).bind(user.id, mentionId, user.tenantId).first<ApprovedRow>();
  if (!row) return [];
  const text = minimizePublicMessage(row.public_message);
  if (!text || new TextEncoder().encode(text).length > 8000) return [];
  return [{
    id: row.id, tenantId: user.tenantId, version: `${row.version}:${row.link_version}`,
    kind: "approved_fact" as const, text, validUntil: row.valid_until,
  }];
}

export class OperationalRetrieval {
  constructor(private readonly env: Env, private readonly user: AuthUser, private readonly mentionId: string) {}
  async search(context: Context, query: string): Promise<Evidence[]> {
    if (context.tenantId !== this.user.tenantId || context.actorId !== this.user.id) {
      throw new HttpError(403, "Escopo de acesso inválido.", "ai_core_scope");
    }
    const allowed = await evidenceForMention(this.env, this.user, this.mentionId);
    return rankAuthorized(context, query, allowed);
  }
}
