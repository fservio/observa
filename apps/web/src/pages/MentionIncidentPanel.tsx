import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { Incident, MentionIncident } from '../types';

export function MentionIncidentPanel({ mentionId, municipalityCode, disabled, onChanged }: {
  mentionId: string; municipalityCode?: string; disabled: boolean; onChanged: () => void;
}) {
  const [link, setLink] = useState<MentionIncident | null>(null);
  const [items, setItems] = useState<Incident[]>([]); const [target, setTarget] = useState<Incident | null>(null);
  const [search, setSearch] = useState(''); const [offset, setOffset] = useState(0); const [pageSize, setPageSize] = useState(0);
  const [note, setNote] = useState(''); const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false); const [searching, setSearching] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; api.mentionIncident(mentionId).then((r) => { if (alive.current) setLink(r); })
    .catch((e: Error) => { if (alive.current) setNotice(e.message); }); return () => { alive.current = false; }; }, [mentionId]);
  useEffect(() => {
    if (!municipalityCode) return;
    let live = true; setSearching(true);
    const timer = setTimeout(() => { api.incidents(search, '', municipalityCode, offset).then((r) => { if (live) { setItems(r.items.filter((i) => i.status !== 'closed')); setPageSize(r.items.length); } })
      .catch((e: Error) => { if (live) setNotice(e.message); }).finally(() => { if (live) setSearching(false); }); }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [search, offset, municipalityCode]);
  async function save(remove = false) {
    if (!link || disabled || !note.trim()) return; setBusy(true); setNotice('');
    try { const r = await api.linkIncident(mentionId, { version: link.version, incidentId: remove ? null : target?.id, incidentVersion: target?.version, note });
      if (alive.current) { setLink(r); setNote(''); setTarget(null); setNotice('Vínculo registrado. Gere uma nova sugestão para usar o contexto atual.'); onChanged(); }
    } catch (e) { if (alive.current) setNotice(e instanceof Error ? e.message : 'Falha ao vincular.'); }
    finally { if (alive.current) setBusy(false); }
  }
  return <details className="case-review"><summary>Incidente operacional vinculado</summary>
    {!link && <p>Carregando vínculo…</p>}
    {link && <><p>{link.incident ? link.incident.title : 'Nenhum incidente vinculado.'}</p><p className="workflow-help">{link.usable ? 'Fatos confirmados e válidos disponíveis para a próxima geração.' : 'Sem fatos operacionais válidos para a IA. Vínculo em apuração, vencido ou incompatível não confirma a reclamação.'}</p>
      {link.incident && <blockquote>{link.incident.public_message || 'Nenhum fato liberado para comunicação.'}</blockquote>}
      {!municipalityCode && <p className="settings-warning">Classifique o município da menção antes de vincular um incidente.</p>}
      <fieldset className="settings-fields" disabled={disabled || busy || api.demoMode}>
        <label>Buscar incidente do mesmo município<input disabled={!municipalityCode} value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); setTarget(null); }} /></label>
        <label>Incidente<select disabled={!municipalityCode || searching} value={target?.id ?? ''} onChange={(e) => setTarget(items.find((i) => i.id === e.target.value) ?? null)}><option value="">{searching ? 'Buscando…' : 'Selecione'}</option>{items.map((i) => <option value={i.id} key={i.id}>{i.title}</option>)}</select></label>
        <div className="workflow-pagination"><button type="button" className="secondary-button" disabled={!offset || searching} onClick={() => { setOffset(offset - 50); setTarget(null); }}>Anterior</button><span>{offset / 50 + 1}</span><button type="button" className="secondary-button" disabled={pageSize < 50 || searching} onClick={() => { setOffset(offset + 50); setTarget(null); }}>Próxima</button></div>
        <p className="workflow-help">Confira bairro, período e problema. Coincidência de município não comprova relação. Cadastre e revalide informações em Incidentes operacionais.</p>
        {target && <p>{target.public_message || 'Em apuração, sem fatos autorizados.'}</p>}
        <label>Justificativa do vínculo ou retirada<textarea maxLength={4000} rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <button type="button" className="primary-button" disabled={!target || !note.trim() || searching} onClick={() => save()}>Confirmar relação com esta menção</button>
        {link.incident && <button type="button" className="secondary-button" disabled={!note.trim()} onClick={() => save(true)}>Retirar vínculo</button>}
      </fieldset>
      <button type="button" className="text-button" disabled={busy} onClick={() => { api.mentionIncident(mentionId).then((r) => { if (alive.current) setLink(r); }).catch((e: Error) => { if (alive.current) setNotice(e.message); }); }}>Recarregar vínculo</button>
      {link.events.length > 0 && <ol className="case-timeline">{link.events.map((e, k) => <li key={`${e.created_at}:${k}`}>{e.actor_name}: {e.note}</li>)}</ol>}
    </>}{notice && <p role="status">{notice}</p>}
  </details>;
}
