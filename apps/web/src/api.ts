import type { RadarOverview, RadarTopic } from "./radar-types";
import type { CoreResult, PilotSettings, PilotConfig, SourceEvidence } from "./ai-core-types";
import type { NexusAnalysis } from "./nexus-types";
import type { SentinelFeed } from "./sentinel/types";
import type { ReportData, ReportKind } from './reports';
import { demoDashboard, demoMentions, demoMonitoringTerms, demoSources, demoUser } from "./demo-data";
import type {
  Incident, IncidentDetail, MentionIncident,
  AISettings,
  OperationalCase,
  CaseDetail,
  WorkJob,
  JobHistory,
  ClassificationPolicy,
  CollectionUsageSummary,
  DashboardData,
  DashboardFilters,
  Mention,
  MonitoringTerm,
  MonitoringView,
  MunicipalityReference,
  Source,
  User,
} from "./types";

const demoMode = import.meta.env.VITE_DEMO_MODE !== "false";
const apiUrl = import.meta.env.VITE_API_URL ?? "";
const tenantSlug = import.meta.env.VITE_TENANT_SLUG ?? "observa";

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

let sessionContext: string | null = null;

export function setSessionContext(user: Pick<User, "id" | "tenantId"> | null) {
  sessionContext = user ? encodeURIComponent(JSON.stringify([user.tenantId, user.id])) : null;
  if (user && !demoMode) startNavigationMeasurement();

}

let navigationObserved=false;
const initiallyVisible=typeof document!=="undefined" && document.visibilityState==="visible";
function startNavigationMeasurement() {
  if(navigationObserved || !initiallyVisible || document.visibilityState!=="visible" ||
    typeof PerformanceObserver==="undefined" || !PerformanceObserver.supportedEntryTypes?.includes("largest-contentful-paint")) return;
  navigationObserved=true;
  const context=sessionContext;
  let last:number|undefined,finished=false;
  const collect=(entries:PerformanceEntry[])=>{ for(const entry of entries) last=entry.startTime; };
  const observer=new PerformanceObserver(list=>collect(list.getEntries()));
  observer.observe({type:"largest-contentful-paint",buffered:true});
  function finish(){
    if(finished) return;
    finished=true;
    collect(observer.takeRecords());
    observer.disconnect();
    document.removeEventListener("visibilitychange",hidden);
    window.removeEventListener("pagehide",finish);
    window.removeEventListener("pointerdown",finish,true);
    window.removeEventListener("keydown",finish,true);
    if(last!==undefined && context===sessionContext)
      void sendAuthenticated("/api/operations/navigation",{method:"POST",keepalive:true,
        body:JSON.stringify({lcpMs:Math.round(last)})}).catch(()=>{});
  }
  function hidden(){ if(document.visibilityState==="hidden") finish(); }
  document.addEventListener("visibilitychange",hidden);
  window.addEventListener("pagehide",finish);
  window.addEventListener("pointerdown",finish,true);
  window.addEventListener("keydown",finish,true);
}

async function sendAuthenticated(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (sessionContext && !["/api/auth/login", "/api/auth/me"].includes(path)) {
    headers.set("X-Observa-Context", sessionContext);
  }
  const response = await fetch(apiUrl + path, {
    ...init,
    credentials: "include",
    headers,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string; error?: string } | null;
    throw new ApiError(body?.message ?? "Não foi possível concluir a solicitação.", response.status, body?.error);
  }
  return response;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  return await (await sendAuthenticated(path,init)).json() as T;
}

export async function voiceAudio(recordId:string,startSample:number,signal:AbortSignal) {
  const response=await sendAuthenticated("/api/voice/recordings/"+encodeURIComponent(recordId)+"/"+startSample+"/audio",{signal});
  if(response.headers.get("Content-Type")!=="audio/wav") throw new ApiError("O áudio não está disponível.",415);
  return response.blob();
}

