import {MODELS as generationModels} from "./ai-core/config";
import {semanticPrices} from "./semantic/config";
import {model as transcriptionModel} from "./voice/access";
import {customerSuccessAvailable,customerSuccessRoute} from "./customer-success";
import {finopsAvailable,finopsRoute,requireLegacyEgressAdmission} from "./finops/route";
import { pilotReporting,pilotRoute,restrictPilotPreview } from "./pilot/route";
import { executiveDemoEvidence, restrictExecutiveDemo } from "./executive-demo";
import { available as institutionalAvailable } from "./institutional/repository";
import { institutionalRoute } from "./institutional/route";
import { available as responseAvailable } from "./response/repository";
import { responseRoute } from "./response/route";
import { archiveForecast,available as forecastAvailable } from "./forecast/repository";
import { forecastRoute } from "./forecast/route";
import { dispatchRadio,radioAvailable,radioService } from "./radio/service";
import { radioDirectory } from "./radio/directory";
import { voiceRoute } from "./voice/route";
import { available as voiceAvailable } from "./voice/access";
import { failedVoiceJob,maintainVoice,runVoiceJob,voiceJobs,type VoiceJob } from "./voice/worker";
import { editorAvailable,editorRoute } from "./editor/route";
import { copilotRoute } from "./copilot/route";
import { copilotFlags } from "./copilot/access";
import { semanticAvailable, semanticRoute } from "./semantic/routes";
import { atlasAvailable, atlasRoute } from "./atlas/routes";
import { memoryAvailable, memoryRoute } from "./memory/routes";
import { radarAvailable, radarRoute } from "./radar/routes";
import { scheduleRadarTenant } from "./radar/scheduler";
import { radarExecutionAllowed } from "./radar/gateway";
import { aiCoreRoute } from "./ai-core/routes";
import { pilotAvailable } from "./ai-core/config";
import { nexusAvailable, nexusRoute } from "./nexus/routes";
import { cleanupRateWindows, enforceRequestRate, shieldFetch } from "./shield/worker";
import { assertTenant, validateEvidenceReferences } from "./shield/governance";
import { ShieldError } from "./shield/perimeter";
import { sentinelRoute } from "./sentinel/routes";
import { scanSentinel, SENTINEL_CRON } from "./sentinel/service";
import { deleteSource } from './source-deletion';
import { generateReport } from './reports';
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  hashPassword,
  requireRole,
  requireUser,
  sessionCookie,
  verifyPassword,
} from "./auth";
import { getCollectionUsageSummary, getDashboardSummary, listMentions, listMonitoringTerms, listSources } from "./data";
import { encryptCredentials, saveSharedScrapfly, sharedScrapflySettings } from "./credentials";
import { managedWebAllowed, scheduleManagedWeb } from "./managed-web";
import { managedInstagramAllowed, scheduleManagedInstagram } from "./managed-instagram";
import { createCollectionRun, dispatchJobs, recoverClassificationJobs, executeJob, listJobs, retryJob } from "./jobs";
import { listCases, caseDetail, caseAssignees, updateCase } from "./cases";
import { reviewCase, mergeCases, splitCase } from "./case-review";
import { listIncidents, incidentDetail, saveIncident, mentionIncident, linkIncident, operationalContext, draftContextValidSQL } from './incidents';
import { CLASSIFICATION_POLICY, CLASSIFICATION_POLICY_VERSION } from "./classification-policy";
import { searchConfig, publicResultUrl } from './collectors/scrapfly-search';
import { openaiSearchConfig } from './collectors/openai-search';
import { listWebDiscoveries, reviewWebDiscovery } from './web-discoveries';
import {
  classifyStoredMention,
  createSafetyIdentifier,
  normalizeAdHocClassification,
} from "./classification-service";
import { listMunicipalities } from "./geography";
import { corsHeaders, handleError, HttpError, json, readJson } from "./http";
import { classifyComplaint, testOpenAI, inspectOpenAIModels } from "./openai";
import { refreshPtax } from "./finops/ptax";
import { collectionCycle, observe, pruneObservations } from "./runtime-observations";
import { triageCachedCaptions } from "./collectors/instagram";
import { efficiencySnapshot } from "./efficiency";
import { enqueueHistoricalRecovery, processHistoricalRecovery, recoveryOverview } from "./historical-recovery";
import type { HistoricalRecoveryMessage } from "./types";
import { paidOpenAIProbe } from "./finops/probe";
import { generateMeteredMentionDraft } from "./finops/mention-draft";
import { getAISettings, saveAISettings, resolveAIEnv } from "./ai-settings";
import type { AuthUser, CollectionJobMessage, CollectionMessage, Env, UserRole } from "./types";

const ADMIN_ROLES: UserRole[] = ["platform_admin", "tenant_admin", "technician"];
const CONTENT_ROLES: UserRole[] = ["platform_admin", "tenant_admin", "operator"];


function normalizeEmail(email: string): string {
  return email.trim().toLocaleLowerCase("pt-BR");
}

function validSlug(value: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value);
}

async function audit(
  env: Env,
  user: AuthUser | null,
  tenantId: string,
  action: string,
  entityType: string,
  entityId?: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO audit_logs (id, tenant_id, user_id, action, entity_type, entity_id, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      tenantId,
      user?.id ?? null,
      action,
      entityType,
      entityId ?? null,
      JSON.stringify(metadata),
    )
    .run();
}

async function bootstrap(request: Request, env: Env): Promise<Response> {
  if (!env.BOOTSTRAP_TOKEN || request.headers.get("X-Bootstrap-Token") !== env.BOOTSTRAP_TOKEN) {
    throw new HttpError(403, "Token de inicialização inválido.", "invalid_bootstrap_token");
  }

  const existing = await env.DB.prepare("SELECT EXISTS(SELECT 1 FROM users) OR EXISTS(SELECT 1 FROM shield_bootstrap_state) AS total").first<{ total: number }>();
  if (Number(existing?.total ?? 0) > 0) {
    throw new HttpError(409, "A plataforma já possui um usuário administrador.", "already_bootstrapped");
  }

  const body = await readJson<{
    tenantName?: string;
    tenantSlug?: string;
    name?: string;
    email?: string;
    password?: string;
  }>(request);
  const tenantName = body.tenantName?.trim() ?? "";
  const tenantSlug = body.tenantSlug?.trim() ?? "";
  const name = body.name?.trim() ?? "";
  const email = normalizeEmail(body.email ?? "");
  const password = body.password ?? "";

  if (!tenantName || !name || !email.includes("@") || !validSlug(tenantSlug) || password.length < 12) {
    throw new HttpError(
      400,
      "Informe organização, slug, nome, e-mail válido e uma senha com pelo menos 12 caracteres.",
      "invalid_bootstrap_data",
    );
  }

  const tenantId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const result = await env.DB.batch([
    env.DB.prepare("INSERT INTO tenants (id, slug, name) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users) AND NOT EXISTS (SELECT 1 FROM shield_bootstrap_state)").bind(
      tenantId,
      tenantSlug,
      tenantName,
    ),
    env.DB.prepare(
      `INSERT INTO users (id, tenant_id, name, email, password_hash, role, can_approve)
       SELECT ?, ?, ?, ?, ?, 'tenant_admin', 1 WHERE EXISTS (SELECT 1 FROM tenants WHERE id = ?)`,
    ).bind(userId, tenantId, name, email, await hashPassword(password), tenantId),
    env.DB.prepare("INSERT INTO shield_bootstrap_state(singleton) SELECT 1 WHERE EXISTS (SELECT 1 FROM users WHERE id=?)").bind(userId),
  ]);
  if (!result[1].meta.changes) throw new HttpError(409, "A plataforma já foi inicializada.", "already_bootstrapped");
  await audit(env, null, tenantId, "platform.bootstrapped", "tenant", tenantId);
  return json({ tenantId, userId }, 201, corsHeaders(request, env));
}

