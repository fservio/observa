// Local-only browser/Worker integration and measurements. Supply Playwright from the test runtime.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { pbkdf2Sync, randomBytes } = require("node:crypto");
const qa = join(tmpdir(), "observa-obs009-967d76d");
const password = "local-fixture-obs009-only";
const roles = ["platform_admin", "tenant_admin", "technician", "director", "operator"];
const contextHeader = encodeURIComponent(JSON.stringify(["a", "platform_admin"]));
const candidate = "http://127.0.0.1:8794", baseline = "http://127.0.0.1:8793";

function seed() {
  const salt = randomBytes(16);
  const hash = "pbkdf2_sha256$210000$" + salt.toString("base64url") + "$" + pbkdf2Sync(password, salt, 210000, 32, "sha256").toString("base64url");
  const users = roles.map(role => `('${role}','a','Revisor sintético','${role}@example.invalid','${hash}','${role}')`);
  users.push(`('other','b','Revisor B sintético','other@example.invalid','${hash}','platform_admin')`);
  fs.writeFileSync(join(qa, "fixture.sql"), `
INSERT INTO tenants (id,slug,name) VALUES ('a','observa','Auditoria local · dados sintéticos'),('b','outra','Organização B sintética');
INSERT INTO users (id,tenant_id,name,email,password_hash,role) VALUES ${users.join(",")};
INSERT INTO sources (id,tenant_id,type,name,status,last_collected_at) VALUES
   ('s-a','a','rss','Veículo de teste A','active',datetime('now','-1 hour')),
   ('s-b','b','rss','Veículo sintético B','active',datetime('now','-1 hour'));
INSERT INTO cases (id,tenant_id,title,category,severity,municipality,municipality_code,sla_due_at)
  VALUES ('case-a','a','Discussão sintética sobre abastecimento','Falta de água','P2','Teresina','2211001',datetime('now','-20 minutes')),
         ('case-b','b','Ocorrência crítica da Organização B','Falta de água','P1','Teresina','2211001',datetime('now','-10 minutes'));
WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<45)
INSERT INTO mentions (id,tenant_id,title,content,content_hash,source_id,classification_status,channel,published_at,captured_at,municipality,municipality_code,category,category_code,severity,relevance_score,classification_kind)
SELECT 'a-'||x,'a','Registro sintético de abastecimento #'||x,
'Moradores relatam interrupção abastecimento água bairro centro equipes acompanham rede distribuição após manutenção programada vistoria tubulação reservatório.',
'a-'||x,'s-a','completed','rss',datetime('now','-3 hours','+'||x||' minutes'),datetime('now','-3 hours','+'||x||' minutes'),
'Teresina','2211001','Falta de água','water_outage','P2',0.80,'complaint' FROM n;
INSERT INTO mentions (id,tenant_id,title,content,content_hash,source_id,channel) VALUES
 ('b-1','b','Menção exclusiva B','Registro sintético segregado','hash-b','s-b','rss');
INSERT INTO case_mentions (case_id,mention_id) VALUES ('case-a','a-1'),('case-b','b-1');
INSERT INTO operational_incidents (id,tenant_id,title,incident_type,municipality,municipality_code,status,started_at,public_message,
  valid_until,confirmed_by,confirmed_at,created_by)
VALUES ('incident-a','a','Manutenção sintética de teste','interruption','Teresina','2211001','confirmed',datetime('now'),
 'A inspeção da tubulação começou no bairro Centro.',datetime('now','+1 day'),'platform_admin',datetime('now'),'platform_admin');
INSERT INTO mention_incident_links (mention_id,tenant_id,incident_id,updated_by) VALUES ('a-1','a','incident-a','platform_admin');
INSERT INTO ai_core_tenant_settings (tenant_id,enabled,daily_micro_usd,routine_model,strategic_model,updated_by)
VALUES ('a',1,40000,'gpt-5.4-mini-2026-03-17','gpt-5.4-mini-2026-03-17','platform_admin');
  `);
  fs.writeFileSync(join(qa, "stage.env"), "SHIELD_RATE_SECRET=" + randomBytes(32).toString("base64url"));
}
function request(origin, path, opts = {}) {
  return fetch(origin + path, {
    method: opts.method || (opts.body === undefined ? "GET" : "POST"),
    headers: { Origin: origin, ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }), ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}
async function login(origin, role = "platform_admin", slug = "observa") {
  const r = await request(origin, "/api/auth/login", { body: { email: role + "@example.invalid", password, tenantSlug: slug } });
  assert.equal(r.status, 200, "login local de " + role);
  return r.headers.get("set-cookie").split(";")[0];
}
const percentile = (values, fraction) => +[...values].sort((a,b) => a-b)[Math.ceil(values.length * fraction) - 1].toFixed(2);
async function timed(fn) {
  const start = performance.now(); await fn(); return performance.now() - start;
}
async function sessionCookie(context, origin, cookie) {
  const [name, value] = cookie.split("=");
  await context.addCookies([{ name, value, url: origin }]);
}
async function apiMetrics(origin, cookie) {
  const result = {};
  for (const path of ["/api/dashboard?days=30", "/api/mentions", "/api/reports?kind=critical", "/api/sentinel/inbox"]) {
    const measurements = [];
    let bytes;
    for (let i = 0; i < 16; i++) {
      const ms = await timed(async () => {
        const r = await request(origin, path, { cookie });
        assert.equal(r.status, 200);
        const body = await r.text();
        bytes = Buffer.byteLength(body);
        assert(!body.includes("Ocorrência crítica da Organização B"));
        if (path.startsWith("/api/dashboard")) assert.equal(JSON.parse(body).kpis.mentions, 45);
      });
      if (i) measurements.push(ms);
    }
    result[path] = { n: measurements.length, p50Ms: percentile(measurements, .5), p95Ms: percentile(measurements, .95), bytes };
  }
  return result;
}
async function localChecks(cookie) {
  const opts = { cookie, headers: { "X-Observa-Context": contextHeader } };
  assert.equal((await request(candidate, "/api/reports?kind=critical", opts)).status, 200);
  for (const role of roles) {
    const roleCookie = await login(candidate, role);
    assert.equal((await request(candidate, "/api/cases/case-b", { cookie: roleCookie })).status, 404);
    assert.equal((await request(candidate, "/api/mentions/b-1/incident", { cookie: roleCookie })).status, 404);
    const report = await request(candidate, "/api/reports?kind=critical", { cookie: roleCookie });
    const body = await report.text();
    assert.equal(report.status, 200);
    assert(!body.includes("Ocorrência crítica da Organização B"));
  }
  const other = await login(candidate, "other", "outra");
  assert.equal((await request(candidate, "/api/reports", { cookie: other, headers: opts.headers })).status, 403);
  assert.equal((await request(candidate, "/api/cases/case-a", { cookie: other })).status, 404);
  assert.equal((await request(candidate, "/api/collection/run", { cookie, method:"POST" })).status, 503);
  assert.equal((await request(candidate, "/api/auth/bootstrap", { body:{} })).status, 403);
  assert.equal((await request(candidate, "/api/auth/logout", { cookie, method:"POST", headers: { Origin:"https://unrelated.example.invalid" } })).status, 403);
  // Concurrent triggers in the local Worker. The collection flag stays disabled.
  const cron = "/cdn-cgi/local/scheduled?format=json&cron=" + encodeURIComponent("*/5 * * * *");
  const cronMs = await timed(async () => {
    const outcomes = await Promise.all(Array.from({ length: 4 }, () => request(candidate, cron).then(r => r.json())));
    assert(outcomes.every(result => result.outcome === "ok"));
  });
  const alerts = await (await request(candidate, "/api/sentinel/inbox", opts)).json();
  assert.equal(alerts.items.length, 2);
  assert(alerts.items.every(alert => alert.case_id === "case-a"));
  const first = alerts.items[0].id;
  const acknowledged = await request(candidate, "/api/sentinel/alerts/" + first + "/ack", { ...opts, method:"POST" });
  assert.equal(acknowledged.status, 200);
  const otherInbox = await (await request(candidate, "/api/sentinel/inbox", { cookie: await login(candidate, "tenant_admin") })).json();
  assert.equal(otherInbox.unread, 2);
  const bInbox = await (await request(candidate, "/api/sentinel/inbox", { cookie: other })).json();
  assert(bInbox.items.every(alert => alert.case_id === "case-b"));
  return { roles: 5, tenants: 2, isolatedExports: true, sentinelEpisodes: alerts.items.length, cronBatchMs: +cronMs.toFixed(2), providerCalls: 0 };
}

const routes = [
  ["visao-executiva", "Panorama da reputação"], ["monitoramento", "Monitoramento"], ["casos", "Casos e acompanhamento"],
  ["incidentes", "Incidentes operacionais"], ["conhecimento", "Conhecimento"], ["relatorios", "Relatórios"],
  ["fontes", "Fontes e APIs"], ["termos", "Termos de monitoramento"], ["operacoes", "Coletas e processamento"],
  ["configuracoes", "Inteligência artificial"], ["nexus", "Relações Nexus"], ["ia-core", "AI Core"],
];
async function navigate(page, origin, route, heading) {
  await page.goto(origin + "/#/" + route);
  await page.getByRole("heading", { name: heading, exact: true }).waitFor({ timeout: 12000 });
}
async function allowLocalOnly(context, origin) {
  await context.route("**/*", route => {
    const url = route.request().url();
    if (url.startsWith(origin + "/") || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
    return route.abort();
  });
}
async function uiMetrics(app, origin, cookie) {
  const rows = [];
  for (let i = 0; i < 6; i++) {
    const context = await app.newContext({ viewport: { width: 1440, height: 960 } });
    await allowLocalOnly(context, origin);
    await sessionCookie(context, origin, cookie);
    const page = await context.newPage();
    await page.addInitScript(() => new PerformanceObserver(list => {
      const last = list.getEntries().at(-1);
      if (last) window.lcpMs = last.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true }));
    const wall = await timed(() => navigate(page, origin, routes[0][0], routes[0][1]));
    await page.waitForTimeout(350);
    const lcp = await page.evaluate(() => window.lcpMs);
    rows.push({ wall, lcp });
    await context.close();
  }
  return { n: rows.length, headingP50Ms: percentile(rows.map(row => row.wall), .5), headingP95Ms: percentile(rows.map(row => row.wall), .95),
    lcpP50Ms: percentile(rows.map(row => row.lcp), .5), lcpP95Ms: percentile(rows.map(row => row.lcp), .95) };
}
async function ui(app, cookie) {
  const views = [], captures = join(qa, "screens");
  fs.mkdirSync(captures, { recursive:true });
  const context = await app.newContext({ viewport: { width: 1440, height: 960 }, acceptDownloads: true });
  await allowLocalOnly(context, candidate);
  const page = await context.newPage();
  await page.goto(candidate + "/");
  await page.locator('input[type="password"]').waitFor();
  await page.screenshot({ path: join(captures, "login-1440.png") });
  await sessionCookie(context, candidate, cookie);
  await page.reload();
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 980 });
    const overflow = [];
    for (const [id, heading] of routes) {
      await navigate(page, candidate, id, heading);
      const size = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (size > 1) overflow.push({ id, pixels: size });
      if ((width === 390 && ["visao-executiva", "monitoramento", "ia-core"].includes(id)) ||
          (width === 1440 && ["visao-executiva", "casos", "incidentes", "conhecimento", "relatorios", "fontes", "nexus"].includes(id))) {
        await page.screenshot({ path: join(captures, id + "-" + width + ".png") });
      }
    }
    views.push({ width, pages: routes.length, overflow });
  }
  await navigate(page, candidate, "visao-executiva", routes[0][1]);
  const searchButton = page.getByRole("button", { name: /Buscar comandos/ });
  await searchButton.focus();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog", { name:"Busca de comandos" }).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.textContent?.includes("Buscar comandos"));
  await page.keyboard.press("Meta+k");
  await page.getByRole("dialog", { name:"Busca de comandos" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name:/Central de alertas/ }).click();
  await page.getByText("Discussão sintética sobre abastecimento", { exact:true }).last().waitFor();
  await page.screenshot({ path:join(captures,"sentinel-1440.png") });
  await page.keyboard.press("Escape");
  await navigate(page, candidate, "casos?case=case-a", "Casos e acompanhamento");
  await page.getByRole("heading", { name:"Discussão sintética sobre abastecimento" }).waitFor();
  await page.reload();
  await page.getByRole("heading", { name:"Discussão sintética sobre abastecimento" }).waitFor();
  await page.goto(candidate + "/bi");
  await page.locator(".bi-standalone").waitFor();
  await page.goBack();
  await page.getByRole("heading", { name:"Casos e acompanhamento" }).waitFor();
  await page.goForward();
  await page.locator(".bi-standalone").waitFor();
  await navigate(page, candidate, "inexistente", routes[0][1]);
  await Promise.all([
    page.waitForResponse(r => r.url().includes("/api/dashboard?") && new URL(r.url()).searchParams.get("days") === "7"),
    page.getByLabel("Período", { exact: true }).selectOption("7"),
  ]);
  await page.route("**/api/dashboard?*", route => route.abort(), { times: 1 });
  await page.getByRole("button", { name:"Atualizar indicadores", exact:true }).click();
  await page.getByRole("alert").filter({ hasText:"última leitura" }).waitFor();
  await navigate(page, candidate, "nexus", "Relações Nexus");
  await page.getByRole("button", { name:"Analisar relações", exact:true }).click();
  await page.getByRole("heading", { name:"Amostra analisada" }).waitFor();
  await page.screenshot({ path:join(captures,"nexus-1440.png") });
  await navigate(page, candidate, "ia-core", "AI Core");
  await page.locator(".ai-core-page form:not(details form) select").nth(1).selectOption("a-1");
  await page.getByLabel("Tema da análise").fill("tubulação");
  await page.getByRole("button", { name:"Gerar análise" }).click();
  await page.getByRole("alert").filter({ hasText:"Provedor ainda não configurado" }).waitFor();
  await navigate(page, candidate, "relatorios", "Relatórios");
  for (const [format, label] of [["PDF", "Baixar PDF"], ["CSV", "Baixar planilha (CSV)"]]) {
    const downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name:label, exact:true }).click();
    const file = fs.readFileSync(await (await downloaded).path());
    assert(file.length > 80);
    if (format === "PDF") assert(file.subarray(0, 4).equals(Buffer.from("%PDF")));
    else assert(file.toString().includes("Auditoria local"));
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
  const zoomOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  await page.evaluate(() => { document.documentElement.style.zoom = ""; });
  const ax = await page.locator(".obs-shell").ariaSnapshot();
  assert(ax.includes('heading "Relatórios"') && ax.includes('navigation "Navegação principal"'));
  const contrast = await page.locator("h1").evaluate(el => {
    const luminance = css => {
      const parts = css.match(/\d+(\.\d+)?/g).slice(0,3).map(Number).map(n => n / 255);
      return parts.map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
        .reduce((sum,n,i) => sum + n * [.2126,.7152,.0722][i], 0);
    };
    const fg = getComputedStyle(el).color;
    let bg, node = el;
    do { bg = getComputedStyle(node).backgroundColor; node = node.parentElement; }
    while (bg === "rgba(0, 0, 0, 0)" && node);
    const values = [luminance(fg),luminance(bg)];
    return +((Math.max(...values)+.05)/(Math.min(...values)+.05)).toFixed(2);
  });
  const other = await login(candidate, "other", "outra");
  await sessionCookie(context, candidate, other);
  await page.getByRole("button", { name:"Baixar PDF", exact:true }).click();
  await page.getByText("A sessão mudou. Reabra o Observa para continuar.", { exact:true }).waitFor();
  await context.close();
  return { views, zoom: { method:"chromium_css_200_percent", viewport:1280, overflowPx:zoomOverflow }, reportHeadingContrast:contrast,
    reportAccessibilityTree: true, keyboard: true, routeHistory: true, exports: ["PDF","CSV"], staleTabBlocked: true };
}
async function main() {
  const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
  const app = await chromium.launch({ channel: "msedge" });
  try {
    const baselineCookie = await login(baseline);
    const candidateCookie = await login(candidate);
    const checks = await localChecks(candidateCookie);
    const cron = "/cdn-cgi/local/scheduled?format=json&cron=" + encodeURIComponent("*/5 * * * *");
    assert.equal((await (await request(baseline, cron)).json()).outcome, "ok");
    const baselineAlerts = await (await request(baseline, "/api/sentinel/inbox", { cookie: baselineCookie })).json();
    if (!baselineAlerts.items[0].acknowledged_at) {
      assert.equal((await request(baseline, "/api/sentinel/alerts/" + baselineAlerts.items[0].id + "/ack",
        { cookie: baselineCookie, method:"POST" })).status, 200);
    }
    const result = { checks, baseline: { api:await apiMetrics(baseline,baselineCookie), ui:await uiMetrics(app,baseline,baselineCookie) },
      candidate:{ api:await apiMetrics(candidate,candidateCookie), ui:await uiMetrics(app,candidate,candidateCookie) },
      interface: await ui(app,candidateCookie) };
    fs.writeFileSync(join(qa,"local-integration.json"), JSON.stringify(result,null,2) + "\n");
    console.log(JSON.stringify(result));
  } finally { await app.close(); }
}
async function rerunApi() {
  const baselineCookie = await login(baseline);
  const candidateCookie = await login(candidate);
  const cron = "/cdn-cgi/local/scheduled?format=json&cron=" + encodeURIComponent("*/5 * * * *");
  assert.equal((await (await request(baseline, cron)).json()).outcome, "ok");
  const baselineAlerts = await (await request(baseline, "/api/sentinel/inbox", { cookie: baselineCookie })).json();
  assert.equal(baselineAlerts.items.length, 2);
  if (!baselineAlerts.items[0].acknowledged_at) {
    assert.equal((await request(baseline, `/api/sentinel/alerts/${baselineAlerts.items[0].id}/ack`,
      { cookie: baselineCookie, method:"POST" })).status, 200);
  }
  const path = join(qa, "local-integration.json");
  const result = JSON.parse(fs.readFileSync(path, "utf8"));
  result.baseline.api = await apiMetrics(baseline, baselineCookie);
  result.candidate.api = await apiMetrics(candidate, candidateCookie);
  fs.writeFileSync(path, JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ baseline:result.baseline.api, candidate:result.candidate.api }));
}
async function verifyMobileSession() {
  const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
  const app = await chromium.launch({ channel: "msedge" });
  try {
    const context = await app.newContext({ viewport:{ width:390, height:844 } });
    await allowLocalOnly(context, candidate);
    const page = await context.newPage();
    await sessionCookie(context, candidate, await login(candidate));
    await navigate(page, candidate, "monitoramento", "Monitoramento");
    await page.getByText(/Registro sintético de abastecimento/).first().waitFor();
    await page.screenshot({ path: join(qa, "screens", "monitoramento-390.png") });
    await navigate(page, candidate, "visao-executiva", routes[0][1]);
    const open = page.getByRole("button", { name:"Abrir navegação", exact:true });
    await open.focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name:"Menu de navegação" });
    await drawer.waitFor();
    await drawer.getByRole("button", { name:"Relatórios", exact:true }).click();
    await page.getByRole("heading", { name:"Relatórios",exact:true }).waitFor();
    await open.click();
    await drawer.getByRole("button", { name:"Sair", exact:true }).click();
    await page.locator('input[type="password"]').waitFor();
    assert.equal((await context.request.get(candidate + "/api/auth/me")).status(), 401);
    const ax = await page.locator("form").ariaSnapshot();
    const path = join(qa, "local-integration.json");
    const result = JSON.parse(fs.readFileSync(path, "utf8"));
    Object.assign(result.interface, { mobileMenuKeyboard: true, logoutRevokedSession: true,
      passwordAccessibleNameIncludesToggle: ax.includes('Senha Mostrar senha') });
    fs.writeFileSync(path, JSON.stringify(result,null,2) + "\n");
    console.log(JSON.stringify({ mobileMenuKeyboard:true, logoutRevokedSession:true, passwordAccessibleNameIncludesToggle:result.interface.passwordAccessibleNameIncludesToggle }));
  } finally { await app.close(); }
}
(process.argv[2] === "seed" ? Promise.resolve().then(seed)
  : process.argv[2] === "api-only" ? rerunApi()
  : process.argv[2] === "mobile-only" ? verifyMobileSession() : main())
  .catch(error => { console.error(error.message); process.exitCode=1; });
