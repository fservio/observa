import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { LogOut } from "lucide-react";
import { LoadingState } from "./design-system";
import { branding } from "./branding";
import { SentinelBell, SentinelProvider } from "./sentinel/SentinelProvider";
import { ApplicationShell } from "./shell/ApplicationShell";
import { api, setSessionContext } from "./api";
import { LoginPage } from "./pages/LoginPage";
import type { PageId, User } from "./types";
import { canAccessPage, executiveDemoPages, pageFromHash, pageHash } from "./navigation";

const RadarPage = lazy(() => import('./pages/RadarPage').then(module => ({ default:module.RadarPage })));
const InstitutionalWorkspace = lazy(() => import("./institutional/InstitutionalWorkspace").then(module => ({default:module.InstitutionalWorkspace})));
const ResponseWorkspace = lazy(() => import("./response/ResponseWorkspace").then(module => ({default:module.ResponseWorkspace})));
const ForecastWorkspace = lazy(() => import("./forecast/ForecastWorkspace").then(module => ({default:module.ForecastWorkspace})));
const RadioCenter = lazy(() => import("./radio/RadioCenter").then(module => ({default:module.RadioCenter})));
const VoiceCenter = lazy(() => import("./voice/VoiceCenter").then(module => ({default:module.VoiceCenter})));
const EditorWorkspace = lazy(() => import("./editor/EditorWorkspace").then(module => ({default:module.EditorWorkspace})));
const CopilotWorkspace = lazy(() => import("./copilot/CopilotWorkspace").then(module => ({default:module.CopilotWorkspace})));
const AtlasPage = lazy(() => import("./pages/AtlasPage").then(module => ({ default: module.AtlasPage })));
const AICorePage = lazy(() => import("./pages/AICorePage").then(module => ({ default: module.AICorePage })));
const NexusPage = lazy(() => import("./pages/NexusPage").then((module) => ({ default: module.NexusPage })));
const CustomerSuccess = lazy(() => import("./pages/CustomerSuccessPage").then(m => ({default:m.CustomerSuccessPage})));
const FinOps = lazy(() => import("./pages/FinOpsPage").then(m => ({default:m.FinOpsPage})));
const PilotCenter = lazy(() => import("./pilot/PilotCenter").then(m => ({default:m.PilotCenter})));
const ExecutiveJourney = lazy(() => import("./executive-demo/ExecutiveJourney").then(m => ({default:m.ExecutiveJourney})));
const DashboardPage = lazy(() => import("./pages/DashboardPage").then((module) => ({ default: module.DashboardPage })));
const MonitoringPage = lazy(() => import("./pages/MonitoringPage").then((module) => ({ default: module.MonitoringPage })));
const SourcesPage = lazy(() => import("./pages/SourcesPage").then((module) => ({ default: module.SourcesPage })));
const TermsPage = lazy(() => import("./pages/TermsPage").then((module) => ({ default: module.TermsPage })));
const KnowledgePage = lazy(() => import("./pages/KnowledgePage").then((module) => ({ default: module.KnowledgePage })));
const ReportsPage = lazy(() => import("./pages/ReportsPage").then((module) => ({ default: module.ReportsPage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then((module) => ({ default: module.SettingsPage })));
const CasesPage = lazy(() => import("./pages/CasesPage").then((module) => ({ default: module.CasesPage })));
const OperationsPage = lazy(() => import("./pages/OperationsPage").then((module) => ({ default: module.OperationsPage })));
const IncidentsPage = lazy(() => import('./pages/IncidentsPage').then((module) => ({ default: module.IncidentsPage })));

function Brand() {
  return (
    <div className="brand-lockup" aria-label={branding.name}>
      <div className="brand-symbol">{branding.logoUrl ? <img src={branding.logoUrl} alt="" /> : <span>{branding.symbol}</span>}</div>
      <div className="brand-copy"><strong>{branding.name}</strong><span>{branding.subtitle}</span></div>
    </div>
  );
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [logoutPending, setLogoutPending] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const logoutInFlight = useRef(false);
  const [hash, setHash] = useState(() => window.location.hash);
  const requestedPage = pageFromHash(hash);

  function updateSession(next: User | null) {
    setSessionContext(next);
    setUser(next);
  }

  useEffect(() => {
    api.me().then(updateSession).catch(() => updateSession(null)).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    const syncPage = () => {
      setHash(window.location.hash);
    };
    window.addEventListener("hashchange", syncPage);
    return () => window.removeEventListener("hashchange", syncPage);
  }, []);

  function allowed(next: PageId) {
    if (!user) return false;
    if (user.executiveDemo) return executiveDemoPages.has(next);
    return canAccessPage(next, user.role, api.demoMode, user.nexusAvailable, user.aiCoreAvailable, user.radarAvailable, user.atlasAvailable, user.copilotAvailable, user.editorAvailable, user.voiceAvailable, user.radioAvailable, user.forecastAvailable, user.responseAvailable, user.institutionalAvailable);
  }

  function navigate(next: PageId) {
    if (!allowed(next)) return;
    setHash(pageHash(next));
    if (window.location.hash !== pageHash(next)) window.location.hash = pageHash(next);
  }

  async function logout() {
    if (logoutInFlight.current) return;
    logoutInFlight.current = true;
    setLogoutPending(true);
    setLogoutError(false);
    try {
      await api.logout();
      updateSession(null);
    } catch {
      setLogoutError(true);
    } finally {
      logoutInFlight.current = false;
      setLogoutPending(false);
    }
  }

  if (loading) {
    return <div className="app-loading"><div className="loading-mark">{branding.symbol}</div><p>Preparando o monitoramento…</p></div>;
  }
  if (!user) return <LoginPage onAuthenticated={updateSession} />;
  const page = allowed(requestedPage) ? requestedPage : "dashboard";

  const showJourney = user.executiveDemo && new URLSearchParams(hash.split("?")[1]).get("jornada") === "executiva";
  const panel = new URLSearchParams(hash.split("?")[1]).get("painel");
  const showPilot = user.pilotAvailable && panel === "piloto";
  const showCustomerSuccess = user.customerSuccessAvailable && panel === "customer-success";
  const showFinOps = user.finopsAvailable && panel === "finops";
  const pageContent = {
    dashboard: showCustomerSuccess ? <CustomerSuccess key={user.tenantId + ":" + user.id} /> : showFinOps ? <FinOps key={user.tenantId + ":" + user.id} /> : showPilot ? <PilotCenter key={user.tenantId + ":" + user.id} /> : showJourney ? <ExecutiveJourney key={user.tenantId + ":" + user.id} /> : <DashboardPage key={user.tenantId + ":" + user.id} tenantId={user.tenantId} tenantName={user.tenantName} synthetic={user.executiveDemo} pilotAvailable={user.pilotAvailable} finopsAvailable={user.finopsAvailable} customerSuccessAvailable={user.customerSuccessAvailable} atlasAvailable={user.atlasAvailable} forecastAvailable={user.forecastAvailable} />,
    monitoring: <MonitoringPage user={user} />,
    sources: <SourcesPage user={user} />,
    terms: <TermsPage user={user} />,
    knowledge: <KnowledgePage key={user.tenantId + ":" + user.id + hash} user={user} />,
    reports: <ReportsPage />,
    settings: <SettingsPage user={user} />,
    cases: <CasesPage key={hash} user={user} initialCaseId={new URLSearchParams(hash.split("?")[1]).get("case") ?? undefined} />,
    institutional: <InstitutionalWorkspace key={user.tenantId+":"+user.id} userId={user.id} />,
    response: <ResponseWorkspace key={user.tenantId+":"+user.id} userId={user.id} />,
    forecast: <ForecastWorkspace key={user.tenantId + ":" + user.id} />,
    radio: <RadioCenter key={user.tenantId + ":" + user.id} />,
    voice: <VoiceCenter key={user.tenantId + ":" + user.id} />,
    editor: <EditorWorkspace key={user.tenantId + ":" + user.id} userId={user.id} />,
    copilot: <div key={user.tenantId + ":" + user.id}>
      <CopilotWorkspace institutionalAvailable={user.institutionalAvailable} canSearchReports={["platform_admin","tenant_admin","operator"].includes(user.role)} />
      {user.forecastAvailable&&<ForecastWorkspace compact />}
    </div>,
    atlas: <AtlasPage key={user.tenantId + ":" + user.id + hash} semanticAvailable={user.semanticAvailable} />,
    radar: <RadarPage key={user.tenantId + ':' + user.id} contextualPreparation={user.atlasAvailable && user.semanticAvailable} />,
    aiCore: <AICorePage key={user.tenantId + ":" + user.id} user={user} />,
    nexus: <NexusPage key={user.tenantId + ":" + user.id} user={user} />,
    incidents: <IncidentsPage user={user} />,
    operations: <OperationsPage user={user} />,
  }[page];

  if (window.location.pathname.replace(/\/$/u, '') === '/bi') return (
    <SentinelProvider key={user.tenantId + ":" + user.id} user={user}>
    <div className="bi-standalone">
      <header className="bi-topbar"><Brand /><div><strong>{user.tenantName}</strong><span>{user.executiveDemo?"Demonstração · dados sintéticos":"Dashboard executivo"}</span></div>
        <a className="secondary-button" href="/">Abrir monitoramento</a>
        {!user.executiveDemo && <SentinelBell />}
        <button type="button" className="icon-button" onClick={logout} disabled={logoutPending} aria-label={logoutPending ? "Saindo…" : "Sair"}><LogOut aria-hidden="true" /></button>
      </header>
      <main className="bi-content">{logoutError && <p className="form-error" role="alert">Não foi possível sair. Tente novamente.</p>}<Suspense fallback={<LoadingState label="Carregando BI…" />}><DashboardPage key={user.tenantId + ":" + user.id} tenantId={user.tenantId} tenantName={user.tenantName} synthetic={user.executiveDemo} standalone /></Suspense></main>
    </div>
    </SentinelProvider>
  );

  return (
    <SentinelProvider key={user.tenantId + ":" + user.id} user={user}>
    <ApplicationShell
      key={user.id + ":" + user.tenantId}
      user={user}
      page={page}
      demoMode={api.demoMode}
      canAccess={allowed}
      onNavigate={navigate}
      onLogout={logout}
      logoutPending={logoutPending}
      logoutError={logoutError}
    >
      <Suspense fallback={<LoadingState label="Carregando módulo…" />}>{pageContent}</Suspense>
    </ApplicationShell>
    </SentinelProvider>
  );
}