async function login(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ email?: string; password?: string; tenantSlug?: string }>(request);
  const email = normalizeEmail(body.email ?? "");
  const tenantSlug = (body.tenantSlug ?? "observa").trim();
  await enforceRequestRate(request, env, "login_account_ip", 12, [tenantSlug, email]);
  const row = await env.DB.prepare(
    `SELECT u.id, u.password_hash, u.status, u.tenant_id
     FROM users u JOIN tenants t ON t.id = u.tenant_id
     WHERE u.email = ? AND t.slug = ? AND t.status = 'active'`,
  )
    .bind(email, tenantSlug)
    .first<{ id: string; password_hash: string; status: string; tenant_id: string }>();

  if (!row || row.status !== "active" || !(await verifyPassword(body.password ?? "", row.password_hash))) {
    throw new HttpError(401, "E-mail ou senha inválidos.", "invalid_credentials");
  }

  const token = await createSession(env, row.id);
  await env.DB.prepare("UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?")
    .bind(row.id)
    .run();
  await audit(env, null, row.tenant_id, "auth.login", "user", row.id);

  return json(
    { ok: true },
    200,
    { ...corsHeaders(request, env), "Set-Cookie": sessionCookie(token, env) },
  );
}

async function createSource(request: Request, env: Env, user: AuthUser): Promise<Response> {
  requireRole(user, ADMIN_ROLES);
  const body = await readJson<{
    type?: string;
    provider?: string;
    name?: string;
    baseUrl?: string;
    municipality?: string;
    territory?: string;
    scope?: string;
    priority?: string;
    schedule?: string;
    config?: Record<string, unknown>;
  }>(request);
  const allowedTypes = ["instagram", "news_portal", "website", "rss", "manual", "webhook"];
  const allowedProviders = ["meta", "scrapfly", "rss", "google", "native", "openai", "direct"];
  const provider = body.provider ?? (body.type === "rss" ? "rss" : "native");
  if (!body.name?.trim() || !body.type || !allowedTypes.includes(body.type) || !allowedProviders.includes(provider)) {
    throw new HttpError(400, "Informe um nome e um tipo de fonte válido.", "invalid_source");
  }

  const validMatrix: Record<string, string[]> = {
    instagram: ["meta", "scrapfly"],
    news_portal: ["rss", "scrapfly", "native", "direct"],
    website: ["google", "scrapfly", "native", "openai", "direct"],
    rss: ["rss"],
    manual: ["native"],
    webhook: ["native"],
  };
  if (!validMatrix[body.type]?.includes(provider)) {
    throw new HttpError(400, "O provedor não é compatível com o tipo de fonte.", "invalid_provider");
  }
  if (provider === 'direct' && (!body.baseUrl || !publicResultUrl(body.baseUrl))) throw new HttpError(400, 'Informe um endereço público válido para o portal.');

  const id = crypto.randomUUID();
  let sourceConfig = body.config ?? {};
  if (provider === 'openai') {
    try { sourceConfig = openaiSearchConfig(sourceConfig); } catch (e) { throw new HttpError(400, (e as Error).message); }
    if (sourceConfig.target === 'instagram') {
      const reader = await env.DB.prepare("SELECT s.id FROM sources s JOIN integration_credentials c ON c.source_id=s.id AND c.tenant_id=s.tenant_id WHERE s.id=? AND s.tenant_id=? AND s.provider='scrapfly' AND s.deleted_at IS NULL AND s.status IN ('active','error') AND c.status='configured'")
        .bind(String(sourceConfig.scrapflySourceId),user.tenantId).first();
      if (!reader) throw new HttpError(400,'Selecione uma fonte Scrapfly configurada desta empresa para ler as publicações.');
    }
  }
  if (sourceConfig.mode === 'google_search') {
    if (provider !== 'scrapfly' || body.type !== 'website') throw new HttpError(400, 'Busca Google via Scrapfly exige tipo site e provedor Scrapfly.');
    try { sourceConfig = searchConfig(sourceConfig); } catch (e) { throw new HttpError(400, (e as Error).message); }
  }
  const sharedScrapfly = provider === "scrapfly" && body.type === "instagram"
    && await env.DB.prepare("SELECT 1 FROM shared_scrapfly_credentials WHERE tenant_id=?").bind(user.tenantId).first();
  const status = ["meta", "scrapfly", "google"].includes(provider) && !sharedScrapfly ? "pending_credentials" : "active";
  await env.DB.prepare(
    `INSERT INTO sources
       (id, tenant_id, type, provider, name, base_url, municipality, territory, scope, priority,
        schedule, config_json, status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      user.tenantId,
      body.type,
      provider,
      body.name.trim(),
      body.baseUrl?.trim() || null,
      body.municipality?.trim() || null,
      body.territory?.trim() || null,
      body.scope ?? "state",
      body.priority ?? "normal",
      body.schedule ?? "three_times_daily",
      JSON.stringify(sourceConfig),
      status,
      user.id,
    )
    .run();
  await audit(env, user, user.tenantId, "source.created", "source", id, { type: body.type, provider });
  return json({ id, status }, 201, corsHeaders(request, env));
}

async function startCollection(request: Request, env: Env, user: AuthUser): Promise<Response> {
  requireRole(user, ADMIN_ROLES.concat("operator"));
  const sourceId = new URL(request.url).searchParams.get('sourceId') ?? undefined;
  const result = await createCollectionRun(env, user.tenantId, user.id, "manual", sourceId);
  await audit(env, user, user.tenantId, "collection.requested", "collection_run", result.runId);
  return json(result, 202, corsHeaders(request, env));
}

async function configureDirectSource(request: Request, env: Env, user: AuthUser, sourceId: string): Promise<Response> {
  requireRole(user, ADMIN_ROLES);
  const source = await env.DB.prepare('SELECT type FROM sources WHERE id=? AND tenant_id=? AND deleted_at IS NULL').bind(sourceId,user.tenantId).first<{type:string}>();
  if (!source) throw new HttpError(404, 'Fonte não encontrada.');
  if (!['rss','website','news_portal'].includes(source.type)) throw new HttpError(400, 'Esta fonte não é um portal.');
  const body=await readJson<{baseUrl?:string;config?:Record<string,unknown>;status?:string}>(request);
  const url=body.baseUrl?publicResultUrl(body.baseUrl):null;
  if(!url || !['active','paused','error'].includes(body.status??'active')) throw new HttpError(400,'Endereço ou situação inválidos.');
  await env.DB.prepare("UPDATE sources SET type='news_portal',provider='direct',base_url=?,config_json=?,status=?,last_error=CASE WHEN ?='error' THEN last_error ELSE NULL END WHERE id=? AND tenant_id=?")
    .bind(url,JSON.stringify(body.config??{}),body.status??'active',body.status??'active',sourceId,user.tenantId).run();
  await audit(env,user,user.tenantId,'source.direct_configured','source',sourceId,{status:body.status??'active'});
  return json({id:sourceId,status:body.status??'active'},200,corsHeaders(request,env));
}

async function createMonitoringTerm(request: Request, env: Env, user: AuthUser): Promise<Response> {
  requireRole(user, ADMIN_ROLES.concat("operator"));
  const body = await readJson<{
    term?: string;
    action?: string;
    matchType?: string;
    channels?: string[];
    municipality?: string;
    territory?: string;
    priority?: string;
  }>(request);
  const term = body.term?.trim() ?? "";
  const action = body.action ?? "include";
  const matchType = body.matchType ?? "contains";
  const priority = body.priority ?? "normal";
  const channels = (body.channels ?? ["all"]).filter((channel) => typeof channel === "string" && channel.trim());
  if (term.length < 2 || term.length > 120 || !["include", "exclude"].includes(action) ||
      !["contains", "phrase"].includes(matchType) || !["critical", "high", "normal", "low"].includes(priority)) {
    throw new HttpError(400, "Regra de monitoramento inválida.", "invalid_monitoring_term");
  }
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(
      `INSERT INTO monitoring_terms
       (id, tenant_id, term, action, match_type, channels_json, municipality, territory, priority, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id, user.tenantId, term, action, matchType, JSON.stringify(channels.length ? channels : ["all"]),
      body.municipality?.trim() || null, body.territory?.trim() || null, priority, user.id,
    ).run();
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE")) {
      throw new HttpError(409, "Este termo já está cadastrado.", "duplicate_monitoring_term");
    }
    throw error;
  }
  await audit(env, user, user.tenantId, "monitoring_term.created", "monitoring_term", id, { action, channels });
  return json({ id, status: "active" }, 201, corsHeaders(request, env));
}

