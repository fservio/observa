import { useEffect, useRef, useState, type ReactNode, type KeyboardEvent } from "react";
import { Siren, ChartNoAxesCombined, AudioLines, FilePenLine, Activity, BarChart3, Bell, Bot, BookOpenText, ClipboardList, FileChartColumn, ListFilter, LogOut, Map, Menu, Network, Radar, MessageSquareWarning, RadioTower, Search, Sparkles, Settings2, X } from "lucide-react";
import type { PageId, User } from "../types";
import { branding } from "../branding";
import { GROUPS, initials, searchCommands, visibleCommands, type ShellCommand } from "./commands";
import { SentinelBell } from "../sentinel/SentinelProvider";
import "./shell.css";

const ICONS = {
  institutional: ClipboardList, response: Siren, forecast: ChartNoAxesCombined, radio: RadioTower, voice: AudioLines, editor: FilePenLine, copilot: Bot, atlas: Map, radar: Radar, aiCore: Sparkles, nexus: Network, dashboard: BarChart3, monitoring: MessageSquareWarning, cases: ClipboardList,
  incidents: Bell, operations: Activity, sources: RadioTower, terms: ListFilter,
  knowledge: BookOpenText, reports: FileChartColumn, settings: Settings2,
};
interface Props {
  user: User;
  page: PageId;
  demoMode: boolean;
  canAccess: (page: PageId) => boolean;
  onNavigate: (page: PageId) => void;
  onLogout: () => Promise<void>;
  logoutPending: boolean;
  logoutError: boolean;
  children: ReactNode;
}
function Brand() {
  return <div className="obs-shell-brand">
    <span className="obs-shell-mark" aria-hidden="true">{branding.logoUrl ? <img src={branding.logoUrl} alt="" /> : branding.symbol}</span>
    <span className="obs-shell-brand-copy"><strong>{branding.name}</strong><small>{branding.subtitle}</small></span>
  </div>;
}
function Navigation({ commands, page, onNavigate }: { commands: ShellCommand[]; page: PageId; onNavigate: (p: PageId) => void }) {
  return <nav aria-label="Navegação principal" className="obs-shell-nav">
    {GROUPS.map(group => {
      const items = commands.filter(c => c.group === group);
      return items.length ? <div className="obs-shell-group" key={group} role="group" aria-label={group}>
        <p aria-hidden="true">{group}</p>
        {items.map(c => {
          const Icon = ICONS[c.id];
          return <button type="button" key={c.id} aria-current={page === c.id ? "page" : undefined}
            onClick={() => onNavigate(c.id)}><Icon aria-hidden="true" size={18}/><span>{c.label}</span></button>;
        })}
      </div> : null;
    })}
  </nav>;
}
export function ApplicationShell({ user, page, demoMode, canAccess, onNavigate, onLogout, logoutPending, logoutError, children }: Props) {
  const commands = visibleCommands(canAccess);
  const current = commands.find(c => c.id === page);
  const [query, setQuery] = useState("");
  const palette = useRef<HTMLDialogElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const main = useRef<HTMLElement>(null);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const mobileTrigger = useRef<HTMLButtonElement>(null);
  const paletteOpener = useRef<HTMLElement | null>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const restoreToMain = useRef(false);
  const drawerRestoreToMain = useRef(false);
  const results = searchCommands(commands, query);
  function focusContent() {
    main.current?.focus();
  }

  function openPalette() {
    if (!palette.current || palette.current.open || drawer.current?.open) return;
    paletteOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    palette.current.showModal();
    searchInput.current?.focus();
  }
  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      const target = event.target;
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.shiftKey ||
          (target instanceof HTMLElement && (target.isContentEditable || !!target.closest("input, textarea, select, [role=textbox], [role=combobox], [role=searchbox]")))) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      const modalOpen = document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]');
      const mobileDetailsOpen = window.matchMedia("(max-width: 620px)").matches &&
        document.querySelector(".mention-detail.is-visible");
      if (!modalOpen && !mobileDetailsOpen) {
        event.preventDefault();
        openPalette();
      }
    };
    window.addEventListener("keydown", shortcut);
    const desktop = window.matchMedia("(min-width: 960px)");
    const resize = () => { if (desktop.matches && drawer.current?.open) { drawerRestoreToMain.current = true; drawer.current.close(); } };
    const closeOnHistory = () => {
      if (palette.current?.open) {
        restoreToMain.current = true;
        palette.current.close();
      }
      if (drawer.current?.open) {
        drawerRestoreToMain.current = true;
        drawer.current.close();
      }
    };
    window.addEventListener("hashchange", closeOnHistory);
    desktop.addEventListener("change", resize);
    return () => {
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("hashchange", closeOnHistory);
      desktop.removeEventListener("change", resize);
    };
  }, []);
  function navigate(next: PageId) {
    if (!canAccess(next)) return;
    if (palette.current?.open) { restoreToMain.current = true; palette.current.close(); }
    else if (drawer.current?.open) { drawerRestoreToMain.current = true; drawer.current.close(); }
    onNavigate(next);
  }
  function paletteKeys(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.currentTarget.close();
      return;
    }
    const buttons = Array.from(palette.current?.querySelectorAll<HTMLButtonElement>("[data-obs-command]") ?? []);
    if (event.key === "Enter" && event.target === searchInput.current && buttons.length) {
      event.preventDefault(); buttons[0].click(); return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.target !== searchInput.current && index < 0) return;
    if (!buttons.length) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && index === 0) { searchInput.current?.focus(); return; }
    buttons[index < 0 ? (event.key === "ArrowUp" ? buttons.length - 1 : 0) :
      Math.min(buttons.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))]?.focus();
  }
  const userBlock = () => <div className="obs-shell-account">
    <div className="obs-shell-account-id"><span className="obs-shell-avatar" aria-hidden="true">{initials(user.name)}</span><span><strong>{user.name}</strong><small>{user.tenantName}</small></span></div>
    <button type="button" onClick={() => void onLogout()} disabled={logoutPending}><LogOut size={17} aria-hidden="true"/>{logoutPending ? "Saindo…" : "Sair"}</button>
    {logoutError && <p role="alert">Não foi possível sair. Tente novamente.</p>}
  </div>;
  return <div className="obs-shell">
    <a href="#obs-shell-main" className="obs-shell-skip" onClick={event => { event.preventDefault(); focusContent(); }}>Ir para conteúdo</a>
    <aside className="obs-shell-sidebar">
      <Brand/><Navigation commands={commands} page={page} onNavigate={navigate}/>{userBlock()}
    </aside>
    <div className="obs-shell-workspace">
      <header className="obs-shell-header">
        <button ref={mobileTrigger} type="button" className="obs-shell-mobile-trigger" aria-label="Abrir navegação" aria-haspopup="dialog" aria-controls="obs-navigation-dialog" onClick={() => { drawer.current?.showModal(); drawerClose.current?.focus(); }}><Menu aria-hidden="true"/></button>
        <div className="obs-shell-context">{current && <span className="obs-shell-area">{current.group}</span>}<small>{user.tenantName}</small><strong>{current?.label ?? "Área de trabalho"}</strong></div>
        {(demoMode||user.executiveDemo) && <span className="obs-shell-demo">{user.executiveDemo?"Demonstração · dados sintéticos":"Ambiente demonstrativo"}</span>}
        <button ref={searchTrigger} type="button" className="obs-shell-search-trigger" aria-haspopup="dialog" aria-controls="obs-command-dialog" aria-keyshortcuts="Control+K Meta+K" onClick={openPalette}><Search size={17} aria-hidden="true"/><span>Buscar comandos</span><kbd>Ctrl/⌘ K</kbd></button>
        {!user.executiveDemo && <SentinelBell />}
        {canAccess("settings") && <button type="button" className="obs-shell-quick-settings" aria-label="Configurações de IA" onClick={() => navigate("settings")}><Settings2 aria-hidden="true" size={18}/></button>}
      </header>
      <main id="obs-shell-main" ref={main} tabIndex={-1} className="page-content obs-shell-content">{children}</main>
    </div>
    <dialog id="obs-navigation-dialog" ref={drawer} className="obs-shell-drawer" aria-label="Menu de navegação" onClose={() => {
      if (drawerRestoreToMain.current) focusContent();
      else mobileTrigger.current?.focus();
      drawerRestoreToMain.current = false;
    }}>
      <div className="obs-shell-drawer-head"><Brand/><button ref={drawerClose} type="button" aria-label="Fechar menu" onClick={() => drawer.current?.close()}><X aria-hidden="true"/></button></div>
      <Navigation commands={commands} page={page} onNavigate={navigate}/>{userBlock()}
    </dialog>
    <dialog id="obs-command-dialog" ref={palette} className="obs-shell-palette" aria-label="Busca de comandos" onKeyDown={paletteKeys} onClose={() => {
      if (restoreToMain.current) focusContent();
      else {
        const opener = paletteOpener.current;
        if (opener?.isConnected && opener !== document.body && opener.getClientRects().length) opener.focus();
        if (!opener || opener === document.body || document.activeElement !== opener) searchTrigger.current?.focus();
      }
      paletteOpener.current = null;
      restoreToMain.current = false;
    }}>
      <>
        <div className="obs-shell-palette-head"><label htmlFor="obs-command-search">Ir para módulo</label><button type="button" aria-label="Fechar busca" onClick={() => palette.current?.close()}><X size={20} aria-hidden="true"/></button></div>
        <input ref={searchInput} id="obs-command-search" type="search" placeholder="Ex.: incidentes, relatórios…" value={query} onChange={event => setQuery(event.target.value)} autoComplete="off"/>
        <p className="obs-shell-result-count" role="status">{results.length} {results.length === 1 ? "resultado" : "resultados"}</p>
        <div className="obs-shell-results">{results.map(c => {
          const Icon = ICONS[c.id];
          return <button type="button" key={c.id} data-obs-command onClick={() => navigate(c.id)}><Icon size={19} aria-hidden="true"/><span><strong>{c.label}</strong><small>{c.group}</small></span></button>;
        })}{!results.length && <p>Nenhum módulo encontrado.</p>}</div>
        <footer>↑ ↓ navegar · Enter abrir · Esc fechar</footer>
      </>
    </dialog>
  </div>;
}
