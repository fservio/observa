import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  ClipboardList,
  Activity,
  Bell,
  BookOpenText,
  FileChartColumn,
  LogOut,
  Menu,
  MessageSquareWarning,
  ListFilter,
  PanelLeftClose,
  RadioTower,
  Settings2,
  X,
} from "lucide-react";
import { LoadingState } from "./design-system";
import { branding } from "./branding";
import { api } from "./api";
import { LoginPage } from "./pages/LoginPage";
import type { PageId, User } from "./types";
import { canAccessPage, pageFromHash, pageHash, resolvePage } from "./navigation";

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

const navigation: Array<{ id: PageId; label: string; icon: typeof BarChart3 }> = [
  { id: "dashboard", label: "Visão executiva", icon: BarChart3 },
  { id: "monitoring", label: "Monitoramento", icon: MessageSquareWarning },
  { id: "cases", label: "Casos e acompanhamento", icon: ClipboardList },
  { id: 'incidents', label: 'Incidentes operacionais', icon: Bell },
  { id: "operations", label: "Coletas e processamento", icon: Activity },
  { id: "sources", label: "Fontes e APIs", icon: RadioTower },
  { id: "terms", label: "Termos de busca", icon: ListFilter },
  { id: "knowledge", label: "Conhecimento", icon: BookOpenText },
  { id: "reports", label: "Relatórios", icon: FileChartColumn },
  { id: "settings", label: "Configurações de IA", icon: Settings2 },
];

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
  const [requestedPage, setRequestedPage] = useState<PageId>(() => pageFromHash(window.location.hash));
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeMenuButton = useRef<HTMLButtonElement>(null);

  function closeMenu() {
    setSidebarOpen(false);
    requestAnimationFrame(() => menuButton.current?.focus());
  }

  useEffect(() => {
    if (!sidebarOpen) return;
    closeMenuButton.current?.focus();
    const mobile = window.matchMedia("(max-width: 860px)");
    const closeOnDesktop = () => { if (!mobile.matches) setSidebarOpen(false); };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && mobile.matches) closeMenu();
    };
    mobile.addEventListener("change", closeOnDesktop);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      mobile.removeEventListener("change", closeOnDesktop);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [sidebarOpen]);

  useEffect(() => {
    api.me().then(setUser).catch(() => setUser(null)).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    const syncPage = () => {
      setRequestedPage(pageFromHash(window.location.hash));
      setSidebarOpen(false);
    };
    window.addEventListener("hashchange", syncPage);
    return () => window.removeEventListener("hashchange", syncPage);
  }, []);

  function navigate(next: PageId) {
    if (!user || !canAccessPage(next, user.role, api.demoMode)) return;
    setRequestedPage(next);
    if (sidebarOpen) closeMenu();
    if (window.location.hash !== pageHash(next)) window.location.hash = pageHash(next);
  }

  async function logout() {
    await api.logout();
    setUser(null);
  }

  if (loading) {
    return <div className="app-loading"><div className="loading-mark">{branding.symbol}</div><p>Preparando o monitoramento…</p></div>;
  }
  if (!user) return <LoginPage onAuthenticated={setUser} />;
  const page = resolvePage(requestedPage, user.role, api.demoMode);

  const pageContent = {
    dashboard: <DashboardPage tenantName={user.tenantName} />,
    monitoring: <MonitoringPage user={user} />,
    sources: <SourcesPage user={user} />,
    terms: <TermsPage user={user} />,
    knowledge: <KnowledgePage />,
    reports: <ReportsPage />,
    settings: <SettingsPage user={user} />,
    cases: <CasesPage user={user} />,
    incidents: <IncidentsPage user={user} />,
    operations: <OperationsPage user={user} />,
  }[page];

  if (window.location.pathname.replace(/\/$/u, '') === '/bi') return (
    <div className="bi-standalone">
      <header className="bi-topbar"><Brand /><div><strong>{user.tenantName}</strong><span>Dashboard executivo</span></div>
        <a className="secondary-button" href="/">Abrir monitoramento</a>
        <button className="icon-button" onClick={logout} aria-label="Sair"><LogOut /></button>
      </header>
      <main className="bi-content"><Suspense fallback={<LoadingState label="Carregando BI…" />}><DashboardPage tenantName={user.tenantName} standalone /></Suspense></main>
    </div>
  );

  return (
    <div className="app-shell">
      <aside id="app-sidebar" className={`sidebar ${sidebarOpen ? "is-open" : ""}`}>
        <div className="sidebar-head">
          <Brand />
          <button ref={closeMenuButton} className="icon-button sidebar-close" aria-label="Fechar menu" onClick={closeMenu}><X /></button>
        </div>
        <nav className="main-nav" aria-label="Navegação principal">
          <p className="nav-section-label">Análise e operação</p>
          {navigation.filter((item) => canAccessPage(item.id, user.role, api.demoMode)).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className={`nav-link ${page === item.id ? "active" : ""}`}
                aria-current={page === item.id ? "page" : undefined}
                onClick={() => navigate(item.id)}
              >
                <Icon /><span>{item.label}</span>
                {api.demoMode && item.id === "monitoring" && <em>12</em>}
              </button>
            );
          })}
        </nav>
        <div className="sidebar-status">
          <div className="status-dot" />
          <div><strong>{api.demoMode ? "Dados demonstrativos" : "Monitoramento"}</strong><span>{api.demoMode ? "Sem coleta real nesta prévia" : "Consulte o histórico em Fontes e APIs"}</span></div>
        </div>
        <button className="sidebar-user" onClick={logout}>
          <span className="avatar">{user.name.split(" ").slice(0, 2).map((part) => part[0]).join("")}</span>
          <span><strong>{user.name}</strong><small>{user.tenantName}</small></span>
          <LogOut />
        </button>
      </aside>

      {sidebarOpen && <button className="sidebar-backdrop" tabIndex={-1} aria-label="Fechar menu" onClick={closeMenu} />}

      <section className="workspace" inert={sidebarOpen}>
        <header className="topbar">
          <button ref={menuButton} className="icon-button mobile-menu" aria-label="Abrir menu" aria-controls="app-sidebar" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(true)}><Menu /></button>
          <div className="workspace-context">
            <PanelLeftClose /><span>{navigation.find((item) => item.id === page)?.label}</span>
          </div>
          <div className="topbar-actions">
            {api.demoMode && <span className="demo-badge">Ambiente demonstrativo</span>}
            <button className="icon-button notification-button" aria-label="Notificações indisponíveis" disabled><Bell /></button>
            {canAccessPage("settings", user.role, api.demoMode) && <button className="icon-button" aria-label="Configurações" onClick={() => navigate("settings")}><Settings2 /></button>}
          </div>
        </header>
        <main className="page-content">
          <Suspense fallback={<LoadingState label="Carregando módulo…" />}>
            {pageContent}
          </Suspense>
        </main>
      </section>
    </div>
  );
}