async function updateMonitoringTerm(
  request: Request,
  env: Env,
  user: AuthUser,
  termId: string,
): Promise<Response> {
  requireRole(user, ADMIN_ROLES.concat("operator"));
  const body = await readJson<{ status?: string; priority?: string; channels?: string[] }>(request);
  if (body.channels && (!Array.isArray(body.channels) || !body.channels.length || body.channels.some(c=>!['all','instagram','web','rss','google'].includes(c)))) {
    throw new HttpError(400, 'Canais inválidos.', 'invalid_term_channels');
  }
  if (body.status && !["active", "paused"].includes(body.status)) {
    throw new HttpError(400, "Situação inválida.", "invalid_term_status");
  }
  if (body.priority && !["critical", "high", "normal", "low"].includes(body.priority)) {
    throw new HttpError(400, "Prioridade inválida.", "invalid_term_priority");
  }
  const result = await env.DB.prepare(
    `UPDATE monitoring_terms SET status = COALESCE(?, status), priority = COALESCE(?, priority), channels_json = COALESCE(?,channels_json),
     updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?`,
  ).bind(body.status ?? null, body.priority ?? null, body.channels ? JSON.stringify(body.channels) : null, termId, user.tenantId).run();
  if (!result.meta.changes) throw new HttpError(404, "Termo não encontrado.", "term_not_found");
  await audit(env, user, user.tenantId, "monitoring_term.updated", "monitoring_term", termId, body);
  return json({ updated: true }, 200, corsHeaders(request, env));
}

