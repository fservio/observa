import { HttpError } from './http';

export interface DashboardFilters { channel?: string; territory?: string; category?: string }

// Normalize absent locality/classification labels without changing stored records.
export function dashboardLabel(column: string, fallback: string) {
  return `CASE WHEN ${column} IS NULL OR trim(${column}) = '' OR lower(trim(${column})) = 'null' THEN '${fallback}' ELSE ${column} END`;
}

export function dashboardFilters(input: DashboardFilters) {
  const filters: DashboardFilters = {};
  for (const key of ['channel', 'territory', 'category'] as const) {
    const value = input[key]?.trim();
    if (value && (value.length > 200 || /[\u0000-\u001f]/u.test(value))) throw new HttpError(400, 'Filtro de BI inválido.');
    if (value) filters[key] = value;
  }
  const values: string[] = [];
  const clauses: string[] = [];
  for (const key of ['channel', 'territory', 'category'] as const) {
    if (!filters[key]) continue;
    const column = key === 'channel' ? 'channel' : dashboardLabel(key, key === 'category' ? 'Não classificado' : 'Não identificado');
    clauses.push(`${column} = ?`);
    values.push(filters[key]);
  }
  const sql = clauses.length ? ' AND ' + clauses.join(' AND ') : '';
  const aliasSql = sql.replace(/\b(channel|territory|category)\b/gu, 'm.$1');
  // EXISTS avoids multiplying cases linked to more than one matching mention.
  const caseSql = sql ? ` AND EXISTS (SELECT 1 FROM case_mentions cm JOIN mentions m ON m.id = cm.mention_id
    WHERE cm.case_id = cases.id AND m.tenant_id = cases.tenant_id AND m.status <> 'dismissed'
      AND datetime(m.captured_at) >= datetime(?)${aliasSql})` : '';
  return { filters, sql, aliasSql, caseSql, values };
}
