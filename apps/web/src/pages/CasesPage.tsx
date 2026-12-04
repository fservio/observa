import { useEffect, useRef, useState } from "react";
import { ClipboardList, RefreshCw, Save, X } from "lucide-react";
import { api } from "../api";
import { CaseReviewPanel } from './CaseReviewPanel';
import type { CaseDetail, OperationalCase, User } from "../types";

const statuses: Record<string, string> = { open: 'Aberto', monitoring: 'Em acompanhamento', awaiting_information: 'Aguardando informações', responded: 'Respondido', resolved: 'Resolvido', dismissed: 'Descartado' };
function date(value?: string) { return value ? new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`).toLocaleString('pt-BR') : '—'; }

export function CasesPage({ user, initialCaseId }: { user: User; initialCaseId?: string }) {
  const canEdit = !api.demoMode && !user.executiveDemo && ['platform_admin', 'tenant_admin', 'operator'].includes(user.role);
  const [items, setItems] = useState<OperationalCase[]>([]);
  const [status, setStatus] = useState(''); const [search, setSearch] = useState(''); const [offset, setOffset] = useState(0);
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [assignees, setAssignees] = useState<Array<{ id: string; name: string }>>([]);
  const [nextStatus, setNextStatus] = useState('open'); const [assignedTo, setAssignedTo] = useState(''); const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true); const [busy, setBusy] = useState(false); const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0); const selection = useRef(0);
  useEffect(() => {
    let active = true; setLoading(true);
    const timer = window.setTimeout(() => {
      api.cases(status, search, offset).then((result) => { if (active) setItems(result.items); })
        .catch((error: Error) => { if (active) setNotice(error.message); }).finally(() => { if (active) setLoading(false); });
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [status, search, offset, revision]);
  useEffect(() => {
    let active = true;
    api.assignees().then((result) => { if (active) setAssignees(result.items); }).catch((error: Error) => { if (active) setNotice(error.message); });
    return () => { active = false; selection.current++; };
  }, []);
  function display(value: CaseDetail) { setDetail(value); setNextStatus(value.item.status); setAssignedTo(value.item.assigned_to ?? ''); setNote(''); }
  async function open(id: string) {
    const requestId = ++selection.current; setDetail(null); setNotice('Carregando caso…');
    try { const value = await api.caseDetail(id); if (requestId === selection.current) { display(value); setNotice(''); } }
    catch (error) { if (requestId === selection.current) setNotice(error instanceof Error ? error.message : 'Falha ao abrir caso.'); }
  }
  useEffect(() => {
    if (!initialCaseId || !/^[A-Za-z0-9_-]{1,128}$/u.test(initialCaseId) || api.demoMode) return;
    let active = true;
    const requestId = ++selection.current;
    api.caseDetail(initialCaseId).then(value => { if (active && selection.current === requestId) display(value); })
      .catch(() => { if (active && selection.current === requestId) setNotice("Caso indisponível para esta sessão."); });
    return () => { active = false; };
  }, [initialCaseId]);
  async function save(event: React.FormEvent) {
    event.preventDefault(); if (!detail || !canEdit) return;
    const requestId = selection.current; setBusy(true); setNotice('');
    try {
      const updated = await api.updateCase(detail.item.id, { version: detail.item.version, status: nextStatus, assignedTo: assignedTo || null, note });
      if (requestId === selection.current) { display(updated); setNotice('Alteração salva no histórico do caso.'); setRevision((value) => value + 1); }
    } catch (error) { if (requestId === selection.current) setNotice(error instanceof Error ? error.message : 'Falha ao salvar.'); }
    finally { setBusy(false); }
  }
  return <div>
    <section className="page-header compact-header"><div><span className="eyebrow">Gestão das demandas</span><h1>Casos e acompanhamento</h1><p>Responsáveis, providências e histórico de cada problema.</p></div><button className="secondary-button" onClick={() => setRevision((value) => value + 1)} disabled={busy}><RefreshCw />Atualizar lista</button></section>
    {notice && <div className="inline-notice" role="status">{notice}</div>}
    {api.demoMode && <p className="settings-warning">Amostra demonstrativa, sem alterações reais. Responsáveis e histórico ficam disponíveis no ambiente conectado.</p>}
    <div className="workflow-filters"><label>Buscar caso ou município<input value={search} onChange={(event) => { setSearch(event.target.value); setOffset(0); }} /></label><label>Situação<select value={status} onChange={(event) => { setStatus(event.target.value); setOffset(0); }}><option value="">Todas</option>{Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div>
    <div className="case-workspace">
      <section className="panel"><div className="panel-heading"><h2>Demandas</h2><span>{loading ? 'Carregando…' : `${items.length} nesta página`}</span></div>
        {!loading && !items.length && <p className="workflow-empty">Nenhum caso encontrado. Os casos surgem após a classificação das menções.</p>}
        {items.map((item) => <button key={item.id} disabled={busy} className={`case-list-item ${detail?.item.id === item.id ? 'selected' : ''}`} onClick={() => open(item.id)}><span className={`severity severity-${item.severity.toLowerCase()}`}>{item.severity}</span><strong>{item.title}</strong><span>{statuses[item.status] ?? item.status} · {item.mention_count} menções</span><small>{item.assigned_name ?? 'Sem responsável atribuído'}</small></button>)}
        <div className="workflow-pagination"><button className="secondary-button" disabled={offset === 0 || loading} onClick={() => setOffset((value) => Math.max(0, value - 50))}>Anterior</button><span>Página {offset / 50 + 1}</span><button className="secondary-button" disabled={items.length < 50 || loading} onClick={() => setOffset((value) => value + 50)}>Próxima</button></div>
      </section>
      <section className="panel case-editor">{!detail ? <div className="workflow-empty"><ClipboardList /><h2>Selecione um caso</h2><p>Acompanhe o histórico e registre as próximas providências.</p></div> : <>
        <div className="panel-heading"><div><h2>{detail.item.title}</h2><p>{detail.item.category} · {detail.item.municipality ?? 'Município não identificado'}</p></div><button className="icon-button" disabled={busy} onClick={() => { selection.current++; setDetail(null); }} aria-label="Fechar caso"><X /></button></div>
        <p>{detail.item.summary}</p>
        {detail.item.grouping_mode === 'manual' && <p className="workflow-help">Agrupamento manual · novas menções exigem vinculação por união de casos.</p>}
        {detail.item.merged_into && <p className="settings-warning">Caso incorporado; histórico preservado. <button className="text-button" disabled={busy} onClick={() => open(detail.item.merged_into!)}>Abrir caso de destino</button></p>}
        <dl className="workflow-dates"><div><dt>Prazo de resposta</dt><dd>{date(detail.item.sla_due_at)}</dd></div><div><dt>Primeira resposta registrada</dt><dd>{date(detail.item.first_response_at)}</dd></div><div><dt>Resolução</dt><dd>{date(detail.item.resolved_at)}</dd></div></dl>
        <form onSubmit={save}><fieldset disabled={!canEdit || busy || Boolean(detail.item.merged_into)} className="settings-fields"><label>Status<select value={nextStatus} onChange={(event) => setNextStatus(event.target.value)}>{Object.entries(statuses).filter(([value]) => ['resolved', 'dismissed'].includes(detail.item.status) ? value === detail.item.status || value === 'open' : value !== 'open' || detail.item.status === 'open').map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>Responsável<select value={assignedTo} onChange={(event) => setAssignedTo(event.target.value)}><option value="">Sem responsável</option>{assignees.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label><label>Observação ou justificativa<textarea required maxLength={4000} rows={4} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Registre a providência tomada e a evidência disponível." /></label><p className="workflow-help">“Respondido” registra que a comunicação foi realizada fora do sistema. “Resolvido” exige confirmação da solução. Aprovar um rascunho não altera esses status.</p><button className="primary-button" disabled={!note.trim()}><Save />{busy ? 'Salvando…' : 'Salvar acompanhamento'}</button></fieldset></form>
        <button className="text-button" disabled={busy} onClick={() => open(detail.item.id)}>Recarregar este caso</button>
        <CaseReviewPanel key={`${detail.item.id}:${detail.item.version}`} detail={detail} disabled={!canEdit || busy} onBusy={setBusy} onNotice={setNotice} onUpdated={(value) => { display(value); setRevision((v) => v + 1); }} />
        <h3>Histórico</h3>{!detail.events.length && <p>Nenhuma alteração registrada.</p>}<ol className="case-timeline">{detail.events.map((event) => <li key={event.id}><strong>{event.actor_name} · {date(event.created_at)}</strong><p>{event.note}</p></li>)}</ol>
        <h3>Menções vinculadas</h3><p className="workflow-help">Até 100 menções e 100 eventos mais recentes.</p>{detail.mentions.map((mention) => <article className="case-linked-mention" key={mention.id}><strong>{mention.title}</strong><p>{mention.content}</p>{mention.canonical_url && /^https?:\/\//u.test(mention.canonical_url) && <a href={mention.canonical_url} target="_blank" rel="noreferrer">Abrir publicação original</a>}</article>)}
      </>}</section>
    </div>
  </div>;
}