async function saveSourceCredentials(
  request: Request,
  env: Env,
  user: AuthUser,
  sourceId: string,
): Promise<Response> {
  requireRole(user, ADMIN_ROLES);
  const source = await env.DB.prepare(
    "SELECT id, type, provider, name FROM sources WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL",
  )
    .bind(sourceId, user.tenantId)
    .first<{ id: string; type: string; provider: string; name: string }>();
  if (!source) throw new HttpError(404, "Fonte não encontrada.", "source_not_found");
  if (source.provider === 'openai') throw new HttpError(400, 'A busca reutiliza a chave de Configurações de IA; não cadastre credenciais por fonte.');

  const body = await readJson<{
    label?: string;
    credentials?: Record<string, string>;
  }>(request);
  const credentials = Object.fromEntries(
    Object.entries(body.credentials ?? {}).filter(([, value]) => typeof value === "string" && value.trim()),
  );
  if (Object.keys(credentials).length === 0) {
    throw new HttpError(400, "Informe ao menos uma credencial.", "missing_credentials");
  }

  const encrypted = await encryptCredentials(env, user.tenantId, sourceId, credentials);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO integration_credentials
       (id, tenant_id, source_id, provider, label, ciphertext, initialization_vector, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, source_id) DO UPDATE SET
         label = excluded.label,
         ciphertext = excluded.ciphertext,
         initialization_vector = excluded.initialization_vector,
         status = 'configured',
         last_validated_at = NULL,
         updated_at = CURRENT_TIMESTAMP`,
    ).bind(
      crypto.randomUUID(),
      user.tenantId,
      sourceId,
      source.provider,
      body.label?.trim() || source.name,
      encrypted.ciphertext,
      encrypted.initializationVector,
      user.id,
    ),
    env.DB.prepare(
      "UPDATE sources SET credential_ref = ?, status = 'active', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tenant_id = ?",
    ).bind(`vault:${sourceId}`, sourceId, user.tenantId),
  ]);
  await audit(env, user, user.tenantId, "source.credentials_updated", "source", sourceId, {
    provider: source.provider,
    fields: Object.keys(credentials),
  });
  return json({ configured: true, status: "configured" }, 200, corsHeaders(request, env));
}

async function runClassification(request: Request, env: Env, user: AuthUser): Promise<Response> {
  requireRole(user, CONTENT_ROLES);
  requireLegacyEgressAdmission(env);
  const body = await readJson<{ content?: string; mentionId?: string }>(request);
  if (body.mentionId) {
    const result = await classifyStoredMention(env, user.tenantId, body.mentionId, user.id);
    await audit(env, user, user.tenantId, "mention.classified", "mention", body.mentionId, {
      severity: result.severity,
      pressureLevel: result.pressureLevel,
      caseId: result.caseId,
    });
    return json(result, 200, corsHeaders(request, env));
  }
  if (!body.content?.trim()) {
    throw new HttpError(400, "Informe o conteúdo que será classificado.", "missing_content");
  }
  const started = Date.now();
  try {
    const result = await classifyComplaint(
      await resolveAIEnv(env, user.tenantId),
      await createSafetyIdentifier(user.tenantId, user.id),
      body.content,
    );
    const classification = normalizeAdHocClassification(result.data);
    const runId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO ai_runs
       (id, tenant_id, user_id, task, model, prompt_version, input_reference, output_json,
        status, input_tokens, output_tokens, latency_ms)
       VALUES (?, ?, ?, 'classify_mention', ?, ?, ?, ?, 'completed', ?, ?, ?)`,
    )
      .bind(
        runId,
        user.tenantId,
        user.id,
        result.model,
        CLASSIFICATION_POLICY_VERSION,
        body.mentionId ?? null,
        JSON.stringify(classification),
        result.usage?.input_tokens ?? null,
        result.usage?.output_tokens ?? null,
        Date.now() - started,
      )
      .run();
    return json({ ...classification, aiRunId: runId }, 200, corsHeaders(request, env));
  } catch (error) {
    await env.DB.prepare(
      `INSERT INTO ai_runs
       (id, tenant_id, user_id, task, model, prompt_version, input_reference, status, latency_ms, error_message)
       VALUES (?, ?, ?, 'classify_mention', ?, ?, ?, 'failed', ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        user.tenantId,
        user.id,
        env.OPENAI_MODEL,
        CLASSIFICATION_POLICY_VERSION,
        body.mentionId ?? null,
        Date.now() - started,
        error instanceof Error ? error.message : "Unknown error",
      )
      .run();
    throw error;
  }
}

async function runDraft(request: Request, env: Env, user: AuthUser): Promise<Response> {
  requireRole(user, CONTENT_ROLES);
  if (env.APP_ENV === "production") await enforceRequestRate(request,env,"mention_draft",6,[user.tenantId,user.id]);
  const body = await readJson<{
    mentionId?: string;
    mention?: string;
    format?: string;
    verifiedContext?: string[];
    knowledge?: Array<{ title: string; excerpt: string }>;
  }>(request);
  if (typeof body.mentionId !== "string" || !["instagram_comment", "press_note", "release"].includes(body.format ?? "")) {
    throw new HttpError(400, "Informe o conteúdo e o formato da resposta.", "invalid_draft_request");
  }
  const mention = await env.DB.prepare("SELECT content, tenant_id FROM mentions WHERE id = ? AND tenant_id = ? AND status <> 'dismissed'")
    .bind(body.mentionId, user.tenantId).first<{ content: string; tenant_id: string }>();
  if (!mention) throw new HttpError(404, "Menção não encontrada.", "mention_not_found");
  const started = Date.now();
  assertTenant(user, mention.tenant_id);
  const context = await operationalContext(env, user.tenantId, body.mentionId);
  const evidence = context.map(item => ({ id: String(item.id), tenantId: user.tenantId, text: String(item.public_message), status: "verified" as const }));
  const runId = crypto.randomUUID();
  const result = env.APP_ENV === "production" && context.length === 0
    ? {
      data: {
        response: body.format === "instagram_comment"
          ? "Agradecemos por compartilhar. Consulte os canais oficiais da concessionária para verificar as informações aplicáveis ao seu caso."
          : "As informações divulgadas requerem verificação. Detalhes e orientações devem ser confirmados pelos canais oficiais da concessionária.",
        confirmedFacts: [], unconfirmedPoints: ["Não há confirmação operacional vinculada a esta publicação."],
        warnings: ["Modelo de resposta inicial. Inclua detalhes somente após confirmação operacional."], sourcesUsed: [],
      },
      model: "template:initial-response", usage: undefined,
    }
    : await generateMeteredMentionDraft(await resolveAIEnv(env, user.tenantId), user, await createSafetyIdentifier(user.tenantId, user.id), {
      mention: mention.content,
      format: body.format!,
      // Verified context comes exclusively from the database, never from client facts.
      verifiedContext: context.map(({id, municipality, affected_areas_json, public_message}) =>
        JSON.stringify({id, municipality, affected_areas_json, public_message})),
      knowledge: [],
    }, "mention-draft:" + runId);
  const output = result.data;
  const lists = [output?.confirmedFacts, output?.unconfirmedPoints, output?.warnings, output?.sourcesUsed];
  if (typeof output?.response !== "string" || !output.response.trim() || output.response.length > 20_000 ||
      lists.some(values => !Array.isArray(values) || values.length > 20 || values.some(value => typeof value !== "string" || value.length > 4000))) {
    throw new ShieldError(422, "invalid_ai_output");
  }
  const references = output.sourcesUsed;
  if (references.length === 0 && output.confirmedFacts.length > 0) {
    throw new ShieldError(422, "invalid_references");
  }
  if (references.length) validateEvidenceReferences(user, references, evidence);
  const draftId = crypto.randomUUID();
  await env.DB.batch([env.DB.prepare(
    `INSERT INTO ai_runs
     (id, tenant_id, user_id, task, model, prompt_version, output_json, status,
      input_tokens, output_tokens, latency_ms)
     VALUES (?, ?, ?, 'draft_response', ?, 'response-v2-incidents', ?, 'completed', ?, ?, ?)`,
  )
    .bind(
      runId,
      user.tenantId,
      user.id,
      result.model,
      JSON.stringify(result.data),
      result.usage?.input_tokens ?? null,
      result.usage?.output_tokens ?? null,
      Date.now() - started,
    ), env.DB.prepare(`INSERT INTO mention_response_drafts (id, tenant_id, mention_id, ai_run_id, format, content, created_by, operational_context_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(draftId, user.tenantId, body.mentionId, runId, body.format!, result.data.response, user.id, JSON.stringify(context))]);
  return json({ ...result.data, aiRunId: runId, draftId, status: "draft" }, 200, corsHeaders(request, env));
}

