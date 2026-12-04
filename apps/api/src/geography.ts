import { normalizeComparable } from "./classification-policy";
import type { Env } from "./types";

export interface MunicipalityReference {
  ibgeCode: string;
  name: string;
  territory: string | null;
  activeConnections: number | null;
}

const COMMON_ALIASES: Record<string, string> = {
  the: "teresina",
};

function candidateVariants(value: string): string[] {
  const normalized = normalizeComparable(value);
  const withoutState = normalized.replace(/(?:\s+pi|\s+piaui)$/u, "").trim();
  const withoutPrefix = withoutState.replace(/^municipio de\s+/u, "").trim();
  return [...new Set([normalized, withoutState, withoutPrefix, COMMON_ALIASES[withoutPrefix]].filter(Boolean))];
}

export async function resolveMunicipality(env: Env, candidate?: string | null): Promise<MunicipalityReference | null> {
  if (!candidate?.trim()) return null;
  for (const normalized of candidateVariants(candidate)) {
    const row = await env.DB.prepare(
      `SELECT ibge_code, name, territory, active_connections
       FROM municipalities WHERE normalized_name = ? LIMIT 1`,
    ).bind(normalized).first<{
      ibge_code: string;
      name: string;
      territory: string | null;
      active_connections: number | null;
    }>();
    if (row) {
      return {
        ibgeCode: row.ibge_code,
        name: row.name,
        territory: row.territory,
        activeConnections: row.active_connections,
      };
    }
  }
  // The original registry preserves apostrophes. Apply the same normalization
  // to official names and aliases before falling back to an unidentified city.
  const rows = await env.DB.prepare("SELECT ibge_code, name, territory, active_connections, aliases_json FROM municipalities")
    .all<{ ibge_code: string; name: string; territory: string | null; active_connections: number | null; aliases_json: string }>();
  const variants = candidateVariants(candidate);
  const match = rows.results.find((row) => {
    const aliases = JSON.parse(row.aliases_json) as string[];
    return [row.name, ...aliases].some((name) => variants.includes(normalizeComparable(name)));
  });
  if (match) return { ibgeCode: match.ibge_code, name: match.name, territory: match.territory, activeConnections: match.active_connections };
  return null;
}

export function municipalityKey(reference: MunicipalityReference | null, candidate?: string | null): string {
  if (reference) return `ibge:${reference.ibgeCode}`;
  const normalized = candidate ? normalizeComparable(candidate) : "";
  return normalized ? `text:${normalized}` : "unknown";
}

export async function listMunicipalities(env: Env): Promise<MunicipalityReference[]> {
  const rows = await env.DB.prepare(
    `SELECT ibge_code, name, territory, active_connections
     FROM municipalities ORDER BY name COLLATE NOCASE`,
  ).all<{
    ibge_code: string;
    name: string;
    territory: string | null;
    active_connections: number | null;
  }>();
  return rows.results.map((row) => ({
    ibgeCode: row.ibge_code,
    name: row.name,
    territory: row.territory,
    activeConnections: row.active_connections,
  }));
}

const otherState = /^(?:do |de |da )?(?:ma|ce|pe|ba|to|df|maranhao|ceara|pernambuco|bahia|tocantins|distrito federal)(?: |$)/u;
const locationCue = /(?:^| )(?:em|no|na|municipio de|cidade de|camara municipal de|prefeitura de|zona (?:rural|leste|oeste|norte|sul|sudeste) de) $/u;

export function corroboratedMunicipality(
  catalog: MunicipalityReference[],
  claimed: string | null,
  title: string | null,
  lead: string,
  quotes: string[],
): MunicipalityReference | undefined {
  const names = new Map(catalog.map(city => [normalizeComparable(city.name), city]));
  const name = normalizeComparable(claimed ?? "").replace(/ (?:pi|piaui)$/u, "");
  if (!names.has(name)) return undefined;

  const citations = [title ?? "", ...quotes, lead].map(normalizeComparable);
  const anchoredNames = new Set<string>();
  for (const candidate of names.keys()) {
    for (const [index, citation] of citations.entries()) {
      const text = " " + citation + " ";
      const token = " " + candidate + " ";
      let position = text.indexOf(token);
      while (position !== -1) {
        const rest = text.slice(position + token.length);
        const partOfLongerName = names.has(candidate + " " + rest.split(" ").slice(0, 2).join(" ")) ||
          names.has(candidate + " " + rest.split(" ").slice(0, 3).join(" "));
        if (!partOfLongerName && !otherState.test(rest) && (index === 0 || locationCue.test(text.slice(0, position + 1)))) {
          anchoredNames.add(candidate);
        }
        position = text.indexOf(token, position + token.length - 1);
      }
    }
  }
  return anchoredNames.size === 1 && anchoredNames.has(name) ? names.get(name) : undefined;
}

export function corroboratedPiauiScope(territory: string | null, title: string | null, lead: string): boolean {
  if (!/^(piaui|pi|estado do piaui)$/u.test(normalizeComparable(territory ?? ""))) return false;
  const scope = normalizeComparable((title ?? "") + " " + lead);
  if (!/\bpiaui\b/u.test(scope)) return false;
  return /\b(?:municipios (?:do piaui|atendidos pela (?:concessionaria )?aguas do piaui)|(?:todo|em todo) o piaui|todas as regioes do piaui|em ambito estadual|consumidores (?:do piaui|piauienses))\b/u.test(scope) ||
    (/\b(?:tarifa|tarifas|conta) (?:de agua|liquida)\b/u.test(scope) && /\b(?:do|no) piaui\b/u.test(scope));
}
