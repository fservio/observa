import { ShieldError } from "./perimeter";

type Check = (value: unknown) => boolean;
type Fields = Record<string, Check>;
type Schema = readonly [method: string, path: RegExp, fields: Fields];

const text = (max: number): Check => value => typeof value === "string" && value.length <= max;
const label = text(240);
const id = text(128);
const long = text(4000);
const integer: Check = value => Number.isSafeInteger(value) && Number(value) >= 0;
const boolean: Check = value => typeof value === "boolean";
const nullable = (check: Check): Check => value => value === null || check(value);
const array = (max: number, check: Check): Check => value => Array.isArray(value) && value.length <= max && value.every(check);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const safeKey = (key: string) => !["__proto__", "prototype", "constructor"].includes(key);
const map = (check: Check): Check => value => record(value) && Object.keys(value).length <= 40 &&
  Object.entries(value).every(([key, item]) => key.length <= 100 && safeKey(key) && check(item));
function configValue(value: unknown, depth = 0): boolean {
  if (depth > 6) return false;
  if (value === null || typeof value === "boolean" || Number.isFinite(value)) return true;
  if (typeof value === "string") return value.length <= 20_000;
  if (Array.isArray(value)) return value.length <= 250 && value.every(item => configValue(item, depth + 1));
  return map(item => configValue(item, depth + 1))(value);
}
const config: Check = value => record(value) && configValue(value);
const channels = array(10, text(32));
const note = { version: integer, note: long };
const incident = {
  ...note, title: label, incidentType: text(40), status: text(30), municipalityCode: text(7),
  affectedAreas: text(1000), publicMessage: long, confirmationSource: text(1000),
  startedAt: text(64), estimatedNormalizationAt: nullable(text(64)), normalizedAt: nullable(text(64)),
  validUntil: nullable(text(64)), confirmed: boolean,
};
const editorRef:Check = v => record(v) && Object.keys(v).length===3 && id(v.id) && id(v.version) && text(1200)(v.quote);
const schemas: Schema[] = [
  ["PUT", /^\/api\/integrations\/scrapfly\/instagram$/, { sourceId: id, apiKey: text(512) }],
  ["POST", /^\/api\/customer-success\/onboarding\/[a-z_]+$/, {action:text(10),reference:text(150),revision:integer}],
  ["POST", /^\/api\/institutional\/22\d{5}\/(records|commitments)\/[^/]+$/, {expected:integer,nonce:text(36),command:config}],
  ["POST", /^\/api\/response\/rooms\/[^/]+\/command$/, {expectedSeq:integer,nonce:text(36),command:config}],
  ["POST", /^\/api\/radio\/workers$/, {id,hash:text(64),expires:text(64)}],
  ["POST", /^\/api\/radio\/directory$/, {sourceId:id,workerId:id,stream:text(2048),format:text(3),authorizationId:id,
    transferRef:label,aiRef:label,expires:text(64),maxBytes:integer,approved:boolean,
    windows:array(30,item=>record(item)&&array(7,integer)(item.days)&&text(5)(item.start)&&text(5)(item.end))}],
  ["POST", /^\/api\/radio\/(?:workers|directory)\/[^/]+\/revoke$/, {}],
  ["POST", /^\/api\/voice\/sources$/, {station:label,program:label,provenance:text(400),municipality:text(7),rightsRef:label,
    reviewerId:id,egressRef:label,expires:text(64),retentionDays:integer,publicBroadcast:boolean}],
  ["POST", /^\/api\/voice\/sources\/[^/]+\/revoke$/, {}],
  ["POST", /^\/api\/voice\/search$/, {term:text(160)}],
  ["POST", /^\/api\/voice\/reconcile$/, {id:text(64),amount:integer,reference:id}],
  ["POST", /^\/api\/voice\/recordings\/[^/]+\/\d+\/review$/, {expected:integer,text:text(24000)}],
  ["POST", /^\/api\/editor\/drafts$/, {format:id,title:label,reviewerId:id,nonce:text(36)}],
  ["POST", /^\/api\/editor\/drafts\/[^/]+\/revisions$/, {expectedRevision:integer,body:text(12000),refs:array(20,editorRef)}],
  ["POST", /^\/api\/editor\/drafts\/[^/]+\/decision$/, {revision:integer,decision:id,reason:text(2000),checklist:map(boolean)}],
  ["POST", /^\/api\/editor\/drafts\/[^/]+\/generation$/, {expectedRevision:integer,municipality:text(7),nonce:text(36)}],
  ["POST", /^\/api\/editor\/drafts\/[^/]+\/reviewer$/, {reviewerId:id}],
  ["POST", /^\/api\/editor\/drafts\/[^/]+\/seal$/, {}],
  ["POST", /^\/api\/editor\/sources$/, {term:text(160)}],
  ["POST", /^\/api\/copilot\/ask$/, {mode:id,question:text(1600),municipality:text(7),nonce:text(36),sessionRevision:text(64),useSemantic:boolean}],
  ["POST", /^\/api\/operations\/instagram-recovery$/, {}],
  ["POST", /^\/api\/semantic\/mentions$/, {query:text(1600),municipalityCode:text(7)}],
  ["POST", /^\/api\/semantic\/search$/, {query:text(2000),mode:id,municipalityCode:text(7),nonce:text(36)}],
  ["POST", /^\/api\/semantic\/index$/, {chunkId:id,nonce:text(36)}],
  ["POST", /^\/api\/semantic\/reconcile$/, {requestId:text(64),amount:integer,reference:id}],
  ["POST", /^\/api\/memory\/documents$/, { title: label, filename: label, content: text(32000), locator: label, validDays: integer, egress: boolean }],
  ["POST", /^\/api\/memory\/documents\/[^/]+\/versions$/, { filename: label, content: text(32000), locator: label, validDays: integer, egress: boolean }],
  ["POST", /^\/api\/memory\/documents\/[^/]+\/versions\/[^/]+\/approve$/, { revision: integer, manifest: text(64) }],
  ["PUT", /^\/api\/memory\/documents\/[^/]+\/grants$/, { actorId: id, days: nullable(integer), enabled: boolean }],
  ["POST", /^\/api\/memory\/search$/, { query: text(2000) }],
  ["POST", /^\/api\/radar\/queries$/, { municipalityCode: text(7), topics: array(5, text(16)), execute: boolean }],
  ["PUT", /^\/api\/radar\/budget$/, { dailyMicros: integer }],
  ["PUT", /^\/api\/radar\/coverage$/, { sourceId: id, municipalityCode: text(7), expected: boolean }],
  ["POST", /^\/api\/radar\/reconcile$/, { jobId: id, amount: integer, reference: id }],
  ["PATCH", /^\/api\/radar\/candidates\/[^/]+$/, { decision: text(16), note: long }],
  ["POST", /^\/api\/ai-core\/generate$/, { task: id, query: text(2000), mentionId: id, nonce: text(36), expectedTenant: id, expectedUser: id, includeMemory: boolean, useSemantic: boolean }],
  ["PUT", /^\/api\/ai-core\/settings$/, { enabled: boolean, dailyMicroUsd: integer, routineModel: id, strategicModel: id }],
  ["POST", /^\/api\/ai-core\/reconcile$/, { requestId: text(64), amount: integer, providerReference: id }],
  ["POST", /^\/api\/nexus\/analysis$/, { days: integer, expectedUser: id, expectedTenant: id }],
  ["POST", /^\/api\/auth\/login$/, { email: text(320), password: text(4096), tenantSlug: id }],
  ["POST", /^\/api\/auth\/bootstrap$/, { tenantName: label, name: label, tenantSlug: id, email: text(320), password: text(4096) }],
  ["POST", /^\/api\/sources$/, { type: id, provider: id, name: label, baseUrl: text(4000), municipality: label, territory: label, scope: id, priority: id, schedule: id, config }],
  ["PUT", /^\/api\/sources\/[^/]+\/direct$/, { baseUrl: text(4000), config, status: id }],
  ["POST", /^\/api\/sources\/[^/]+\/credentials$/, { label, credentials: map(text(16384)) }],
  ["POST", /^\/api\/monitoring-terms$/, { term: text(120), action: id, matchType: id, channels, municipality: label, territory: label, priority: id }],
  ["PATCH", /^\/api\/monitoring-terms\/[^/]+$/, { status: id, priority: id, channels }],
  ["POST", /^\/api\/ai\/classify$/, { content: text(30000), mentionId: id }],
  // Legacy caller-provided context fields are bounded but never used as evidence.
  ["POST", /^\/api\/ai\/draft$/, { mentionId: id, mention: text(30000), format: id, verifiedContext: array(20, long),
    knowledge: array(20, item => record(item) && label(item.title) && long(item.excerpt)) }],
  ["POST", /^\/api\/incidents$/, incident],
  ["PATCH", /^\/api\/incidents\/[^/]+$/, incident],
  ["POST", /^\/api\/mentions\/[^/]+\/incident$/, { ...note, incidentId: nullable(id), incidentVersion: nullable(integer) }],
  ["POST", /^\/api\/cases\/[^/]+\/review$/, { ...note, categoryCode: id, severity: id, municipalityCode: nullable(text(7)) }],
  ["POST", /^\/api\/cases\/[^/]+\/merge$/, { ...note, targetId: id, targetVersion: integer }],
  ["POST", /^\/api\/cases\/[^/]+\/split$/, { ...note, mentionIds: array(100, id), title: label }],
  ["PATCH", /^\/api\/cases\/[^/]+$/, { ...note, status: id, assignedTo: nullable(id) }],
  ["POST", /^\/api\/drafts\/[^/]+\/approve$/, { content: text(20_000) }],
  ["POST", /^\/api\/settings\/openai$/, { model: text(120), enabled: boolean, apiKey: text(2048) }],
  ["POST", /^\/api\/finops\/reconcile$/, {id,cents:integer,reference:id}],
  ["POST", /^\/api\/settings\/openai\/test$/, { probe: value => value === "text" || value === "embedding" }],
  ["POST", /^\/api\/web-discoveries\/[^/]+\/review$/, { action: id, content: text(30000), title: text(500), confirmed: boolean }],
];

export function validateBody(path: string, method: string, body: Record<string, unknown>) {
  const fields = schemas.find(([verb, pattern]) => verb === method && pattern.test(path))?.[2];
  if (!fields) throw new ShieldError(500, "missing_request_schema");
  for (const [key, value] of Object.entries(body)) {
    if (!Object.hasOwn(fields, key) || !fields[key](value)) throw new ShieldError(400, "invalid_request_fields");
  }
  // Required fields, enums, state transitions and ownership are verified by each handler.
}
