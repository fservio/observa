import type { PageId } from "../types";

export type ShellGroup = "Inteligência" | "Resposta" | "Conhecimento" | "Administração";
export interface ShellCommand {
  id: PageId;
  group: ShellGroup;
  label: string;
  keywords: string;
}
export const GROUPS: readonly ShellGroup[] = ["Inteligência", "Resposta", "Conhecimento", "Administração"];
export const COMMANDS: readonly ShellCommand[] = [
  { id: "dashboard", group: "Inteligência", label: "Visão executiva", keywords: "painel dashboard indicadores bi" },
  { id: "aiCore", group: "Inteligência", label: "AI Core", keywords: "briefing editorial análise evidência" },
  { id: "institutional", group: "Inteligência", label: "Institucional", keywords: "instituições órgãos agenda atos reuniões compromissos" },
  { id: "response", group: "Resposta", label: "Response", keywords: "crise sala incidente tarefas encerramento" },
  { id: "forecast", group: "Inteligência", label: "Forecast", keywords: "tendências projeções séries temporais anomalias previsão" },
  { id: "radio", group: "Conhecimento", label: "Radio Command Center", keywords: "rádio emissoras agenda captação" },
  { id: "voice", group: "Conhecimento", label: "Voice", keywords: "rádio áudio gravações transcrição sonora" },
  { id: "editor", group: "Conhecimento", label: "Content Studio", keywords: "editor minuta revisão comunicação editorial" },
  { id: "copilot", group: "Inteligência", label: "Copilot", keywords: "consulta inteligência briefing evidências analista" },
  { id: "atlas", group: "Inteligência", label: "Atlas", keywords: "mapa território município ibge cobertura geografia" },
  { id: "radar", group: "Inteligência", label: "Radar", keywords: "descoberta cobertura coleta fontes" },
  { id: "nexus", group: "Inteligência", label: "Relações Nexus", keywords: "evidências vínculos republicação" },
  { id: "monitoring", group: "Inteligência", label: "Monitoramento", keywords: "radar ocorrências menções notícias reputação" },
  { id: "cases", group: "Resposta", label: "Casos e acompanhamento", keywords: "crise investigação resposta protocolo" },
  { id: "incidents", group: "Resposta", label: "Incidentes operacionais", keywords: "abastecimento interrupção manutenção" },
  { id: "knowledge", group: "Conhecimento", label: "Conhecimento", keywords: "memória documentos base" },
  { id: "reports", group: "Conhecimento", label: "Relatórios", keywords: "briefing exportação pdf" },
  { id: "operations", group: "Administração", label: "Coletas e processamento", keywords: "fila jobs execução" },
  { id: "sources", group: "Administração", label: "Fontes e APIs", keywords: "conectores rss provedores" },
  { id: "terms", group: "Administração", label: "Termos de busca", keywords: "filtros palavras chave" },
  { id: "settings", group: "Administração", label: "Configurações de IA", keywords: "inteligência artificial modelo preferências" },
];
export function normalizeSearch(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR").trim();
}
export function visibleCommands(canAccess: (page: PageId) => boolean): ShellCommand[] {
  return COMMANDS.filter(command => canAccess(command.id));
}
export function searchCommands(commands: readonly ShellCommand[], query: string): ShellCommand[] {
  const words = normalizeSearch(query).split(/\s+/u).filter(Boolean);
  return commands.filter(c => {
    const haystack = normalizeSearch(`${c.label} ${c.group} ${c.keywords}`);
    return words.every(word => haystack.includes(word));
  });
}
export function initials(name: string): string {
  return name.trim().split(/\s+/u).filter(Boolean).slice(0, 2)
    .map(part => Array.from(part)[0]?.toLocaleUpperCase("pt-BR") ?? "").join("") || "?";
}
