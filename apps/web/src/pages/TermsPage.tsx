import { useEffect, useMemo, useState } from "react";
import { Ban, CirclePause, CirclePlay, Filter, ListFilter, Plus, Search, ShieldAlert, Tags, X } from "lucide-react";
import { api } from "../api";
import type { MonitoringTerm, User } from "../types";

const channelLabels: Record<string, string> = {
  all: "Todos os canais",
  instagram: "Instagram",
  google: "Google",
  rss: "RSS",
  web: "Sites e portais",
  openai_search: 'Busca OpenAI',
};

const priorityLabels: Record<string, string> = {
  critical: "Crítica",
  high: "Alta",
  normal: "Normal",
  low: "Baixa",
};

function channels(term: MonitoringTerm): string[] {
  try {
    const parsed = JSON.parse(term.channels_json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : ["all"];
  } catch {
    return ["all"];
  }
}

export function TermsPage({ user }: { user: User }) {
  const [terms, setTerms] = useState<MonitoringTerm[]>([]);
  const [search, setSearch] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const canEdit = ["platform_admin", "tenant_admin", "technician", "operator"].includes(user.role) || api.demoMode;

  useEffect(() => {
    api.monitoringTerms().then(setTerms);
  }, []);

  const visible = useMemo(() => terms.filter((item) => item.term.toLocaleLowerCase("pt-BR").includes(search.toLocaleLowerCase("pt-BR"))), [terms, search]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    const form = new FormData(event.currentTarget);
    const input = {
      term: String(form.get("term")),
      action: String(form.get("action")),
      matchType: String(form.get("matchType")),
      channels: [String(form.get("channel"))],
      priority: String(form.get("priority")),
      municipality: String(form.get("municipality") || ""),
      territory: String(form.get("territory") || ""),
    };
    try {
      const created = await api.createMonitoringTerm(input);
      setTerms((current) => [...current, {
        id: created.id,
        term: input.term,
        action: input.action as MonitoringTerm["action"],
        match_type: input.matchType as MonitoringTerm["match_type"],
        channels_json: JSON.stringify(input.channels),
        municipality: input.municipality || undefined,
        territory: input.territory || undefined,
        priority: input.priority as MonitoringTerm["priority"],
        status: created.status,
      }]);
      setModalOpen(false);
    } finally {
      setSaving(false);
    }
  }

  async function toggle(term: MonitoringTerm) {
    const status = term.status === "active" ? "paused" : "active";
    await api.updateMonitoringTerm(term.id, { status });
    setTerms((current) => current.map((item) => item.id === term.id ? { ...item, status } : item));
  }

  return (
    <div>
      <section className="page-header compact-header">
        <div><span className="eyebrow">Regras de escuta</span><h1>Termos de monitoramento</h1><p>Defina o que Google, Instagram, RSS e portais devem procurar ou ignorar.</p></div>
        {canEdit && <button className="primary-button" onClick={() => setModalOpen(true)}><Plus />Adicionar termo</button>}
      </section>

      <section className="source-summary-grid">
        <article><span className="summary-icon aqua"><Tags /></span><div><strong>{terms.filter((term) => term.status === "active" && term.action === "include").length}</strong><span>expressões ativas</span></div></article>
        <article><span className="summary-icon amber"><Ban /></span><div><strong>{terms.filter((term) => term.status === "active" && term.action === "exclude").length}</strong><span>regras de exclusão</span></div></article>
        <article><span className="summary-icon blue"><ListFilter /></span><div><strong>4</strong><span>canais conectados</span></div></article>
      </section>

      <section className="term-guidance panel">
        <ShieldAlert />
        <div><strong>Comece pela marca e pelos problemas mais comuns</strong><span>Combine “Observa” com falta d’água, vazamento, baixa pressão, esgoto, obra e nomes dos municípios. Exclusões reduzem vagas, concursos e conteúdos sem relação com o serviço.</span></div>
      </section>

      <section className="panel sources-panel">
        <div className="panel-heading term-toolbar">
          <div><h2>Dicionário de escuta</h2><p>As alterações entram no próximo ciclo automático.</p></div>
          <label className="term-search"><Search /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar termo" /></label>
        </div>
        <div className="table-wrap">
          <table className="data-table term-table">
            <thead><tr><th>Expressão</th><th>Regra</th><th>Canais</th><th>Localidade</th><th>Prioridade</th><th>Situação</th><th></th></tr></thead>
            <tbody>{visible.map((term) => (
              <tr key={term.id}>
                <td><strong className="term-expression">{term.match_type === "phrase" ? `“${term.term}”` : term.term}</strong><small className="cell-subtitle">{term.match_type === "phrase" ? "Frase exata" : "Contém a expressão"}</small></td>
                <td><span className={`rule-chip rule-${term.action}`}>{term.action === "include" ? "Incluir" : "Excluir"}</span></td>
                <td><div className="channel-chips">{channels(term).map((channel) => <span key={channel}>{channelLabels[channel] ?? channel}</span>)}</div></td>
                <td>{term.municipality || term.territory || "Todo o Piauí"}</td>
                <td><span className={`priority-chip priority-${term.priority}`}>{priorityLabels[term.priority]}</span></td>
                <td><span className={`status-label status-${term.status === "active" ? "active" : "pending_credentials"}`}>{term.status === "active" ? <CirclePlay /> : <CirclePause />}{term.status === "active" ? "Ativo" : "Pausado"}</span></td>
                <td>{canEdit && <button className="text-button" onClick={() => toggle(term)}>{term.status === "active" ? "Pausar" : "Ativar"}</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </section>

      {modalOpen && (
        <div className="modal-backdrop" role="presentation">
          <section className="modal" role="dialog" aria-modal="true" aria-labelledby="new-term-title">
            <div className="modal-head"><div><span className="eyebrow">Nova regra</span><h2 id="new-term-title">Adicionar termo</h2></div><button className="icon-button" onClick={() => setModalOpen(false)} aria-label="Fechar"><X /></button></div>
            <form onSubmit={submit} className="source-form">
              <label className="full-field"><span>Termo ou expressão</span><input name="term" minLength={2} maxLength={120} required placeholder="Ex.: interrupção no abastecimento" /></label>
              <label><span>Ação</span><select name="action"><option value="include">Incluir resultados</option><option value="exclude">Excluir resultados</option></select></label>
              <label><span>Correspondência</span><select name="matchType"><option value="contains">Contém a expressão</option><option value="phrase">Frase exata</option></select></label>
              <label><span>Canal</span><select name="channel"><option value="all">Todos os canais</option><option value="instagram">Instagram</option><option value="google">Google</option><option value="openai_search">Busca OpenAI</option><option value="rss">RSS</option><option value="web">Sites e portais</option></select></label>
              <label><span>Prioridade</span><select name="priority"><option value="critical">Crítica</option><option value="high">Alta</option><option value="normal">Normal</option><option value="low">Baixa</option></select></label>
              <label><span>Município opcional</span><input name="municipality" placeholder="Ex.: Picos" /></label>
              <label><span>Território opcional</span><input name="territory" placeholder="Ex.: Vale do Rio Guaribas" /></label>
              <div className="form-note full-field"><Filter /><span>Termos de inclusão formam as consultas. Termos de exclusão descartam conteúdos indesejados antes de consumir a classificação da OpenAI.</span></div>
              <div className="modal-actions full-field"><button type="button" className="secondary-button" onClick={() => setModalOpen(false)}>Cancelar</button><button className="primary-button" disabled={saving}>{saving ? "Salvando…" : "Criar regra"}</button></div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