export const api = {
  demoMode,
  radarOverview(signal?: AbortSignal) {
    return request<RadarOverview>("/api/radar/overview",{signal});
  },
  radarQueries(municipalityCode:string, topics:RadarTopic[], execute:boolean) {
    return request<{ queries?:string[] }>("/api/radar/queries",{method:"POST",body:JSON.stringify({municipalityCode,topics,execute})});
  },
  radarExpected(sourceId:string, municipalityCode:string, expected:boolean) {
    return request("/api/radar/coverage",{method:"PUT",body:JSON.stringify({sourceId,municipalityCode,expected})});
  },
  radarReview(id:string, decision:"approved"|"rejected", note:string) {
    return request("/api/radar/candidates/"+encodeURIComponent(id),{method:"PATCH",body:JSON.stringify({decision,note})});
  },
  pilotConfig(signal?: AbortSignal) {
    return request<PilotConfig>("/api/ai-core/settings", { signal });
  },
  savePilotConfig(settings: PilotSettings) {
    return request<PilotSettings>("/api/ai-core/settings", { method: "PUT", body: JSON.stringify(settings) });
  },
  generatePilot(input: { task: "briefing" | "editorial"; mentionId: string; query: string; includeMemory?: boolean; useSemantic?: boolean }, user: Pick<User, "id" | "tenantId">, signal: AbortSignal) {
    return request<CoreResult>("/api/ai-core/generate", { method: "POST", signal,
      body: JSON.stringify({ ...input, nonce: crypto.randomUUID(), expectedUser: user.id, expectedTenant: user.tenantId }),
    });
  },
  pilotEvidence(mentionId: string, id: string, version: string, signal: AbortSignal) {
    return request<SourceEvidence>(`/api/ai-core/evidence/${encodeURIComponent(mentionId)}/${encodeURIComponent(id)}?version=${encodeURIComponent(version)}`, { signal });
  },
  nexusAnalysis(user: Pick<User, "id" | "tenantId">, days: number, signal: AbortSignal) {
    return request<NexusAnalysis>("/api/nexus/analysis", { method: "POST", signal, cache: "no-store",
      body: JSON.stringify({ days, expectedUser: user.id, expectedTenant: user.tenantId }),
    });
  },
  sentinelInbox(user: Pick<User, "id" | "tenantId">, signal: AbortSignal) {
    const query = new URLSearchParams({ expectedTenant: user.tenantId, expectedUser: user.id });
    return request<SentinelFeed>(`/api/sentinel/inbox?${query}`, { signal, cache: "no-store" });
  },
  acknowledgeSentinel(user: Pick<User, "id" | "tenantId">, alertId: string, signal: AbortSignal) {
    const query = new URLSearchParams({ expectedTenant: user.tenantId, expectedUser: user.id });
    return request<{ acknowledgedAt: string }>(`/api/sentinel/alerts/${encodeURIComponent(alertId)}/ack?${query}`, {
      method: "POST", signal, cache: "no-store",
    });
  },
  async deleteSource(id:string):Promise<{deleted:boolean}> {
    if(demoMode)throw new Error('Exclusão exige acesso ao ambiente conectado.');
    return request(`/api/sources/${encodeURIComponent(id)}`,{method:'DELETE'});
  },
  async report(days=30,kind:ReportKind='executive'):Promise<ReportData> {
    if(demoMode)throw new Error('Relatórios exigem acesso ao ambiente conectado.');
    return request(`/api/reports?${new URLSearchParams({days:String(days),kind})}`);
  },
  async validateDraft(id: string): Promise<{ valid: boolean; content: string }> {
    if (demoMode) return { valid: false, content: '' };
    return request(`/api/drafts/${encodeURIComponent(id)}/validation`);
  },
  async incidents(search = '', status = '', city = '', offset = 0): Promise<{ items: Incident[] }> {
    if (demoMode) return { items: [] };
    return request(`/api/incidents?${new URLSearchParams({ search, status, city, offset: String(offset) })}`);
  },
  async incident(id: string): Promise<IncidentDetail> {
    return request(`/api/incidents/${encodeURIComponent(id)}`);
  },
  async saveIncident(id: string | null, input: Record<string, unknown>): Promise<IncidentDetail> {
    if (demoMode) throw new Error('Cadastro de incidentes exige o ambiente conectado.');
    return request(`/api/incidents${id ? `/${encodeURIComponent(id)}` : ''}`, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(input) });
  },
  async mentionIncident(id: string): Promise<MentionIncident> {
    if (demoMode) return { version: 0, incident: null, usable: false, events: [] };
    return request(`/api/mentions/${encodeURIComponent(id)}/incident`);
  },
  async linkIncident(id: string, input: Record<string, unknown>): Promise<MentionIncident> {
    if (demoMode) throw new Error('Vincular incidentes exige o ambiente conectado.');
    return request(`/api/mentions/${encodeURIComponent(id)}/incident`, { method: 'POST', body: JSON.stringify(input) });
  },
  async cases(status = "", search = "", offset = 0): Promise<{ items: OperationalCase[] }> {
    if (demoMode) return { items: demoDashboard.pressureClusters.map((item) => ({ ...item, assigned_to: null, version: 0 }))
      .filter((item) => (!status || item.status === status) && `${item.title} ${item.municipality}`.toLowerCase().includes(search.toLowerCase())).slice(offset, offset + 50) };
    return request(`/api/cases?${new URLSearchParams({ ...(status ? { status } : {}), search, offset: String(offset) })}`);
  },
  async caseDetail(id: string): Promise<CaseDetail> {
    if (demoMode) {
      const item = (await this.cases()).items.find((row) => row.id === id);
      if (!item) throw new Error("Caso não encontrado na amostra.");
      return { item, events: [], mentions: [] };
    }
    return request(`/api/cases/${encodeURIComponent(id)}`);
  },
  async assignees(): Promise<{ items: Array<{ id: string; name: string }> }> {
    if (demoMode) return { items: [] };
    return request('/api/cases/assignees');
  },
  async updateCase(id: string, input: { version: number; status: string; assignedTo: string | null; note: string }): Promise<CaseDetail> {
    if (demoMode) throw new Error("Alterações de casos exigem o ambiente conectado.");
    return request(`/api/cases/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) });
  },
  async reviseCase(id: string, action: 'review' | 'merge' | 'split', input: Record<string, unknown>): Promise<CaseDetail> {
    if (demoMode) throw new Error('Revisões exigem o ambiente conectado.');
    return request(`/api/cases/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify(input) });
  },
  async jobs(offset = 0): Promise<{ items: WorkJob[]; counts: Array<{ state: string; count: number }> }> {
    if (demoMode) return { items: [], counts: [] };
    return request(`/api/operations/jobs?offset=${offset}`);
  },
  async jobHistory(id: string): Promise<{ items: JobHistory[] }> {
    if (demoMode) return { items: [] };
    return request(`/api/operations/jobs/${encodeURIComponent(id)}/history`);
  },
  async recoverJobs(): Promise<{ sent: number; deferred: number }> {
    if (demoMode) throw new Error("Recuperação exige o ambiente conectado.");
    return request('/api/operations/recover', { method: 'POST', body: '{}' });
  },
  async retryJob(id: string): Promise<{ sent: number; deferred: number }> {
    if (demoMode) throw new Error("Reprocessamento exige o ambiente conectado.");
    return request(`/api/operations/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST', body: '{}' });
  },
  async aiSettings(): Promise<AISettings> {
    if (demoMode) return { model: "gpt-6.1-terra", enabled: false, configured: false, credentialSource: "none", vaultReady: false, updatedAt: null };
    return request("/api/settings/openai");
  },
  async saveAISettings(input: { model: string; enabled: boolean; apiKey?: string }): Promise<AISettings> {
    if (demoMode) throw new Error("Credenciais não podem ser salvas no modo demonstrativo.");
    return request("/api/settings/openai", { method: "POST", body: JSON.stringify(input) });
  },
  async testAI(probe?: "text" | "embedding"): Promise<{ ok: boolean; model: string; mode?: "catalog" | "probe"; selectedAvailable?: boolean; availableModels?: string[]; estimatedMicroUsd?: number | null }> {
    if (demoMode) throw new Error("O teste exige conexão com o servidor real.");
    return request("/api/settings/openai/test", { method: "POST", body: JSON.stringify({probe}) });
  },
  async latestDraft(mentionId: string): Promise<{ draft: { draftId: string; response: string; warnings: string[]; unconfirmedPoints: string[]; format: string; status: string } | null }> {
    if (demoMode) return { draft: null };
    return request(`/api/mentions/${encodeURIComponent(mentionId)}/draft`);
  },
  async approveDraft(draftId: string, content: string): Promise<{ content: string }> {
    if (demoMode) throw new Error("A aprovação exige o ambiente conectado.");
    return request(`/api/drafts/${encodeURIComponent(draftId)}/approve`, { method: "POST", body: JSON.stringify({ content }) });
  },
  async draftMention(mentionId: string, format: string): Promise<{ response: string; warnings: string[]; unconfirmedPoints: string[]; aiRunId: string; draftId: string }> {
    if (demoMode) throw new Error("A geração de respostas por IA está indisponível no modo demonstrativo.");
    return request("/api/ai/draft", { method: "POST", body: JSON.stringify({ mentionId, format }) });
  },
  async me(): Promise<User> {
    if (demoMode) return demoUser;
    return (await request<{ user: User }>("/api/auth/me")).user;
  },
  async login(email: string, password: string): Promise<User> {
    if (demoMode) return { ...demoUser, email };
    await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password, tenantSlug }),
    });
    return this.me();
  },
  async logout(): Promise<void> {
    if (!demoMode) await request("/api/auth/logout", { method: "POST" });
  },
  async dashboard(days = 30, filters: DashboardFilters = {}, signal?: AbortSignal, expectedTenant?: string): Promise<DashboardData> {
    if (demoMode) return demoDashboard;
    const query = new URLSearchParams({ days: String(days), ...filters });
    if (expectedTenant !== undefined) query.set("expectedTenant", expectedTenant);
    return request<DashboardData>(`/api/dashboard?${query}`, { signal });
  },
  async mentions(view?: MonitoringView): Promise<Mention[]> {
    if (demoMode) return view === "intelligence" ? [] : demoMentions;
    const query = view ? `?view=${view}` : "";
    return (await request<{ items: Mention[] }>(`/api/mentions${query}`)).items;
  },
  async classifyMention(mentionId: string): Promise<void> {
    if (!demoMode) {
      await request("/api/ai/classify", { method: "POST", body: JSON.stringify({ mentionId }) });
    }
  },
  async classificationPolicy(): Promise<ClassificationPolicy> {
    if (demoMode) {
      return {
        version: "complaint-v2",
        name: "Norma de classificação de manifestações v2",
        severities: [
          { code: "P1", label: "Crítico", description: "Risco à saúde, ao meio ambiente ou a serviço essencial.", slaMinutes: 30 },
          { code: "P2", label: "Alto", description: "Impacto coletivo, interrupção relevante ou forte concentração.", slaMinutes: 120 },
          { code: "P3", label: "Médio", description: "Problema localizado, recorrente ou com impacto moderado.", slaMinutes: 480 },
          { code: "P4", label: "Baixo", description: "Baixo impacto, dúvida ou manifestação individual.", slaMinutes: 1440 },
        ],
        pressureThresholds: {
          watch: "3 autores distintos em até 2 horas",
          alert: "5 autores em 2 horas ou 10 manifestações em 6 horas",
          crisis: "10 autores em 1 hora, 20 em 6 horas ou 10 manifestações em 3 fontes",
        },
        categories: [],
      };
    }
    return request("/api/classification/policy");
  },
  async municipalities(): Promise<MunicipalityReference[]> {
    if (demoMode) return [];
    return (await request<{ items: MunicipalityReference[] }>("/api/municipalities")).items;
  },
  async sources(): Promise<Source[]> {
    if (demoMode) return demoSources;
    return (await request<{ items: Source[] }>("/api/sources")).items;
  },
  async webDiscoveries(status = 'pending'): Promise<Array<{ id: string; canonical_url: string; title: string; source_name: string; status: string; automatic?:number; reading_state?:string; reading_error?:string }>> {
    if (demoMode) return [];
    return (await request<{ items: Array<{ id: string; canonical_url: string; title: string; source_name: string; status: string }> }>(`/api/web-discoveries?status=${encodeURIComponent(status)}`)).items;
  },
  async reviewWebDiscovery(id: string, input: { action: 'accept' | 'dismiss'; title?: string; content?: string; confirmed?: boolean }) {
    if (!demoMode) await request(`/api/web-discoveries/${id}/review`, { method: 'POST', body: JSON.stringify(input) });
  },
  async collectionUsage(): Promise<CollectionUsageSummary> {
    if (demoMode) return {
      days: 30,
      totals: { requestCount: 12_460, providerCredits: 284_700, itemsFound: 4_892, itemsCreated: 1_248 },
      providers: [
        { provider: "scrapfly", request_count: 9_210, provider_credits: 284_700, items_found: 2_940, items_created: 730 },
        { provider: "google", request_count: 930, provider_credits: 0, items_found: 1_180, items_created: 324 },
        { provider: "rss", request_count: 2_320, provider_credits: 0, items_found: 772, items_created: 194 },
      ],
    };
    return request("/api/collection/usage?days=30");
  },
  async createSource(input: {
    type: string;
    provider: string;
    name: string;
    baseUrl?: string;
    territory?: string;
    scope?: string;
    priority?: string;
    config?: Record<string, unknown>;
  }): Promise<{ id: string; status: string }> {
    if (demoMode) {
      return {
        id: crypto.randomUUID(),
        status: ["meta", "scrapfly", "google"].includes(input.provider) ? "pending_credentials" : "active",
      };
    }
    return request("/api/sources", { method: "POST", body: JSON.stringify(input) });
  },
  async monitoringTerms(): Promise<MonitoringTerm[]> {
    if (demoMode) return demoMonitoringTerms;
    return (await request<{ items: MonitoringTerm[] }>("/api/monitoring-terms")).items;
  },
  async createMonitoringTerm(input: {
    term: string;
    action: string;
    matchType: string;
    channels: string[];
    priority: string;
    municipality?: string;
    territory?: string;
  }): Promise<{ id: string; status: "active" }> {
    if (demoMode) return { id: crypto.randomUUID(), status: "active" };
    return request("/api/monitoring-terms", { method: "POST", body: JSON.stringify(input) });
  },
  async updateMonitoringTerm(termId: string, input: { status?: string; priority?: string }): Promise<void> {
    if (!demoMode) await request(`/api/monitoring-terms/${termId}`, { method: "PATCH", body: JSON.stringify(input) });
  },
  async saveSourceCredentials(
    sourceId: string,
    input: { label?: string; credentials: Record<string, string> },
  ): Promise<{ configured: boolean; status: string }> {
    if (demoMode) return { configured: true, status: "configured" };
    return request(`/api/sources/${sourceId}/credentials`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  async runCollection(sourceId?: string): Promise<{ runId: string; status: string; sourceCount?: number; dispatch?: { sent: number; deferred: number } }> {
    if (demoMode) return { runId: crypto.randomUUID(), status: "queued" };
    return request("/api/collection/run" + (sourceId ? '?sourceId=' + encodeURIComponent(sourceId) : ''), { method: "POST" });
  },
};
