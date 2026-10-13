import { useEffect, useState } from 'react';
import { api } from '../api';
import type { User } from '../types';

type Discovery = Awaited<ReturnType<typeof api.webDiscoveries>>[number];
export function WebDiscoveries({ user }: { user: User }) {
  const [items, setItems] = useState<Discovery[]>([]);
  const [selected, setSelected] = useState<Discovery | null>(null);
  const [status, setStatus] = useState('pending');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const canReview = ['platform_admin', 'tenant_admin', 'operator'].includes(user.role);
  const load = () => api.webDiscoveries(status).then(setItems).catch((e: Error) => setNotice(e.message));
  useEffect(() => { void load(); }, [status]);
  async function review(id: string, input: Parameters<typeof api.reviewWebDiscovery>[1]) {
    setSaving(true); setNotice('');
    try { await api.reviewWebDiscovery(id, input); setSelected(null); await load(); setNotice(input.action === 'accept' ? 'Conteúdo confirmado. A classificação seguirá em Coletas e processamento.' : 'Descoberta descartada; histórico preservado.'); }
    catch (e) { setNotice(e instanceof Error ? e.message : 'Não foi possível revisar.'); }
    finally { setSaving(false); }
  }
  return <section className="panel sources-panel">
    <div className="panel-heading"><div><h2>Descobertas da busca OpenAI</h2><p>A leitura automática valida o corpo original e aplica os termos. Links sem leitura ou localização confirmada ficam aqui para acompanhamento ou revisão.</p></div><button className="secondary-button" onClick={() => void load()}>Atualizar</button></div>
    {notice && <p role="status" className="settings-warning">{notice}</p>}
    <label>Mostrar <select value={status} onChange={e => setStatus(e.target.value)}><option value="pending">Pendentes</option><option value="accepted">Incorporadas</option><option value="dismissed">Descartadas</option></select></label>
    <div className="table-wrap"><table className="data-table"><thead><tr><th>Referência</th><th>Fonte de busca</th><th>Revisão</th></tr></thead><tbody>
      {items.map(item => <tr key={item.id}><td><a href={item.canonical_url} target="_blank" rel="noopener noreferrer">{item.title}</a><small className="cell-subtitle">{new URL(item.canonical_url).hostname}</small></td><td>{item.source_name}{Boolean(item.automatic) && <small className="cell-subtitle">{item.reading_state === "failed" ? "Leitura exige revisão" : item.reading_state === "processed" ? "Matéria incorporada" : "Leitura automática"}</small>}{item.reading_error && <small className="cell-subtitle">{item.reading_error}</small>}</td><td>{status === 'pending' && canReview ? <><button className="text-button" disabled={saving} onClick={() => { setNotice(''); setSelected(item); }}>Revisar original</button><button className="text-button" disabled={saving} onClick={() => void review(item.id, { action: 'dismiss' })}>Descartar</button></> : status === 'pending' ? 'Aguardando operador' : status === 'accepted' ? 'Incorporada ao monitoramento' : 'Descartada'}</td></tr>)}
      {!items.length && <tr><td colSpan={3}>Nenhuma descoberta nesta situação.</td></tr>}
    </tbody></table></div><p className="form-note">Até 100 registros por vez, dos mais antigos aos mais recentes. Descobertas pendentes e descartadas não entram no BI.</p>
    {selected && <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="discovery-title">
      <div className="modal-head"><h2 id="discovery-title">Confirmar conteúdo original</h2><button className="text-button" onClick={() => setSelected(null)}>Fechar</button></div>
      <form className="source-form" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); void review(selected.id, { action: 'accept', title: String(form.get('title')), content: String(form.get('content')), confirmed: form.get('confirmed') === 'on' }); }}>
        <a className="full-field" href={selected.canonical_url} target="_blank" rel="noopener noreferrer">Abrir a publicação original</a>
        <p className="form-note full-field">Leia a referência e cole o texto original relevante. Não use resumo gerado por IA. A data e a cidade da consulta não serão atribuídas à publicação.</p>
        <label className="full-field">Título confirmado<input name="title" required maxLength={500} defaultValue={selected.title} /></label>
        <label className="full-field">Texto original<textarea name="content" rows={8} minLength={20} maxLength={30000} required /></label>
        <label className="full-field"><input name="confirmed" type="checkbox" required /> Conferi a fonte e o texto informado corresponde à publicação.</label>
        {notice && <p className="settings-warning full-field" role="alert">{notice}</p>}
        <div className="modal-actions full-field"><button className="primary-button" disabled={saving}>{saving ? 'Salvando…' : 'Confirmar e encaminhar à classificação'}</button></div>
      </form>
    </section></div>}
  </section>;
}