async function route(request: Request, env: Env, measured?: (tenant:string)=>void): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/u, "") || "/";
  // Assets and /bi are served by the asset binding before this handler.
  if (path !== "/api" && !path.startsWith("/api/")) return new Response(null, { status: 404 });

  const executiveDemo=restrictExecutiveDemo(request,env,path);
  restrictPilotPreview(request,env,path);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  if (request.method === "GET" && path === "/api/health") {
    return json({ status: "ok", environment: env.APP_ENV }, 200, corsHeaders(request, env));
  }
  if (request.method === "POST" && path === "/api/auth/bootstrap") return bootstrap(request, env);
  if (request.method === "POST" && path === "/api/auth/login") return login(request, env);

  const internalRadio=executiveDemo?null:await radioService(request,env,path);
  if(internalRadio) return internalRadio;
  const user = await requireUser(request, env);
  const expectedContext = request.headers.get("X-Observa-Context");
  if (expectedContext !== null && expectedContext !== encodeURIComponent(JSON.stringify([user.tenantId, user.id]))) {
    throw new HttpError(403, "A sessão mudou. Reabra o Observa para continuar.", "session_context_changed");
  }
  if (request.method==="GET") measured?.(user.tenantId);
  if (path==="/api/operations/navigation" && request.method==="POST") {
    await enforceRequestRate(request,env,"navigation_sample",12,[user.tenantId,user.id]);
    const data=await readJson<{lcpMs?:number}>(request);
    if (!Number.isSafeInteger(data?.lcpMs)||data.lcpMs! < 0||data.lcpMs! > 3600000)
      throw new HttpError(400,"Tempo de navegação inválido.");
    await observe(env,user.tenantId,"lcp",data.lcpMs!);
    return new Response(null,{status:204,headers:corsHeaders(request,env)});
  }
  if (path === "/api/executive-demo/evidence" && request.method === "GET") {
    if (!executiveDemo) throw new HttpError(404, "Jornada executiva indisponível.");
    return json(await executiveDemoEvidence(env,user.tenantId),200,corsHeaders(request,env));
  }
  const sentinel = await sentinelRoute(request, env, user, path);
  if (sentinel) return sentinel;
  const nexus = await nexusRoute(request, env, user, path);
  if (nexus) return nexus;
  const pilot = await aiCoreRoute(request, env, user, path, (action, id, metadata) =>
    audit(env, user, user.tenantId, action, "ai_core", id, metadata));
  if (pilot) return pilot;
  const radar = await radarRoute(request,env,user,path);
  if (radar) return radar;
  const memory = await memoryRoute(request,env,user,path);
  if (memory) return memory;
  const atlas = await atlasRoute(request,env,user,path);
  if (atlas) return atlas;
  const semantic = await semanticRoute(request,env,user,path);
  if (semantic) return semantic;
  const customerSuccess=await customerSuccessRoute(request,env,user,path);
  if(customerSuccess)return customerSuccess;
  const finops=await finopsRoute(request,env,user,path);
  if(finops)return finops;
  const pilotPanel=await pilotRoute(request,env,user,path);
  if(pilotPanel) return pilotPanel;
  const institution=await institutionalRoute(request,env,user,path);
  if(institution) return institution;
  const response=await responseRoute(request,env,user,path);
  if(response) return response;
  const forecast=await forecastRoute(request,env,user,path);
  if(forecast) return forecast;
  const radio=await radioDirectory(request,env,user,path);
  if(radio) return radio;
  const voice = await voiceRoute(request,env,user,path);
  if (voice) return voice;
  const editor = await editorRoute(request,env,user,path,(action,id,metadata)=>audit(env,user,user.tenantId,action,"editor",id,metadata));
  if (editor) return editor;
  const copilot = await copilotRoute(request,env,user,path,(action,id,metadata)=>audit(env,user,user.tenantId,action,"copilot",id,metadata));
  if (copilot) return copilot;
  const offsetValue = Number(url.searchParams.get('offset') ?? 0);
  const offset = Number.isSafeInteger(offsetValue) && offsetValue >= 0 ? Math.min(offsetValue, 100000) : 0;
  if (path === '/api/incidents' && request.method === 'GET') return json(await listIncidents(env, user.tenantId, (url.searchParams.get('search') ?? '').slice(0, 200), url.searchParams.get('status') ?? '', url.searchParams.get('city') ?? '', offset), 200, corsHeaders(request, env));
  if (path === '/api/incidents' && request.method === 'POST') return json(await saveIncident(env, user, null, await readJson(request)), 201, corsHeaders(request, env));
  const incidentMatch = path.match(/^\/api\/incidents\/([^/]+)$/u);
  if (incidentMatch && request.method === 'GET') return json(await incidentDetail(env, user.tenantId, incidentMatch[1]), 200, corsHeaders(request, env));
  if (incidentMatch && request.method === 'PATCH') return json(await saveIncident(env, user, incidentMatch[1], await readJson(request)), 200, corsHeaders(request, env));
  const mentionIncidentMatch = path.match(/^\/api\/mentions\/([^/]+)\/incident$/u);
  if (mentionIncidentMatch && request.method === 'GET') return json(await mentionIncident(env, user.tenantId, mentionIncidentMatch[1]), 200, corsHeaders(request, env));
  if (mentionIncidentMatch && request.method === 'POST') return json(await linkIncident(env, user, mentionIncidentMatch[1], await readJson(request)), 200, corsHeaders(request, env));
  if (path === '/api/cases' && request.method === 'GET') {
    return json(await listCases(env, user.tenantId, url.searchParams.get('status'), (url.searchParams.get('search') ?? '').slice(0, 200), offset), 200, corsHeaders(request, env));
  }
  if (path === '/api/cases/assignees' && request.method === 'GET') {
    return json({ items: await caseAssignees(env, user.tenantId) }, 200, corsHeaders(request, env));
  }
  const reviewMatch = path.match(/^\/api\/cases\/([^/]+)\/(review|merge|split)$/u);
  if (reviewMatch && request.method === 'POST') {
    requireRole(user, CONTENT_ROLES);
    const action = { review: reviewCase, merge: mergeCases, split: splitCase }[reviewMatch[2] as 'review' | 'merge' | 'split'];
    return json(await action(env, user, reviewMatch[1], await readJson(request)), 200, corsHeaders(request, env));
  }
  const caseMatch = path.match(/^\/api\/cases\/([^/]+)$/u);
  if (caseMatch && request.method === 'GET') return json(await caseDetail(env, user.tenantId, caseMatch[1]), 200, corsHeaders(request, env));
  if (caseMatch && request.method === 'PATCH') {
    requireRole(user, CONTENT_ROLES);
    return json(await updateCase(env, user, caseMatch[1], await readJson(request)), 200, corsHeaders(request, env));
  }
  if (path === '/api/operations/efficiency' && request.method === 'GET') {
    requireRole(user, ["platform_admin","tenant_admin","director"]);
    await enforceRequestRate(request,env,"efficiency_read",20,[user.tenantId,user.id]);
    return json(await efficiencySnapshot(env,user.tenantId),200,corsHeaders(request,env));
  }
  if (path === '/api/operations/instagram-recovery' && request.method === 'POST') {
    requireRole(user,["platform_admin","tenant_admin"]);
    await enforceRequestRate(request,env,"instagram_recovery",3,[user.tenantId,user.id]);
    const result=await scheduleManagedInstagram(env,user.tenantId,true);
    await audit(env,user,user.tenantId,"instagram.recovery_scheduled","tenant",user.tenantId,{queued:result.queued});
    return json(result,200,corsHeaders(request,env));
  }
  if (path === '/api/operations/historical-recovery') {
    requireRole(user, ["platform_admin","tenant_admin"]);
    await enforceRequestRate(request,env,"historical_recovery",12,[user.tenantId,user.id]);
    if (request.method==="GET") return json(await recoveryOverview(env,user.tenantId),200,corsHeaders(request,env));
    if (request.method==="POST") return json(await enqueueHistoricalRecovery(env,user.tenantId),202,corsHeaders(request,env));
    throw new HttpError(405,"Método indisponível.");
  }
  if (path === '/api/operations/jobs' && request.method === 'GET') return json(await listJobs(env, user.tenantId, offset), 200, corsHeaders(request, env));
  const jobHistoryMatch = path.match(/^\/api\/operations\/jobs\/([^/]+)\/history$/u);
  if (jobHistoryMatch && request.method === 'GET') {
    const items = await env.DB.prepare(`SELECT attempt, outcome, error, created_at FROM (
        SELECT attempt, outcome, error, created_at FROM work_job_attempts WHERE job_id=?1 AND tenant_id=?2
        UNION ALL
        SELECT a.attempt, CASE WHEN a.outcome IN ('classified','human_review_required','evidence_unverified') THEN 'completed'
          WHEN a.outcome='started' THEN 'started' ELSE 'failed' END, a.outcome,
          COALESCE(datetime(a.finished_ms / 1000,'unixepoch'),j.updated_at)
        FROM work_jobs j JOIN historical_recovery_items r ON r.tenant_id=j.tenant_id AND r.mention_id=j.mention_id
        JOIN historical_recovery_attempts a ON a.tenant_id=r.tenant_id AND a.mention_id=r.mention_id
        WHERE j.id=?1 AND j.tenant_id=?2 AND r.source_mode='radar'
      ) ORDER BY created_at DESC, attempt DESC LIMIT 100`)
      .bind(decodeURIComponent(jobHistoryMatch[1]), user.tenantId).all();
    return json({ items: items.results }, 200, corsHeaders(request, env));
  }
  if (path === '/api/operations/recover' && request.method === 'POST') {
    requireRole(user, ADMIN_ROLES.concat('operator'));
    await recoverClassificationJobs(env, user.tenantId);
    const result = await dispatchJobs(env, user.tenantId);
    await audit(env, user, user.tenantId, 'jobs.recovered', 'tenant', user.tenantId, result);
    return json(result, 200, corsHeaders(request, env));
  }
  const retryMatch = path.match(/^\/api\/operations\/jobs\/([^/]+)\/retry$/u);
  if (retryMatch && request.method === 'POST') {
    requireRole(user, ADMIN_ROLES.concat('operator'));
    const result = await retryJob(env, user.tenantId, decodeURIComponent(retryMatch[1]));
    await audit(env, user, user.tenantId, 'job.retried', 'job', decodeURIComponent(retryMatch[1]));
    return json(result, 200, corsHeaders(request, env));
  }
  const latestDraftMatch = path.match(/^\/api\/mentions\/([^/]+)\/draft$/u);
  if (latestDraftMatch && request.method === "GET") {
    const draft = await env.DB.prepare(`SELECT d.id AS draftId, d.content AS response, d.status, d.format,
      d.ai_run_id AS aiRunId, r.output_json, ${draftContextValidSQL('d')} AS context_valid FROM mention_response_drafts d
      JOIN ai_runs r ON r.id = d.ai_run_id AND r.tenant_id = d.tenant_id
      WHERE d.tenant_id = ? AND d.mention_id = ? ORDER BY d.created_at DESC, d.rowid DESC LIMIT 1`)
      .bind(user.tenantId, latestDraftMatch[1]).first<{ draftId: string; response: string; status: string; format: string; aiRunId: string; output_json: string; context_valid: number }>();
    if (!draft) return json({ draft: null }, 200, corsHeaders(request, env));
    const { output_json, context_valid, ...fields } = draft;
    const original = JSON.parse(output_json) as { warnings?: string[]; unconfirmedPoints?: string[] };
    return json({ draft: { ...fields, status: context_valid ? fields.status : 'draft', warnings: [...(original.warnings ?? []), ...(context_valid ? [] : ['O contexto operacional mudou ou venceu. Gere uma nova sugestão antes de aprovar.'])], unconfirmedPoints: original.unconfirmedPoints ?? [] } }, 200, corsHeaders(request, env));
  }
  const validateDraftMatch = path.match(/^\/api\/drafts\/([^/]+)\/validation$/u);
  if (validateDraftMatch && request.method === 'GET') {
    const draft = await env.DB.prepare(`SELECT content, status = 'approved' AND ${draftContextValidSQL('d')} AS valid
      FROM mention_response_drafts d WHERE id = ? AND tenant_id = ?`).bind(validateDraftMatch[1], user.tenantId).first<{ content: string; valid: number }>();
    if (!draft) throw new HttpError(404, 'Rascunho não encontrado.');
    return json({ content: draft.content, valid: Boolean(draft.valid) }, 200, corsHeaders(request, env));
  }
  const approveDraftMatch = path.match(/^\/api\/drafts\/([^/]+)\/approve$/u);
  if (approveDraftMatch && request.method === "POST") {
    requireRole(user, CONTENT_ROLES);
    const body = await readJson<{ content?: unknown }>(request);
    if (typeof body.content !== "string" || !body.content.trim() || body.content.length > 20_000) {
      throw new HttpError(400, "Revise um texto entre 1 e 20.000 caracteres.", "invalid_draft_content");
    }
    const draft = await env.DB.prepare("SELECT content, status FROM mention_response_drafts WHERE id = ? AND tenant_id = ?")
      .bind(approveDraftMatch[1], user.tenantId).first<{ content: string; status: string }>();
    if (!draft) throw new HttpError(404, "Rascunho não encontrado.", "draft_not_found");
    if (!user.canApprove) throw new ShieldError(403, "approval_required");
    const approved = await env.DB.prepare(`UPDATE mention_response_drafts SET content = ?, status = 'approved', approved_by = ?, approved_at = CURRENT_TIMESTAMP
      WHERE id = ? AND tenant_id = ? AND content = ? AND status = ? AND status = 'draft'
        AND EXISTS (SELECT 1 FROM users WHERE id = ? AND tenant_id = mention_response_drafts.tenant_id
          AND status = 'active' AND can_approve = 1 AND role IN ('platform_admin','tenant_admin','operator'))
        AND ${draftContextValidSQL('mention_response_drafts')}`).bind(body.content.trim(), user.id, approveDraftMatch[1], user.tenantId, draft.content, draft.status, user.id).run();
    if (!approved.meta.changes) throw new HttpError(409, 'O contexto operacional mudou ou venceu. Gere uma nova sugestão antes de aprovar.');
    await audit(env, user, user.tenantId, "draft.approved", "draft", approveDraftMatch[1], {});
    return json({ status: "approved", content: body.content.trim() }, 200, corsHeaders(request, env));
  }
  if (path === "/api/settings/openai" || path === "/api/settings/openai/test") {
    requireRole(user, ADMIN_ROLES);
    if (request.method === "GET" && path === "/api/settings/openai") {
      return json(await getAISettings(env, user.tenantId), 200, corsHeaders(request, env));
    }
    if (request.method === "POST" && path === "/api/settings/openai") {
      const result = await saveAISettings(env, user.tenantId, user.id, await readJson(request));
      await audit(env, user, user.tenantId, "ai.settings_updated", "tenant", user.tenantId, { model: result.model, enabled: result.enabled });
      return json(result, 200, corsHeaders(request, env));
    }
    if (request.method === "POST" && path === "/api/settings/openai/test") {
      const resolved=await resolveAIEnv(env,user.tenantId);
      if(env.APP_ENV==="production"){
        await enforceRequestRate(request,env,"openai_catalog",5,[user.tenantId,user.id]);
        const { probe } = await readJson<{probe?: unknown}>(request);
        if (probe !== undefined) {
          requireRole(user, ["platform_admin", "tenant_admin"]);
          if (probe !== "text" && probe !== "embedding") throw new HttpError(400,"Tipo de teste inválido.");
          const checked = await paidOpenAIProbe(resolved, user, probe);
          await audit(env,user,user.tenantId,"ai.paid_probe", "tenant", user.tenantId, {...checked,probe});
          return json(checked,200,corsHeaders(request,env));
        }
        const models=[resolved.OPENAI_MODEL,...generationModels.map(row=>row.id),...Object.keys(semanticPrices),transcriptionModel];
        const result=await inspectOpenAIModels(resolved,models);
        await audit(env,user,user.tenantId,"ai.catalog_checked","tenant",user.tenantId,{available:result.availableModels,selectedAvailable:result.selectedAvailable});
        return json(result,200,corsHeaders(request,env));
      }
      const result=await testOpenAI(resolved);
      await audit(env,user,user.tenantId,"ai.connection_tested","tenant",user.tenantId,{model:result.model});
      return json(result,200,corsHeaders(request,env));
    }
  }
  if (request.method === "POST" && path === "/api/auth/logout") {
    await deleteSession(request, env);
    return json(
      { ok: true },
      200,
      { ...corsHeaders(request, env), "Set-Cookie": clearSessionCookie(env) },
    );
  }
  if (request.method === "GET" && path === "/api/auth/me") {
    if(executiveDemo) return json({user:{...user,canApprove:false,executiveDemo:true}},200,corsHeaders(request,env));
    return json({ user: { ...user, nexusAvailable: nexusAvailable(env, user), aiCoreAvailable: pilotAvailable(env, user), radarAvailable:radarAvailable(env,user), memoryAvailable:memoryAvailable(env), atlasAvailable:atlasAvailable(env), semanticAvailable:semanticAvailable(env), copilotAvailable:copilotFlags(env).available, editorAvailable:editorAvailable(env),voiceAvailable:voiceAvailable(env),radioAvailable:radioAvailable(env)&&ADMIN_ROLES.includes(user.role),forecastAvailable:forecastAvailable(env),responseAvailable:responseAvailable(env),institutionalAvailable:institutionalAvailable(env),pilotAvailable:pilotReporting(env,user),finopsAvailable:finopsAvailable(env,user),customerSuccessAvailable:customerSuccessAvailable(env,user) } }, 200, corsHeaders(request, env));
  }
  if (request.method === "GET" && path === "/api/reports") {
    const report=await generateReport(env,user.tenantId,url.searchParams.get("days"),url.searchParams.get("kind"));
    if(executiveDemo) report.notes.unshift("Demonstração executiva com dados sintéticos.");
    return json(report,200,{...corsHeaders(request,env),"Cache-Control":"no-store"});
  }
  if (request.method === "GET" && path === "/api/dashboard") {
    const expectedTenant = url.searchParams.get("expectedTenant");
    if (expectedTenant !== null && expectedTenant !== user.tenantId) {
      throw new HttpError(403, "A organização da sessão mudou. Reabra o Observa para continuar.", "dashboard_session_changed");
    }
    return json(
      await getDashboardSummary(env, user.tenantId, url.searchParams.get("days"), {
        channel: url.searchParams.get('channel') ?? undefined,
        territory: url.searchParams.get('territory') ?? undefined,
        category: url.searchParams.get('category') ?? undefined,
      }),
      200,
      { ...corsHeaders(request, env), 'Cache-Control': 'no-store' },
    );
  }
  if (request.method === "GET" && path === "/api/mentions") {
    const view = url.searchParams.get("view");
    if (view !== null && view !== "intelligence" && view !== "triage") {
      throw new HttpError(400, "Visão de monitoramento inválida.", "invalid_monitoring_view");
    }
    return json(
      { items: await listMentions(env, user.tenantId, url.searchParams.get("limit"), view) },
      200,
      corsHeaders(request, env),
    );
  }
  if (request.method === "GET" && path === "/api/classification/policy") {
    return json(CLASSIFICATION_POLICY, 200, corsHeaders(request, env));
  }
  if (request.method === "GET" && path === "/api/municipalities") {
    return json({ items: await listMunicipalities(env) }, 200, corsHeaders(request, env));
  }
  if (request.method === "GET" && path === "/api/collection/usage") {
    return json(await getCollectionUsageSummary(env, user.tenantId, url.searchParams.get("days")), 200, corsHeaders(request, env));
  }
  if (request.method === "GET" && path === "/api/sources") {
    return json({ items: await listSources(env, user.tenantId) }, 200, corsHeaders(request, env));
  }
  if (request.method === "POST" && path === "/api/sources") return createSource(request, env, user);
  const deleteSourceMatch=path.match(/^\/api\/sources\/([^/]+)$/u);
  if(request.method==='DELETE'&&deleteSourceMatch){
    requireRole(user,ADMIN_ROLES);
    return json(await deleteSource(env,user.tenantId,deleteSourceMatch[1],user.id),200,corsHeaders(request,env));
  }
  const directMatch=path.match(/^\/api\/sources\/([^/]+)\/direct$/u);
  if(request.method==='PUT'&&directMatch)return configureDirectSource(request,env,user,directMatch[1]);
  if (request.method === 'GET' && path === '/api/web-discoveries') {
    return json({ items: await listWebDiscoveries(env, user.tenantId, url.searchParams.get('status') ?? 'pending') }, 200, corsHeaders(request, env));
  }
  const discoveryMatch = path.match(/^\/api\/web-discoveries\/([^/]+)\/review$/u);
  if (request.method === 'POST' && discoveryMatch) {
    const result = await reviewWebDiscovery(env, user, discoveryMatch[1]!, await readJson(request));
    await dispatchJobs(env, user.tenantId);
    return json(result, 200, corsHeaders(request, env));
  }
  if (path === "/api/integrations/scrapfly/instagram") {
    requireRole(user, ["platform_admin", "tenant_admin"]);
    if (request.method === "GET") return json(await sharedScrapflySettings(env, user.tenantId), 200, corsHeaders(request, env));
    if (request.method === "PUT") return json(await saveSharedScrapfly(env, user.tenantId, user.id, await readJson(request)), 200, corsHeaders(request, env));
    throw new HttpError(405, "Método indisponível.");
  }
  const credentialMatch = path.match(/^\/api\/sources\/([^/]+)\/credentials$/u);
  if (request.method === "POST" && credentialMatch) {
    return saveSourceCredentials(request, env, user, credentialMatch[1]);
  }
  if (request.method === "GET" && path === "/api/monitoring-terms") {
    return json({ items: await listMonitoringTerms(env, user.tenantId) }, 200, corsHeaders(request, env));
  }
  if (request.method === "POST" && path === "/api/monitoring-terms") {
    return createMonitoringTerm(request, env, user);
  }
  const termMatch = path.match(/^\/api\/monitoring-terms\/([^/]+)$/u);
  if (request.method === "PATCH" && termMatch) {
    return updateMonitoringTerm(request, env, user, termMatch[1]);
  }
  if (request.method === "POST" && path === "/api/collection/run") return startCollection(request, env, user);
  if (request.method === "POST" && path === "/api/ai/classify") return runClassification(request, env, user);
  if (request.method === "POST" && path === "/api/ai/draft") return runDraft(request, env, user);

  throw new HttpError(404, "Rota não encontrada.", "not_found");
}

