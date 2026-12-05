import {claimMeteredDispatch,meteredEnvironment} from "../finops/dispatch";
import { resolveAIEnv } from "../ai-settings";
import { requireRole, requireUser } from "../auth";
import { corsHeaders, HttpError, json, readJson } from "../http";
import { enforceRequestRate } from "../shield/worker";
import { semanticCore } from "../semantic/service";
import { policy as semanticPolicy } from "../semantic/config";
import { memoryEgress } from "../memory/routes";
import { context, readMemoryEvidence } from "../memory/documents";
import { coreRetrieval } from "../memory/repository";
import type { AuthUser, Env } from "../types";
import { generationConfig, MODELS, pilotAvailable, readPilotSettings, savePilotSettings, type Settings } from "./config";
import { CoreError, runCore, type Task, type Evidence, type Context as EvidenceContext } from "./core";
import { D1Ledger, listPilotUsage, reconcileRun } from "./ledger";
import { OpenAIProvider } from "./openai-provider";
import { analysisEvidenceForMention, minimizePublicMessage, OperationalRetrieval } from "./source";

const objectKey = /^[A-Za-z0-9_-]{1,128}$/u;
const noncePattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const errors: Record<string, [number, string]> = {
  invalid_request: [400, "Informe uma menção e um tema para análise."],
  no_authorized_evidence: [422, "Esta menção não tem trechos públicos verificados nem evidência operacional autorizada correspondente ao tema. Escolha outra menção ou ajuste o tema."],
  budget_or_duplicate: [409, "A execução já foi solicitada ou o orçamento disponível é insuficiente."],
  provider_timeout: [504, "A resposta da OpenAI excedeu o tempo limite. O valor ficou reservado para conciliação."],
  provider_refusal: [422, "O modelo recusou esta tarefa."],
  provider_incomplete: [502, "O provedor devolveu uma resposta incompleta."],
  provider_unavailable: [503, "O provedor está indisponível. O valor ficou reservado para conciliação."],
  unverified_reference: [422, "A resposta citou uma fonte ou trecho que não pôde ser verificado."],
  unconfirmed_fact: [422, "A resposta usou como fato um texto sem confirmação suficiente."],
};

type Audit = (action: string, id: string, meta: Record<string, unknown>) => Promise<void>;
type GenerationInput = { task?: Task; query?: string; mentionId?: string; nonce?: string; expectedUser?: string; expectedTenant?: string; includeMemory?: boolean; useSemantic?: boolean };

async function mentionAvailable(env: Env, user: AuthUser, id: string) {
  return env.DB.prepare("SELECT 1 FROM mentions WHERE id=? AND tenant_id=? AND status<>'dismissed'").bind(id,user.tenantId).first();
}

