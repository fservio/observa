import type { PageId, User } from "./types";

const SLUGS = {
  dashboard: "visao-executiva",
  monitoring: "monitoramento",
  cases: "casos",
  incidents: "incidentes",
  operations: "operacoes",
  sources: "fontes",
  terms: "termos",
  knowledge: "conhecimento",
  reports: "relatorios",
  settings: "configuracoes",
} satisfies Record<PageId, string>;

export function pageHash(page: PageId): string {
  return `#/${SLUGS[page]}`;
}

export function pageFromHash(hash: string): PageId {
  const slug = hash.replace(/^#\/?/u, "").replace(/\/$/u, "");
  return (Object.keys(SLUGS) as PageId[]).find((page) => SLUGS[page] === slug) ?? "dashboard";
}

// UI policy only. The API remains responsible for authorization.
export function canAccessPage(page: PageId, role: User["role"], demoMode = false): boolean {
  return page !== "settings" || demoMode || role === "platform_admin" || role === "tenant_admin" || role === "technician";
}

export function resolvePage(page: PageId, role: User["role"], demoMode = false): PageId {
  return canAccessPage(page, role, demoMode) ? page : "dashboard";
}