async function scheduleCollections(env: Env, collect = true, tick?:number): Promise<void> {
  if (env.COLLECTION_ENABLED !== "true" && !radarExecutionAllowed(env) && !managedInstagramAllowed(env) && !managedWebAllowed(env)) return;
  const tenants = await env.DB.prepare("SELECT id FROM tenants WHERE status = 'active'").all<{ id: string }>();
  let failed=false;
  for (const tenant of tenants.results) {
    try {
      const legacy=collect && env.COLLECTION_ENABLED==="true";
      const planners:Record<string,()=>Promise<unknown>>=legacy ? {
        collection:()=>createCollectionRun(env,tenant.id,null,"scheduled")
      } : {
        rss:()=>scheduleRadarTenant(env,tenant.id),
        instagram:()=>scheduleManagedInstagram(env,tenant.id),
        web:()=>scheduleManagedWeb(env,tenant.id)
      };
      planners.classification=()=>recoverClassificationJobs(env,tenant.id);
      if(managedInstagramAllowed(env)) planners.cachedCaptions=()=>triageCachedCaptions(env,tenant.id);
      const ok=await collectionCycle(env,tenant.id,tick,planners,()=>legacy?Promise.resolve():dispatchJobs(env,tenant.id));
      if(!ok) failed=true;
    } catch { failed=true; console.error("scheduler.tenant_cycle_failed"); }
  }
  if(failed) throw new Error("Ciclo de coleta parcialmente indisponível.");
}

