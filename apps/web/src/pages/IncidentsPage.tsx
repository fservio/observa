import { useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Save } from 'lucide-react';
import { api } from '../api';
import type { Incident, IncidentDetail, MunicipalityReference, User } from '../types';

export const incidentStatuses: Record<string, string> = { investigating: 'Em apuração', confirmed: 'Confirmado', in_progress: 'Em execução', normalized: 'Normalizado', closed: 'Encerrado / retirado' };
const types = { interruption: 'Interrupção', works: 'Obra ou manutenção', normalization: 'Normalização', other: 'Outro' };
export function incidentDate(value: string | null) { return value ? new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`).toLocaleString('pt-BR', { timeZone: 'America/Fortaleza' }) : 'Não informado'; }
function local(value?: string | null) { return value ? new Date(Date.parse(value) - 3 * 3600000).toISOString().slice(0, 16) : ''; }
function iso(value: string) { return value ? new Date(`${value}:00-03:00`).toISOString() : null; }

export function IncidentsPage({ user }: { user: User }) {
  const canEdit = !api.demoMode && !user.executiveDemo && ['platform_admin', 'tenant_admin', 'operator'].includes(user.role);
  const [items, setItems] = useState<Incident[]>([]); const [detail, setDetail] = useState<IncidentDetail | null>(null);
  const [cities, setCities] = useState<MunicipalityReference[]>([]);
  const [search, setSearch] = useState(''); const [status, setStatus] = useState(''); const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(true); const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0); const [formKey, setFormKey] = useState(0); const selection = useRef(0);
  useEffect(() => { let live = true; api.municipalities().then((v) => { if (live) setCities(v); }).catch((e: Error) => { if (live) setNotice(e.message); }); return () => { live = false; selection.current++; }; }, []);
  useEffect(() => {
    let live = true; setLoading(true);
    const timer = setTimeout(() => { api.incidents(search, status, '', offset).then((r) => { if (live) setItems(r.items); })
      .catch((e: Error) => { if (live) setNotice(e.message); }).finally(() => { if (live) setLoading(false); }); }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [search, status, offset, revision]);
  async function open(id: string) {
    const seq = ++selection.current; setBusy(true); setNotice('');
    try { const value = await api.incident(id); if (seq === selection.current) { setDetail(value); setFormKey((v) => v + 1); } }
    catch (e) { if (seq === selection.current) setNotice(e instanceof Error ? e.message : 'Falha ao abrir.'); }
    finally { if (seq === selection.current) setBusy(false); }
  }
  return <div>
    <section className="page-header compact-header"><div><span className="eyebrow">Informação operacional</span><h1>Incidentes operacionais</h1><p>Obras, interrupções e normalizações, com confirmação rastreável.</p></div><button className="primary-button" disabled={!canEdit || busy} onClick={() => { setDetail(null); setFormKey((v) => v + 1); setNotice(''); }}><Plus />Novo incidente</button></section>
    {notice && <div className="inline-notice" role="status">{notice}</div>}
    {api.demoMode && <p className="settings-warning">Prévia sem incidentes fictícios. O cadastro e os vínculos exigem o ambiente conectado; os campos abaixo são somente leitura.</p>}
    <div className="workflow-filters"><label>Buscar título ou município<input value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} /></label><label>Situação<select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}><option value="">Todas</option>{Object.entries(incidentStatuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label><button className="secondary-button" disabled={busy} onClick={() => setRevision((v) => v + 1)}><RefreshCw />Atualizar</button></div>
    <div className="case-workspace"><section className="panel"><div className="panel-heading"><h2>Registros</h2><span>{loading ? 'Carregando…' : `${items.length} nesta página`}</span></div>
      {!loading && !items.length && <p className="workflow-empty">Nenhum incidente encontrado. Cadastre informações recebidas da operação; relatos públicos não comprovam um incidente.</p>}
      {items.map((i) => <button key={i.id} disabled={busy} className={`case-list-item ${detail?.item.id === i.id ? 'selected' : ''}`} onClick={() => open(i.id)}><strong>{i.title}</strong><span>{i.municipality} · {incidentStatuses[i.status]}</span><small>Validade: {incidentDate(i.valid_until)}{i.valid_until && Date.parse(i.valid_until) <= Date.now() ? ' · Revalidação necessária' : ''}</small></button>)}
      <div className="workflow-pagination"><button className="secondary-button" disabled={!offset || loading} onClick={() => setOffset(offset - 50)}>Anterior</button><span>Página {offset / 50 + 1}</span><button className="secondary-button" disabled={items.length < 50 || loading} onClick={() => setOffset(offset + 50)}>Próxima</button></div>
    </section><section className="panel case-editor"><h2>{detail ? 'Atualizar incidente' : 'Novo incidente'}</h2>
      {detail && <button className="text-button" disabled={busy} onClick={() => open(detail.item.id)}>Recarregar registro</button>}
      <IncidentForm key={formKey} detail={detail} cities={cities} disabled={!canEdit || busy} onBusy={setBusy} onNotice={setNotice} onSaved={(v) => { setDetail(v); setFormKey((k) => k + 1); setRevision((k) => k + 1); }} />
      {detail && <><h3>Histórico de confirmação</h3><p className="workflow-help">Até 100 eventos recentes. Alterar a situação não encerra automaticamente reclamações.</p><ol className="case-timeline">{detail.events.map((e) => <li key={e.id}><strong>{e.actor_name} · {incidentDate(e.created_at)}</strong><p>{e.note}</p><p className="workflow-help">Situação registrada: {incidentStatuses[JSON.parse(e.after_json).status] ?? 'Registro'}</p></li>)}</ol></>}
    </section></div>
  </div>;
}

function IncidentForm({ detail, cities, disabled, onBusy, onNotice, onSaved }: { detail: IncidentDetail | null; cities: MunicipalityReference[]; disabled: boolean;
  onBusy: (v: boolean) => void; onNotice: (v: string) => void; onSaved: (v: IncidentDetail) => void }) {
  const i = detail?.item;
  const [form, setForm] = useState({ title: i?.title ?? '', incidentType: i?.incident_type ?? 'interruption', municipalityCode: i?.municipality_code ?? '',
    affectedAreas: i ? (JSON.parse(i.affected_areas_json) as string[]).join('; ') : '', publicMessage: i?.public_message ?? '', status: i?.status ?? 'investigating',
    startedAt: local(i?.started_at ?? new Date().toISOString()), estimatedNormalizationAt: local(i?.estimated_normalization_at), normalizedAt: local(i?.normalized_at),
    validUntil: local(i?.valid_until ?? new Date(Date.now() + 86400000).toISOString()), confirmationSource: i?.confirmation_source ?? '', note: '' });
  const [confirmed, setConfirmed] = useState(false);
  function change(key: keyof typeof form, value: string) { setForm((f) => ({ ...f, [key]: value })); setConfirmed(false); }
  const verified = ['confirmed', 'in_progress', 'normalized'].includes(form.status);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); if (disabled) return; onBusy(true); onNotice('');
    try { const saved = await api.saveIncident(i?.id ?? null, { ...form, version: i?.version, confirmed, startedAt: iso(form.startedAt), estimatedNormalizationAt: iso(form.estimatedNormalizationAt), normalizedAt: iso(form.normalizedAt), validUntil: verified ? iso(form.validUntil) : null }); onSaved(saved); onNotice('Incidente salvo com histórico. Nenhuma resposta foi publicada.'); }
    catch (e) { onNotice(e instanceof Error ? e.message : 'Falha ao salvar.'); } finally { onBusy(false); }
  }
  return <form onSubmit={submit}><fieldset disabled={disabled} className="settings-fields">
    <label>Título<input required maxLength={240} value={form.title} onChange={(e) => change('title', e.target.value)} /></label>
    <label>Tipo<select value={form.incidentType} onChange={(e) => change('incidentType', e.target.value)}>{Object.entries(types).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    <label>Município<select required value={form.municipalityCode} onChange={(e) => change('municipalityCode', e.target.value)}><option value="">Selecione</option>{cities.map((c) => <option key={c.ibgeCode} value={c.ibgeCode}>{c.name}</option>)}</select></label>
    <label>Bairros e áreas afetadas<input maxLength={1000} value={form.affectedAreas} onChange={(e) => change('affectedAreas', e.target.value)} placeholder="Delimite o alcance; não presuma que toda a cidade foi afetada." /></label>
    <label>Situação<select value={form.status} onChange={(e) => change('status', e.target.value)}>{Object.entries(incidentStatuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    <p className="workflow-help">Datas e horários no fuso de Fortaleza (UTC−3). Previsão não é confirmação de normalização.</p>
    {([['startedAt', 'Início do incidente'], ['estimatedNormalizationAt', 'Previsão de normalização (opcional)'], ['normalizedAt', 'Normalização efetivamente confirmada']] as const).map(([key, label]) => <label key={key}>{label}<input type="datetime-local" required={key === 'startedAt' || (key === 'normalizedAt' && form.status === 'normalized')} value={form[key]} onChange={(e) => change(key, e.target.value)} /></label>)}
    <label>Fonte interna da confirmação<textarea required={verified} maxLength={1000} rows={2} value={form.confirmationSource} onChange={(e) => change('confirmationSource', e.target.value)} placeholder="Ex.: boletim operacional, protocolo e setor responsável. Não inclua senhas." /></label>
    <label>Fatos autorizados para comunicação<textarea required={verified} maxLength={4000} rows={5} value={form.publicMessage} onChange={(e) => change('publicMessage', e.target.value)} placeholder="Somente informações verificadas e liberadas para uso público. Inclua aqui qualquer previsão autorizada, identificada como estimativa." /></label>
    <p className="workflow-help">Somente este texto e a delimitação territorial apoiarão a IA. A fonte interna não é enviada. Não inclua dados pessoais desnecessários.</p>
    {verified && <><label>Revalidar a informação até<input required type="datetime-local" value={form.validUntil} onChange={(e) => change('validUntil', e.target.value)} /></label><p className="workflow-help">Validade máxima inicial: 7 dias. Após o vencimento, os fatos deixam de alimentar novas respostas, sem apagar o registro.</p></>}
    <label>Justificativa da atualização<textarea required rows={3} maxLength={4000} value={form.note} onChange={(e) => change('note', e.target.value)} /></label>
    {verified && <label className="settings-check"><input type="checkbox" required checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />Conferi a fonte, a abrangência e os fatos autorizados para comunicação.</label>}
    <button className="primary-button" disabled={verified && !confirmed}><Save />Salvar incidente</button>
  </fieldset></form>;
}
