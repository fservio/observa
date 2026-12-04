import type { PageId, User } from "./types";

const SLUGS = {
  dashboard: "visao-executiva",
  monitoring: "monitoramento",
  nexus: "nexus",
  aiCore: "ia-core",
  radar: "radar",
  atlas: "atlas",
  response: "response",
  institutional: "institutional",
  forecast: "forecast",
  radio: "radio",
  voice: "voice",
  editor: "editor",
  copilot: "copilot",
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
  const slug = hash.split("?")[0].replace(/^#\/?/u, "").replace(/\/$/u, "");
  return (Object.keys(SLUGS) as PageId[]).find((page) => SLUGS[page] === slug) ?? "dashboard";
}

export const executiveDemoPages:ReadonlySet<PageId> = new Set(["dashboard","monitoring","cases","incidents","reports"]);

// UI policy only. The API remains responsible for authorization.
export function canAccessPage(page: PageId, role: User["role"], demoMode = false, nexusAvailable = false, aiCoreAvailable = false, radarAvailable = false, atlasAvailable = false, copilotAvailable = false, editorAvailable = false, voiceAvailable = false, radioAvailable = false, forecastAvailable = false, responseAvailable = false, institutionalAvailable = false): boolean {
  if (page === "institutional") return !demoMode && institutionalAvailable;
  if (page === "response") return !demoMode && responseAvailable;
  if (page === "forecast") return !demoMode && forecastAvailable;
  if (page === "radio") return !demoMode && radioAvailable;
  if (page === "voice") return !demoMode && voiceAvailable;
  if (page === "editor") return !demoMode && editorAvailable;
  if (page === "copilot") return !demoMode && copilotAvailable;
  if (page === "atlas") return !demoMode && atlasAvailable;
  if (page === "radar") return !demoMode && radarAvailable && ["platform_admin", "tenant_admin", "technician"].includes(role);
  if (page === "aiCore") return !demoMode && aiCoreAvailable && ["platform_admin", "tenant_admin", "operator"].includes(role);
  if (page === "nexus") return !demoMode && nexusAvailable && (role === "platform_admin" || role === "tenant_admin");
  return page !== "settings" || demoMode || role === "platform_admin" || role === "tenant_admin" || role === "technician";
}

export function resolvePage(page: PageId, role: User["role"], demoMode = false, nexusAvailable = false, aiCoreAvailable = false, radarAvailable = false, atlasAvailable = false, copilotAvailable = false, editorAvailable = false, voiceAvailable = false, radioAvailable = false, forecastAvailable = false, responseAvailable = false, institutionalAvailable = false): PageId {
  return canAccessPage(page, role, demoMode, nexusAvailable, aiCoreAvailable, radarAvailable, atlasAvailable, copilotAvailable, editorAvailable, voiceAvailable, radioAvailable, forecastAvailable, responseAvailable, institutionalAvailable) ? page : "dashboard";
}
