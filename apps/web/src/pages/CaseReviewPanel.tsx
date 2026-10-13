import { useEffect, useState } from 'react';
import { api } from '../api';
import type { CaseDetail, ClassificationPolicy, MunicipalityReference, OperationalCase } from '../types';

export function CaseReviewPanel({ detail, disabled, onBusy, onUpdated, onNotice }: {
  detail: CaseDetail; disabled: boolean; onBusy: (busy: boolean) => void;
  onUpdated: (detail: CaseDetail) => void; onNotice: (message: string) => void;
}) {
  const [action, setAction] = useState<'review' | 'merge' | 'split'>('review');
  const [policy, setPolicy] = useState<ClassificationPolicy | null>(null);
  const [cities, setCities] = useState<MunicipalityReference[]>([]);
  const [category, setCategory] = useState(detail.item.category_code ?? '');
  const [city, setCity] = useState(detail.item.municipality_code ?? '');
  const [severity, setSeverity] = useState<string>(detail.item.severity);
  const [note, setNote] = useState(''); const [confirmed, setConfirmed] = useState(false);
  const [title, setTitle] = useState(''); const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState(''); const [targets, setTargets] = useState<OperationalCase[]>([]);
  const [target, setTarget] = useState<OperationalCase | null>(null);
  const [searching, setSearching] = useState(false); const [offset, setOffset] = useState(0); const [pageSize, setPageSize] = useState(0);
  useEffect(() => {
    let active = true;
    Promise.all([api.classificationPolicy(), api.municipalities()]).then(([p, m]) => { if (active) { setPolicy(p); setCities(m); } })
      .catch((error: Error) => { if (active) onNotice(error.message); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (action !== 'merge') return;
    let active = true; setSearching(true);
    const timer = setTimeout(() => {
      api.cases('', search, offset).then((result) => {
        if (active) {
          setPageSize(result.items.length);
          setTargets(result.items.filter((item) => item.id !== detail.item.id && !item.merged_into && !['resolved', 'dismissed'].includes(item.status)));
        }
      }).catch((error: Error) => { if (active) onNotice(error.message); }).finally(() => { if (active) setSearching(false); });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [action, search, offset, detail.item.id]);
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (disabled || !confirmed) return;
    onBusy(true); onNotice('');
    try {
      const input = action === 'review' ? { categoryCode: category, municipalityCode: city || null, severity }
        : action === 'merge' ? { targetId: target?.id, targetVersion: target?.version }
        : { mentionIds: selected, title };
      const result = await api.reviseCase(detail.item.id, action, { ...input, version: detail.item.version, note });
      onUpdated(result); onNotice('Operação concluída e registrada no histórico.');
    } catch (error) { onNotice(error instanceof Error ? error.message : 'Não foi possível concluir a revisão.'); }
    finally { onBusy(false); }
  }
  return <details className="case-review"><summary>Revisar classificação e organização</summary>
    <p className="workflow-help">Somente casos ativos. Após uma alteração, o agrupamento passa a ser manual: novas menções não serão adicionadas automaticamente a este caso. O volume por problema e município continua consolidado no BI.</p>
    <form onSubmit={submit}><fieldset disabled={disabled || Boolean(detail.item.merged_into) || ['resolved', 'dismissed'].includes(detail.item.status)} className="settings-fields">
      <label>Operação<select value={action} onChange={(event) => { setAction(event.target.value as typeof action); setConfirmed(false); }}>
        <option value="review">Corrigir classificação do caso</option><option value="merge">Unir a outro caso</option><option value="split">Separar menções em novo caso</option>
      </select></label>
      {action === 'review' && <>
        <p>A categoria, o município e a gravidade serão aplicados às {detail.item.mention_count} menções. Para corrigir apenas uma parte, separe as menções primeiro. O prazo poderá ser encurtado, nunca prorrogado.</p>
        <label>Categoria<select required value={category} onChange={(event) => { setCategory(event.target.value); setConfirmed(false); }}><option value="">Selecione</option>{policy?.categories.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}</select></label>
        <label>Município<select value={city} onChange={(event) => { setCity(event.target.value); setConfirmed(false); }}><option value="">Não identificado</option>{cities.map((c) => <option key={c.ibgeCode} value={c.ibgeCode}>{c.name}</option>)}</select></label>
        <label>Gravidade<select value={severity} onChange={(event) => { setSeverity(event.target.value); setConfirmed(false); }}>{['P1', 'P2', 'P3', 'P4'].map((s) => <option key={s} value={s}>{s} — {policy?.severities.find((p) => p.code === s)?.label ?? s}</option>)}</select></label>
        <p className="workflow-help">A decisão humana substitui a classificação vigente; os resultados originais da IA permanecem no histórico de processamento.</p>
      </>}
      {action === 'merge' && <>
        <p>As menções irão para o destino. O caso original será marcado como incorporado, mantendo seu histórico. Os casos precisam ter a mesma categoria e município; o menor prazo será preservado.</p>
        <label>Buscar destino<input value={search} onChange={(event) => { setSearch(event.target.value); setOffset(0); setTarget(null); setConfirmed(false); }} /></label>
        <label>Caso de destino<select required value={target?.id ?? ''} disabled={searching} onChange={(event) => { setTarget(targets.find((c) => c.id === event.target.value) ?? null); setConfirmed(false); }}><option value="">{searching ? 'Buscando…' : 'Selecione um caso ativo'}</option>{targets.map((c) => <option key={c.id} value={c.id}>{c.title} · {c.mention_count} menções</option>)}</select></label>
        <div className="workflow-pagination"><button type="button" className="secondary-button" disabled={!offset || searching} onClick={() => { setOffset(offset - 50); setTarget(null); setConfirmed(false); }}>Anterior</button><span>Página {offset / 50 + 1}</span><button type="button" className="secondary-button" disabled={pageSize < 50 || searching} onClick={() => { setOffset(offset + 50); setTarget(null); setConfirmed(false); }}>Próxima</button></div>
        {target && <p>Destino: {target.title} · {target.category} · {target.municipality ?? 'Não identificado'}. {target.mention_count + detail.item.mention_count} menções após a união.</p>}
      </>}
      {action === 'split' && <>
        <p>O novo caso começará aberto, com o responsável e o prazo atuais. As respostas vinculadas às menções serão preservadas. Selecione apenas parte das menções.</p>
        <label>Título do novo caso<input required maxLength={240} value={title} onChange={(event) => { setTitle(event.target.value); setConfirmed(false); }} /></label>
        <div className="case-split-list">{detail.mentions.map((m) => <label className="settings-check" key={m.id}><input type="checkbox" checked={selected.includes(m.id)} onChange={(event) => { setSelected(event.target.checked ? [...selected, m.id] : selected.filter((id) => id !== m.id)); setConfirmed(false); }} /><span>{m.title || m.content.slice(0, 160)} <small>({m.channel})</small></span></label>)}</div>
        <p className="workflow-help">{selected.length} selecionadas de {detail.item.mention_count}. Exibidas até 100 menções recentes; casos com mais de 500 menções ainda não permitem estas operações.</p>
      </>}
      <label>Justificativa obrigatória<textarea required maxLength={4000} rows={3} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      <label className="settings-check"><input type="checkbox" required checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />Conferi o alcance da alteração e confirmo a operação.</label>
      <button className="primary-button" disabled={!confirmed || !note.trim() || (action === 'review' && (!policy || !cities.length)) || (action === 'merge' && (!target || searching)) || (action === 'split' && (!selected.length || selected.length >= detail.item.mention_count))}>Confirmar {action === 'review' ? 'revisão' : action === 'merge' ? 'união' : 'separação'}</button>
    </fieldset></form>
  </details>;
}
