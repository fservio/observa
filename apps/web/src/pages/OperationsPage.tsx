import { useEffect, useRef, useState } from "react";
import { RefreshCw, RotateCcw } from "lucide-react";
import { api, request } from "../api";
import type { JobHistory, User, WorkJob } from "../types";
type Efficiency = {
  score: number | null;
  history: {total:number;completed:number;failed:number} | null;
  windows: {days:number;mentions:{total:number;completed:number}|null;runs:{observed:number;completed:number}|null}[];
  inventory:{catalogSources:number;activeSources:number;sentinelCheckpoint:string|null;quoteDay:string|null};
};

const states: Record<string, string> = { pending: 'Pendente', dispatched: 'Enviado à fila', processing: 'Processando', completed: 'Concluído', failed: 'Falha' };
export function OperationsPage({ user }: { user: User }) {
  const canOperate = !api.demoMode && ['platform_admin', 'tenant_admin', 'technician', 'operator'].includes(user.role);
  const canViewEfficiency = !api.demoMode && ["platform_admin","tenant_admin","director"].includes(user.role);
  const [efficiency,setEfficiency] = useState<Efficiency|null>(null);
  const [efficiencyError,setEfficiencyError] = useState(false);
  const [items, setItems] = useState<WorkJob[]>([]); const [counts, setCounts] = useState<Array<{ state: string; count: number }>>([]);
  const [offset, setOffset] = useState(0); const [revision, setRevision] = useState(0); const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState(''); const [history, setHistory] = useState<JobHistory[] | null>(null); const [historyTitle, setHistoryTitle] = useState(''); const selected = useRef(0);
  useEffect(() => {
    let active = true; setLoading(true);
    api.jobs(offset).then((result) => { if (active) { setItems(result.items); setCounts(result.counts); } })
      .catch((error: Error) => { if (active) setNotice(error.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [offset, revision]);
  useEffect(() => () => { selected.current++; }, []);
  useEffect(() => {
    if (!canViewEfficiency) return;
    const controller = new AbortController();
    setEfficiencyError(false);
    void request<Efficiency>("/api/operations/efficiency",{signal:controller.signal})
      .then(result => { if (!controller.signal.aborted) setEfficiency(result); })
      .catch(() => { if (!controller.signal.aborted) setEfficiencyError(true); });
    return () => controller.abort();
  },[canViewEfficiency,revision]);
  async function action(id?: string) {
    setBusy(true); setNotice('');
    try { const result = id ? await api.retryJob(id) : await api.recoverJobs(); setNotice(`${result.sent} trabalhos enviados; ${result.deferred} preservados para nova tentativa de envio. Classificações dependem da IA habilitada.`); setRevision((value) => value + 1); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Falha na operação.'); }
    finally { setBusy(false); }
  }
  async function openHistory(job: WorkJob) {
    const requestId = ++selected.current; setHistory(null); setHistoryTitle('Carregando histórico…');
    try { const result = await api.jobHistory(job.id); if (requestId === selected.current) { setHistory(result.items); setHistoryTitle(job.source_name ?? job.mention_title ?? 'Classificação'); } }
    catch (error) { if (requestId === selected.current) setNotice(error instanceof Error ? error.message : 'Falha no histórico.'); }
  }
  return <div><section className="page-header compact-header"><div><span className="eyebrow">Saúde da operação</span><h1>Coletas e processamento</h1><p>Trabalhos persistidos, tentativas e recuperação de falhas.</p></div><div className="header-actions"><button className="secondary-button" disabled={loading || busy} onClick={() => setRevision((value) => value + 1)}><RefreshCw />Atualizar</button><button className="primary-button" disabled={!canOperate || busy} onClick={() => action()}><RotateCcw />Recuperar pendências</button></div></section>
    {notice && <div className="inline-notice" role="status">{notice}</div>}{api.demoMode && <p className="settings-warning">Não há execuções reais no modo demonstrativo. O histórico aparece após conectar o servidor e iniciar uma coleta.</p>}
    {canViewEfficiency && <section className="panel case-editor" aria-label="Eficiência operacional">
      <h2>Eficiência operacional</h2>
      {efficiencyError ? <p>Indicadores indisponíveis. Atualize para consultar novamente.</p> : !efficiency ? <p>Carregando indicadores…</p> : <>
        <p>{efficiency.score == null ? "OEI sem medição representativa." : `OEI: ${efficiency.score}%.`}</p>
        <p>{efficiency.inventory.activeSources} fontes ativas de {efficiency.inventory.catalogSources} cadastradas.</p>
        {!!efficiency.history?.total && <p>Histórico importado: {efficiency.history.completed} classificações concluídas de {efficiency.history.total}; {efficiency.history.failed} com falha.</p>}
        {efficiency.windows.map(window => <p key={window.days}>Últimos {window.days} dias · {window.runs?.observed ?? 0} coletas agendadas registradas · {window.mentions?.completed ?? 0} classificações concluídas de {window.mentions?.total ?? 0} menções capturadas no período.</p>)}
      </>}
    </section>}
    <div className="operation-counts">{Object.entries(states).map(([state, label]) => <article className="panel" key={state}><strong>{counts.find((item) => item.state === state)?.count ?? 0}</strong><span>{label}</span></article>)}</div>
    <section className="panel"><div className="table-wrap"><table className="data-table"><thead><tr><th>Fonte / menção</th><th>Etapa</th><th>Situação</th><th>Tentativas totais</th><th>Encontradas / novas</th><th>Ações</th></tr></thead><tbody>{items.map((job) => <tr key={job.id}><td><strong>{job.source_name ?? job.mention_title ?? 'Menção coletada'}</strong>{job.last_error && <p className="job-error">{job.last_error}</p>}</td><td>{job.kind === 'collect_source' ? 'Coleta' : 'Classificação'}</td><td>{states[job.state]}</td><td>{job.total_attempts}</td><td>{job.kind === 'collect_source' ? `${job.found} / ${job.created}` : '—'}</td><td><button className="text-button" onClick={() => openHistory(job)}>Histórico</button>{job.state === 'failed' && <button className="text-button" disabled={!canOperate || busy} onClick={() => action(job.id)}>Reprocessar</button>}</td></tr>)}</tbody></table></div>
      {!items.length && <p className="workflow-empty">{loading ? 'Carregando trabalhos…' : 'Nenhum trabalho nesta página.'}</p>}<div className="workflow-pagination"><button className="secondary-button" disabled={offset === 0 || loading} onClick={() => setOffset((value) => Math.max(0, value - 50))}>Anterior</button><span>Página {offset / 50 + 1}</span><button className="secondary-button" disabled={items.length < 50 || loading} onClick={() => setOffset((value) => value + 50)}>Próxima</button></div>
    </section><p className="workflow-help">Até três tentativas por ciclo de processamento. A recuperação automática ocorre a cada cinco minutos, sem mudar os três horários de coleta. Reprocessar uma coleta pode consumir créditos do provedor.</p>
    {historyTitle && <section className="panel case-editor"><h2>{historyTitle}</h2>{history?.length === 0 && <p>Nenhuma tentativa iniciada. O trabalho pode estar aguardando fila ou configuração da IA.</p>}<ol className="case-timeline">{history?.map((item, index) => <li key={index}><strong>Tentativa {item.attempt} · {item.outcome === 'started' ? 'Iniciada' : item.outcome === 'completed' ? 'Concluída' : 'Falhou'}</strong><p>{item.error ?? 'Evento registrado'} · {item.created_at} UTC</p></li>)}</ol></section>}
  </div>;
}
