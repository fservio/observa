import { resolveAIEnv } from "../ai-settings";
import { requireRole, requireUser } from "../auth";
import { corsHeaders, HttpError, json, readJson } from "../http";
import { enforceRequestRate } from "../shield/worker";
import type { AuthUser, Env } from "../types";
import { generationConfig, MODELS, pilotAvailable, readPilotSettings, savePilotSettings, type Settings } from "./config";
import { CoreError, runCore, type Task } from "./core";
import { D1Ledger, listPilotUsage, reconcileRun } from "./ledger";
import { OpenAIProvider } from "./openai-provider";
import { evidenceForMention, OperationalRetrieval } from "./source";

const objectKey = /^[A-Za-z0-9_-]{1,128}$/u;
const noncePattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const errors: Record<string, [number, string]> = {
  invalid_request: [400, "Informe uma menção e um tema para análise."],
  no_authorized_evidence: [422, "Nenhuma evidência vigente e autorizada corresponde ao tema. Revise o vínculo da menção."],
  budget_or_duplicate: [409, "A execução já foi solicitada ou o orçamento disponível é insuficiente."],
  provider_timeout: [504, "A resposta da OpenAI excedeu o tempo limite. O valor ficou reservado para conciliação."],
  provider_refusal: [422, "O modelo recusou esta tarefa."],
  provider_incomplete: [502, "O provedor devolveu uma resposta incompleta."],
  provider_unavailable: [503, "O provedor está indisponível. O valor ficou reservado para conciliação."],
  unverified_reference: [422, "A resposta citou uma fonte ou trecho que não pôde ser verificado."],
  unconfirmed_fact: [422, "A resposta usou como fato um texto sem confirmação suficiente."],
};

type Audit = (action: string, id: string, meta: Record<string, unknown>) => Promise<void>;
type GenerationInput = { task?: Task; query?: string; mentionId?: string; nonce?: string; expectedUser?: string; expectedTenant?: string };

export async function aiCoreRoute(request: Request, env: Env, user: AuthUser, path: string, audit: Audit) {
  if (!path.startsWith("/api/ai-core/")) return null;
  if (env.APP_ENV !== "staging" || env.AI_CORE_ENABLED !== "true") throw new HttpError(404, "Piloto indisponível.", "ai_core_disabled");
  requireRole(user, ["platform_admin", "tenant_admin", "operator"]);
  const { method } = request;
  const headers = corsHeaders(request, env);
  if (path === "/api/ai-core/settings" && method === "GET") {
    return json({ settings: await readPilotSettings(env, user.tenantId), models: MODELS, canManage: user.role === "platform_admin" }, 200, headers);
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
  const citation = path.match(/^\/api\/ai-core\/evidence\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})$/u);
  if (citation && method === "GET") {
    const version = new URL(request.url).searchParams.get("version");
    const rows = await evidenceForMention(env, user, citation[1]);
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
  await enforceRequestRate(request, env, "ai_core_generate", 8, [user.tenantId, user.id]);
  const resolved = await resolveAIEnv(env, user.tenantId);
  if (!resolved.OPENAI_API_KEY) throw new HttpError(503, "Provedor ainda não configurado.", "ai_not_configured");
  const requestId = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(JSON.stringify([user.tenantId, user.id, nonce.toLowerCase()])))), b => b.toString(16).padStart(2, "0")).join("");
  const start = Date.now();
  const options = { config: generationConfig(settings), provider: new OpenAIProvider(resolved.OPENAI_API_KEY),
    ledger: new D1Ledger(env.DB, user.id), retrieval: new OperationalRetrieval(env, user, mentionId), id: () => requestId,
    // Free-form topics are used solely for local retrieval.
    providerQuestion: task === "briefing" ? "Elabore um briefing interno com esta fonte." : "Elabore um rascunho sujeito a revisão com esta fonte.",
  };
  try {
    const result = await runCore(options, { tenantId: user.tenantId, actorId: user.id }, task, query.trim());
    const currentUser = await requireUser(request, env);
    const latest = await evidenceForMention(env, currentUser, mentionId);
    if (currentUser.id !== user.id || currentUser.tenantId !== user.tenantId ||
        !pilotAvailable(env, currentUser) || !(await readPilotSettings(env, user.tenantId)).enabled ||
        !result.sources.every(source => latest.some(row => row.id === source.id && row.version === source.version))) {
      throw new HttpError(409, "A sessão ou a fonte mudou durante a análise. Consulte a versão atual.", "ai_core_stale_snapshot");
    }
    await audit("ai_core.generated", requestId, { model: result.model, task, usage: result.usage, latencyMs: Date.now() - start });
    return json(result, 200, headers);
  } catch (error) {
    const code = error instanceof CoreError || error instanceof HttpError ? error.code : "ai_core_error";
    await audit("ai_core.generation_failed", requestId, { task, code, latencyMs: Date.now() - start });
    if (error instanceof HttpError) throw error;
    const [status, message] = errors[code] ?? [502, "O AI Core não conseguiu entregar um resultado verificável."];
    throw new HttpError(status, message, code);
  }
}