export async function aiCoreRoute(request: Request, env: Env, user: AuthUser, path: string, audit: Audit) {
  if (!path.startsWith("/api/ai-core/")) return null;
  if (!meteredEnvironment(env) || env.AI_CORE_ENABLED !== "true") throw new HttpError(404, "Piloto indisponível.", "ai_core_disabled");
  requireRole(user, ["platform_admin", "tenant_admin", "operator"]);
  const { method } = request;
  const headers = corsHeaders(request, env);
  if (path === "/api/ai-core/settings" && method === "GET") {
    return json({ settings: await readPilotSettings(env, user.tenantId), models: MODELS, canManage: user.role === "platform_admin", memoryEgress: memoryEgress(env), semanticEgress: memoryEgress(env) && (await semanticPolicy(env,user)).queryAllowed }, 200, headers);
  }
  if (path === "/api/ai-core/settings" && method === "PUT") {
    requireRole(user, ["platform_admin"]);
    const settings = await savePilotSettings(env, user, await readJson<Partial<Settings>>(request));
    await audit("ai_core.settings_updated", user.tenantId, { ...settings });
    return json(settings, 200, headers);
  }
  if (path === "/api/ai-core/usage" && method === "GET") {
    requireRole(user, ["platform_admin", "tenant_admin"]);
    return json(await listPilotUsage(env.DB, user.tenantId), 200, headers);
  }
  if (path === "/api/ai-core/reconcile" && method === "POST") {
    requireRole(user, ["platform_admin"]);
    const body = await readJson<{ requestId?: string; amount?: number; providerReference?: string }>(request);
    if (!body.requestId || !/^[a-f0-9]{64}$/u.test(body.requestId)) throw new HttpError(400, "Execução inválida.", "invalid_request_id");
    const result = await reconcileRun(env.DB, user.tenantId, user.id, body.requestId, body.amount!, body.providerReference!);
    await audit("ai_core.run_reconciled", body.requestId, { amount: body.amount });
    return json(result, 200, headers);
  }
  const settings = await readPilotSettings(env, user.tenantId);
  if (!settings.enabled || !pilotAvailable(env, user)) throw new HttpError(403, "Piloto desativado para esta organização.", "ai_core_tenant_disabled");
  const memoryCitation = path.match(/^\/api\/ai-core\/evidence\/([A-Za-z0-9_-]{1,128})\/memory%3A([a-f0-9-]{36})$/iu);
  if (memoryCitation && method === "GET") {
    const version = new URL(request.url).searchParams.get("version");
    const row = version && memoryEgress(env) && await mentionAvailable(env,user,memoryCitation[1])
      ? await readMemoryEvidence(env,user,memoryCitation[2],version) : null;
    if (!row) throw new HttpError(404, "Referência institucional indisponível ou desatualizada.", "ai_core_evidence_unavailable");
    await audit("ai_core.memory_cited", row.id, { version:row.version, documentId:row.documentId });
    return json({ id:"memory:"+row.id, version:row.version, text:minimizePublicMessage(row.text),
      kind:"institutional_reference", title:row.title, locator:row.locator,
      validUntil:row.validUntil === null ? null : new Date(row.validUntil).toISOString() },200,headers);
  }
  const citation = path.match(/^\/api\/ai-core\/evidence\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})$/u);
  if (citation && method === "GET") {
    const version = new URL(request.url).searchParams.get("version");
    const rows = await analysisEvidenceForMention(env, user, citation[1]);
    const entry = rows.find(row => row.id === citation[2] && row.version === version);
    if (!entry) throw new HttpError(404, "Fonte indisponível ou versão desatualizada.", "ai_core_evidence_unavailable");
    const { tenantId: _, ...evidence } = entry;
    return json(evidence, 200, headers);
  }
  if (path !== "/api/ai-core/generate" || method !== "POST") throw new HttpError(404, "Rota indisponível.");
  const input = await readJson<GenerationInput>(request);
  const { mentionId, query, task, nonce } = input;
  if (input.expectedTenant !== user.tenantId || input.expectedUser !== user.id) throw new HttpError(403, "A sessão mudou.", "ai_core_scope");
  if (!mentionId || !objectKey.test(mentionId) || !nonce || !noncePattern.test(nonce) ||
      !query || !query.trim() || !task || !["briefing", "editorial"].includes(task)) {
    throw new HttpError(400, "Selecione a tarefa, a menção e informe o tema.", "invalid_request");
  }
  const include = input.includeMemory === true;
  if (include && (!memoryEgress(env) || !await mentionAvailable(env,user,mentionId))) {
    throw new HttpError(403, "Uso de referências institucionais indisponível.", "memory_egress_denied");
  }
  const operational = new OperationalRetrieval(env,user,mentionId);
  if (input.useSemantic===true && (!include || !(await semanticPolicy(env,user)).queryAllowed))
    throw new HttpError(403,"Busca híbrida indisponível para esta análise.","semantic_egress_denied");
  const memory = input.useSemantic===true
    ? semanticCore(env,user,nonce,async()=>{
        const active=await requireUser(request,env);
        if (active.id!==user.id || active.tenantId!==user.tenantId || !pilotAvailable(env,active) ||
            !await mentionAvailable(env,active,mentionId)) throw new HttpError(409,"A sessão ou a menção mudou.");
        return active;
      })
    : coreRetrieval(env.DB,context(user));
  async function validateSnapshot(sources: readonly Pick<Evidence,"id"|"kind"|"version">[]) {
    const active = await requireUser(request,env);
    if (active.id !== user.id || active.tenantId !== user.tenantId || !pilotAvailable(env,active) ||
        !(await readPilotSettings(env,user.tenantId)).enabled)
      throw new HttpError(409,"A sessão mudou durante a análise.","ai_core_stale_snapshot");
    if (input.useSemantic===true && !(await semanticPolicy(env,active)).queryAllowed)
      throw new HttpError(409,"A autorização de busca híbrida mudou.","semantic_egress_denied");
    const current = await analysisEvidenceForMention(env,active,mentionId!);
    for (const source of sources) {
      const allowed = source.kind === "institutional_reference"
        ? memoryEgress(env) && await mentionAvailable(env,active,mentionId!) &&
          await readMemoryEvidence(env,active,source.id.slice("memory:".length),source.version)
        : current.some(row => row.id === source.id && row.version === source.version);
      if (!allowed) throw new HttpError(409,"A fonte mudou durante a análise. Consulte a versão atual.","ai_core_stale_snapshot");
    }
  }
  await enforceRequestRate(request, env, "ai_core_generate", 8, [user.tenantId, user.id]);
  const resolved = await resolveAIEnv(env, user.tenantId);
  if (!resolved.OPENAI_API_KEY) throw new HttpError(503, "Provedor ainda não configurado.", "ai_not_configured");
  const requestId = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(JSON.stringify([user.tenantId, user.id, nonce.toLowerCase()])))), b => b.toString(16).padStart(2, "0")).join("");
  const start = Date.now();
  const provider=new OpenAIProvider(resolved.OPENAI_API_KEY);
  const options = { config: generationConfig(settings), provider: {
      async generate(...args:Parameters<typeof provider.generate>){
        await claimMeteredDispatch(env,user.tenantId,"openai",args[3]);
        return provider.generate(...args);
      },
    },
    ledger: new D1Ledger(env.DB, user.id), retrieval: include ? {
      async search(ctx: EvidenceContext, topic: string) {
        const base = await operational.search(ctx,topic);
        try {
          const refs = await memory.search(ctx,topic);
          return [...base,...refs.map(ref => ({ ...ref, text:minimizePublicMessage(ref.text) })).filter(ref => ref.text)];
        } catch (error) {
          if (error instanceof Error && error.message === "candidate_limit_refine_query")
            throw new HttpError(422,"Refine o tema. O limite de candidatos do Memory foi excedido.","memory_query_too_broad");
          if (error instanceof Error && error.message === "incomplete_retrieval")
            throw new HttpError(422,"A cobertura vetorial incompleta impediu a geração.","semantic_incomplete");
          throw error;
        }
      }
    } : operational, id: () => requestId,
    beforeGenerate: include || env.APP_ENV==="production" ? validateSnapshot : undefined,
    // The generation prompt receives a fixed question, including after optional embedding retrieval.
    providerQuestion: task === "briefing" ? "Elabore um briefing interno com as fontes. Identifique o que foi relatado, onde e quando, e o que tem confirmação operacional disponível. Indique as lacunas." : "Elabore um rascunho sujeito a revisão com esta fonte.",
  };
  try {
    const result = await runCore(options, { tenantId: user.tenantId, actorId: user.id }, task, query.trim());
    await validateSnapshot(result.sources);
    await audit("ai_core.generated", requestId, { model: result.model, task, usage: result.usage, latencyMs: Date.now() - start });
    return json(result, 200, headers);
  } catch (error) {
    const code = error instanceof CoreError || error instanceof HttpError ? error.code : "ai_core_error";
    await audit("ai_core.generation_failed", requestId, { task, code, latencyMs: Date.now() - start });
    if (error instanceof HttpError || (error instanceof Error && /\bfinops_(rate|budget)_unavailable\b/u.test(error.message))) throw error;
    const [status, message] = errors[code] ?? [502, "O AI Core não conseguiu entregar um resultado verificável."];
    throw new HttpError(status, message, code);
  }
}
