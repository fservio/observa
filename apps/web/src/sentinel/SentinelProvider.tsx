import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Bell, X } from "lucide-react";
import { api, ApiError } from "../api";
import { Button } from "../design-system";
import type { User } from "../types";
import { SentinelInbox } from "./SentinelInbox";
import type { SentinelFeed } from "./types";
import "./sentinel.css";

type State = "loading" | "ready" | "failed" | "expired" | "disabled" | "demo";
type Sentinel = {
  data: SentinelFeed | null;
  state: State;
  updating: boolean;
  busy: string | null;
  ackError: boolean;
  open: () => void;
  refresh: () => Promise<void>;
  acknowledge: (id: string) => Promise<void>;
};
const Context = createContext<Sentinel | null>(null);

export function timestamp(value: string | null) {
  if (!value) return null;
  const utc = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u.test(value) ? value.replace(" ", "T") + "Z" : value;
  const epoch = Date.parse(utc);
  return Number.isFinite(epoch) ? epoch : null;
}

function isFresh(s: Sentinel) {
  const epoch = timestamp(s.data?.lastScanAt ?? null);
  const age = epoch === null ? Infinity : Date.now() - epoch;
  return s.state === "ready" && age >= -60_000 && age <= 600_000;
}

export function SentinelProvider({ user, children }: { user: User; children: ReactNode }) {
  const { id, tenantId, executiveDemo } = user;
  const [data, setData] = useState<SentinelFeed | null>(null);
  const [state, setState] = useState<State>(api.demoMode || executiveDemo ? "demo" : "loading");
  const [updating, setUpdating] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [ackError, setAckError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  const blocked = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const mounted = useRef(false);

  const handleError = useCallback((error: unknown) => {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403 || error.code === "sentinel_disabled")) {
      setData(null);
      blocked.current = true;
      setState(error.code === "sentinel_disabled" ? "disabled" : "expired");
    } else {
      setState("failed");
    }
  }, []);

  const refresh = useCallback(async () => {
    if (api.demoMode || executiveDemo) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setUpdating(true);
    try {
      const feed = await api.sentinelInbox({ id, tenantId }, controller.signal);
      if (!mounted.current || controller.signal.aborted) return;
      if (!Array.isArray(feed.items) || !Number.isSafeInteger(feed.unread) || feed.unread < 0) throw new Error("Invalid inbox");
      setData(feed);
      setState("ready");
      blocked.current = false;
    } catch (error) {
      if (mounted.current && !controller.signal.aborted) handleError(error);
    } finally {
      if (mounted.current && !controller.signal.aborted) setUpdating(false);
    }
  }, [id, tenantId, executiveDemo, handleError]);

  useEffect(() => {
    mounted.current = true;
    const poll = () => {
      if (!blocked.current && document.visibilityState === "visible") void refresh();
    };
    if (!api.demoMode) {
      poll();
      const timer = window.setInterval(poll, 30_000);
      document.addEventListener("visibilitychange", poll);
      return () => {
        mounted.current = false;
        request.current?.abort();
        mutation.current?.abort();
        window.clearInterval(timer);
        document.removeEventListener("visibilitychange", poll);
      };
    }
    return () => { mounted.current = false; };
  }, [refresh]);

  async function acknowledge(alertId: string) {
    if (mutation.current || state !== "ready") return;
    const controller = new AbortController();
    mutation.current = controller;
    setBusy(alertId);
    setAckError(false);
    try {
      await api.acknowledgeSentinel({ id, tenantId }, alertId, controller.signal);
      if (mounted.current && !controller.signal.aborted) await refresh();
    } catch (error) {
      if (mounted.current && !controller.signal.aborted) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403 || error.code === "sentinel_disabled")) {
          request.current?.abort();
          setUpdating(false);
          handleError(error);
        } else setAckError(true);
      }
    } finally {
      mutation.current = null;
      if (mounted.current && !controller.signal.aborted) setBusy(null);
    }
  }

  function open() {
    if (!dialog.current || document.querySelector('dialog[open], [aria-modal="true"]')) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current.showModal();
    close.current?.focus();
  }

  const value: Sentinel = { data, state, updating, busy, ackError, open, refresh, acknowledge };
  return <Context.Provider value={value}>
    {children}
    <dialog ref={dialog} id="sentinel-dialog" className="obs-sentinel-dialog" aria-labelledby="sentinel-title"
      onClose={() => { if (opener.current?.isConnected) opener.current.focus(); opener.current = null; }}>
      <header className="obs-sentinel-head">
        <h2 id="sentinel-title">Central de alertas</h2>
        <button ref={close} type="button" className="obs-sentinel-close" aria-label="Fechar alertas" onClick={() => dialog.current?.close()}>
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      <SentinelInbox feed={data} state={state} updating={updating} stale={!isFresh(value)} busy={busy} ackError={ackError}
        onRefresh={() => void refresh()} onAcknowledge={id => void acknowledge(id)} />
    </dialog>
  </Context.Provider>;
}

export function SentinelBell() {
  const s = useContext(Context);
  if (!s) return null;
  const count = isFresh(s) ? s.data?.unread ?? 0 : 0;
  return <button type="button" className="obs-sentinel-bell" onClick={s.open} aria-haspopup="dialog"
    aria-controls="sentinel-dialog" aria-label={count ? `Central de alertas, ${count} sem reconhecimento` : "Central de alertas"}>
    <Bell size={18} aria-hidden="true" />
    {count > 0 && <span aria-hidden="true">{count > 99 ? "99+" : count}</span>}
  </button>;
}

export function SentinelInvestigationButton() {
  const sentinel=useContext(Context);
  if(!sentinel||sentinel.state==="disabled"||sentinel.state==="demo"||sentinel.state==="expired") return null;
  return <Button variant="secondary" onClick={sentinel.open}>Consultar alertas existentes no Sentinel</Button>;
}

export function SentinelSummary() {
  const s = useContext(Context);
  if (!s || s.state === "demo" || s.state === "disabled") return null;
  const text = isFresh(s) ? `${s.data?.unread ?? 0} sem reconhecimento` :
    s.state === "loading" ? "Consultando alertas…" : s.state === "expired" || s.state === "failed" ? "Consulta indisponível" : "Varredura desatualizada ou indisponível";
  return <section className="obs-card obs-sentinel-summary" aria-labelledby="sentinel-summary-title">
    <div><h2 id="sentinel-summary-title">Sentinel</h2><p>{text}</p></div>
    <Button variant="secondary" onClick={s.open}>Abrir alertas</Button>
  </section>;
}