export default {
  async fetch(request: Request, env: Env, ctx?:ExecutionContext): Promise<Response> {
    const start=performance.now();
    let tenant:string|undefined;
    const response=await shieldFetch(request,env,(req,e)=>route(req,e,id=>{tenant=id;}),handleError);
    // Authenticated GETs are passive internal reads. Binary downloads and reporting telemetry are excluded.
    if(ctx && tenant && request.method==="GET" && response.headers.get("content-type")?.includes("application/json")){
      ctx.waitUntil(observe(env,tenant,response.status>=500?"api_read_5xx":"api_read",performance.now()-start)
        .catch(()=>console.error("runtime.measurement_failed")));
    }
    return response;
  },
  async scheduled(_controller: ScheduledController, env: Env, context: ExecutionContext): Promise<void> {
    if (env.ENTERPRISE_DEMO==="true"||env.PILOT_PREVIEW_ENABLED==="true") return;
    if (_controller.cron === "17 * * * *") {
      if (env.SHIELD_CLOUDFLARE_INGRESS !== "true") return;
      const tick = new Date(_controller.scheduledTime);
      const weekday = tick.getUTCDay();
      if (env.APP_ENV === "production" && tick.getUTCHours() === 21 && weekday >= 1 && weekday <= 5) {
        context.waitUntil(refreshPtax(env).catch(() => { console.error("finops.ptax_refresh_failed"); }));
      }
      context.waitUntil(pruneObservations(env).catch(()=>console.error("runtime.retention_failed")));
      context.waitUntil(cleanupRateWindows(env).catch(() => {
        console.error("shield.cleanup_failed");
        throw new Error("Falha ao limpar contadores expirados.");
      }));
      return;
    }
    if (_controller.cron === "*/5 * * * *" && env.FORECAST_SHADOW_ENABLED==="true")
      context.waitUntil(archiveForecast(env).catch(()=>{ console.error("forecast.archive_failed"); }));
    if (_controller.cron === "*/5 * * * *" && env.VOICE_AUDIO) context.waitUntil(maintainVoice(env).then(()=>dispatchRadio(env)).catch(()=>{
      console.error("voice.maintenance_failed");
      throw new Error("Falha na manutenção do Voice.");
    }));
    if (_controller.cron === "*/5 * * * *") {
      context.waitUntil(enqueueHistoricalRecovery(env).catch(() => console.error("historical_recovery.dispatch_failed")));
    }
    context.waitUntil(scheduleCollections(env, _controller.cron !== "*/5 * * * *", _controller.cron === "*/5 * * * *" ? Math.floor(_controller.scheduledTime/300000)*300000 : undefined));
    if (env.SENTINEL_ENABLED === "true" && _controller.cron === SENTINEL_CRON) {
      context.waitUntil(scanSentinel(env));
    }
  },
  async queue(batch: MessageBatch<CollectionMessage|VoiceJob|HistoricalRecoveryMessage>, env: Env): Promise<void> {
    if(env.ENTERPRISE_DEMO==="true"||env.PILOT_PREVIEW_ENABLED==="true"){batch.retryAll({delaySeconds:60});return;}
    for (const message of batch.messages) {
      if (batch.queue === (env.APP_ENV === "production" ? "observa-voice" : "observa-voice-staging")) {
        if (!voiceJobs(message.body)) { message.ack(); continue; }
        try { await runVoiceJob(env,message.body); message.ack(); }
        catch {
          if(message.attempts>=4) await failedVoiceJob(env,message.body).catch(()=>{console.error("voice.dlq_state_failed");});
          message.retry();
        }
        continue;
      }
      if (message.body.kind === "voice") { message.ack(); continue; }
      if (message.body.kind === "historical_recovery") {
        try { await processHistoricalRecovery(env,message.body); message.ack(); }
        catch { if (message.attempts<3) message.retry({delaySeconds:60}); else message.ack(); }
        continue;
      }
      try { await executeJob(env, message.body); message.ack(); }
      catch { if (message.attempts < 3) message.retry(); else message.ack(); }
    }
  },
} satisfies ExportedHandler<Env, CollectionMessage|VoiceJob|HistoricalRecoveryMessage>;
