import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  AtSign,
  Bot,
  Check,
  ChevronRight,
  Clipboard,
  ExternalLink,
  LoaderCircle,
  MapPin,
  Newspaper,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "../api";
import { MentionIncidentPanel } from './MentionIncidentPanel';
import type { Mention, MonitoringView, Severity, User } from "../types";

const severityLabel: Record<Severity, string> = { P1: "Crítico", P2: "Alto", P3: "Médio", P4: "Baixo" };

function classificationLabel(mention:Mention) {
  if (mention.processing_stage==="ineligible") return "Fora dos critérios de classificação";
  if (mention.classification_review_reason==="territory_unconfirmed") return "Território sem confirmação";
  if (mention.classification_analysis) return "Analisada";
  if (mention.classification_review_reason) return "Evidência insuficiente";
  if (mention.processing_stage==="failed" || mention.classification_status==="failed") return "Falha na classificação";
  return mention.classification_status==="completed"?"Síntese indisponível":"Aguardando classificação";
}

function ChannelIcon({ channel }: { channel: string }) {
  return channel.toLowerCase().includes("instagram") ? <AtSign /> : <Newspaper />;
}

function originalPublication(url?: string) {
  try {
    const original = new URL(url ?? "");
    if (["https:", "http:"].includes(original.protocol) && !original.username && !original.password) return original.href;
  } catch { /* The collection can retain references without a public URL. */ }
  return null;
}

export function MonitoringPage({ user }: { user: User }) {
  const canGenerate = ["platform_admin", "tenant_admin", "operator"].includes(user.role) && !api.demoMode && !user.executiveDemo;
  const generation = useRef(0);
  const [view, setView] = useState<MonitoringView>("intelligence");
  const [loading, setLoading] = useState(true);
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [selected, setSelected] = useState<Mention | null>(null);
  const [search, setSearch] = useState("");
  const [severity, setSeverity] = useState("all");
  const [generating, setGenerating] = useState(false);
  const [classifying, setClassifying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [suggestion, setSuggestion] = useState("");
  const [notice, setNotice] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [format, setFormat] = useState("instagram_comment");
  const [draftId, setDraftId] = useState<string | null>(null);
  const [approved, setApproved] = useState(false);
  const [approving, setApproving] = useState(false);

  useEffect(() => {
    let active = true;
    api.mentions(view).then((items) => { if (active) setMentions(items); })
      .catch((error: Error) => { if (active) setNotice(error.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; generation.current++; };
  }, [view]);

  function changeView(next: MonitoringView) {
    if (view === next) return;
    generation.current++;
    setSelected(null);
    setMentions([]);
    setNotice("");
    setLoading(true);
    setView(next);
  }
  const filtered = useMemo(() => mentions.filter((mention) => {
    const matchesSearch = `${mention.title} ${mention.classification_analysis?.summary ?? ""} ${mention.municipality ?? ""} ${mention.development_territory ?? mention.territory ?? mention.classification_analysis?.state ?? ""} ${mention.category ?? ""}`.toLowerCase().includes(search.toLowerCase());
    return matchesSearch && (severity === "all" || mention.severity === severity);
  }), [mentions, search, severity]);

  function openMention(mention: Mention) {
    generation.current++;
    const requestId = generation.current;
    setDraftId(null);
    setApproved(false);
    setApproving(false);
    setGenerating(false);
    setClassifying(false);
    setWarnings([]);
    setNotice("");
    setFormat(mention.channel.toLowerCase().includes("instagram") ? "instagram_comment" : "press_note");
    setSelected(mention);
    setSuggestion("");
    setCopied(false);
    api.latestDraft(mention.id).then(({ draft }) => {
      if (!draft || requestId !== generation.current) return;
      setDraftId(draft.draftId); setSuggestion(draft.response); setFormat(draft.format);
      setApproved(draft.status === "approved"); setWarnings([...draft.warnings, ...draft.unconfirmedPoints]);
    }).catch((error: Error) => { if (requestId === generation.current) setNotice(error.message); });
  }

  async function classifySelected() {
    if (!selected) return;
    const requestId = generation.current;
    setClassifying(true);
    setNotice("");
    try {
      await api.classifyMention(selected.id);
      const updated = await api.mentions(view);
      if (requestId !== generation.current) return;
      setMentions(updated);
      setSelected(updated.find((mention) => mention.id === selected.id) ?? null);
      setNotice("Classificação normalizada e agrupamento atualizados.");
    } catch (error) {
      if (requestId === generation.current) setNotice(error instanceof Error ? error.message : "Não foi possível classificar a menção.");
    } finally {
      if (requestId === generation.current) setClassifying(false);
    }
  }

  async function generateSuggestion() {
    if (!selected || !canGenerate) return;
    const requestId = ++generation.current;
    setGenerating(true);
    setNotice("");
    try {
      const result = await api.draftMention(selected.id, format);
      if (requestId !== generation.current) return;
      setSuggestion(result.response);
      setDraftId(result.draftId);
      setApproved(false);
      setWarnings([...result.warnings, ...result.unconfirmedPoints]);
    } catch (error) {
      if (requestId === generation.current) setNotice(error instanceof Error ? error.message : "Falha na geração.");
    } finally { if (requestId === generation.current) setGenerating(false); }
  }

  async function copySuggestion() {
    if (!approved) return;
    if (!await validateCurrentDraft()) return;
    try {
      await navigator.clipboard.writeText(suggestion);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch { setNotice("O navegador não permitiu copiar. Selecione o texto manualmente."); }
  }

  async function approveSuggestion() {
    if (!draftId || !canGenerate || !user.canApprove) return;
    const requestId = generation.current;
    setApproving(true);
    try {
      const result = await api.approveDraft(draftId, suggestion);
      if (requestId === generation.current) { setSuggestion(result.content); setApproved(true); setNotice("Resposta aprovada e salva. Nenhuma publicação foi realizada."); }
    } catch (error) { if (requestId === generation.current) setNotice(error instanceof Error ? error.message : "Falha na aprovação."); }
    finally { if (requestId === generation.current) setApproving(false); }
  }

  async function validateCurrentDraft() {
    if (!draftId) return false;
    const requestId = generation.current;
    try {
      const result = await api.validateDraft(draftId);
      if (requestId !== generation.current) return false;
      if (!result.valid || result.content !== suggestion) { setApproved(false); setNotice('O rascunho ou a confirmação mudou ou venceu. Recarregue a menção e gere uma nova sugestão.'); return false; }
      return true;
    } catch (error) { if (requestId === generation.current) setNotice(error instanceof Error ? error.message : 'Não foi possível validar o rascunho.'); return false; }
  }

  async function exportSuggestion() {
    if (!approved) return;
    if (!await validateCurrentDraft()) return;
    const url = URL.createObjectURL(new Blob([suggestion], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `resposta-${draftId}.txt`; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const sourceUrl = originalPublication(selected?.canonical_url);

  return (
    <div>
      <section className="page-header compact-header"><div><span className="eyebrow">Central operacional</span><h1>Monitoramento</h1><p>Análises sobre água e saneamento no Piauí, com evidências e acesso à fonte.</p></div></section>
      {notice && <div className="inline-notice" role="status">{notice}</div>}
      <div className="monitor-views" role="group" aria-label="Visão do monitoramento">
        <button type="button" className={view === "intelligence" ? "primary-button" : "secondary-button"} aria-pressed={view === "intelligence"} onClick={() => changeView("intelligence")}>Inteligência</button>
        <button type="button" className={view === "triage" ? "primary-button" : "secondary-button"} aria-pressed={view === "triage"} onClick={() => changeView("triage")}>Triagem</button>
      </div>
      <section className="monitor-toolbar">
        <label className="search-field"><Search /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar menção, município ou assunto" /></label>
        <label className="select-field"><SlidersHorizontal /><select value={severity} onChange={(event) => setSeverity(event.target.value)}><option value="all">Todas as gravidades</option><option value="P1">P1 · Crítico</option><option value="P2">P2 · Alto</option><option value="P3">P3 · Médio</option><option value="P4">P4 · Baixo</option></select></label>
        <span className="results-count" role="status">{loading ? "Carregando…" : `${filtered.length} resultados`}</span>
      </section>
      <section className="mentions-layout">
        <div className="mentions-list" aria-busy={loading}>
          {!loading && filtered.length === 0 && <p className="inline-notice">{view === "intelligence" ? "Nenhuma análise com evidência para os filtros atuais." : "Nenhuma menção em triagem para os filtros atuais."}</p>}
          {filtered.map((mention) => {
            const mentionSeverity = mention.severity;
            return <button className={`mention-item ${selected?.id === mention.id ? "selected" : ""}`} key={mention.id} onClick={() => openMention(mention)}>
              <span className="mention-channel"><ChannelIcon channel={mention.channel} /></span>
              <span className="mention-body">
                <span className="mention-meta"><span className={`severity severity-${(mentionSeverity ?? "pending").toLowerCase()}`}>{mentionSeverity ?? "—"}</span><span>{mentionSeverity ? severityLabel[mentionSeverity] : "Pendente"}</span><i>•</i><span>{mention.source_name}</span>{mention.pressure_level && mention.pressure_level !== "normal" && <span className={`pressure-status pressure-${mention.pressure_level}`}>{mention.pressure_level === "watch" ? "Observação" : mention.pressure_level === "alert" ? "Alerta" : "Crise potencial"}</span>}</span>
                <strong>{mention.classification_analysis?.summary ?? mention.title}</strong>
                <span className="mention-foot"><MapPin />{mention.municipality ?? mention.development_territory ?? mention.territory ?? mention.classification_analysis?.state ?? "Local não identificado"}<i>•</i>{mention.published_at ? new Date(mention.published_at).toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "Data não informada"}<i>•</i>{classificationLabel(mention)}</span>
              </span>
              <ChevronRight className="mention-arrow" />
            </button>;
          })}
        </div>
        <aside className={`mention-detail ${selected ? "is-visible" : ""}`}>
          {selected ? (
            <>
              <div className="detail-head"><div><span className={`severity severity-${(selected.severity ?? "pending").toLowerCase()}`}>{selected.severity ?? "—"}</span><span>{selected.severity ? severityLabel[selected.severity] : "Pendente"}</span>{selected.pressure_level && <span className={`pressure-status pressure-${selected.pressure_level}`}>{selected.pressure_level === "watch" ? "Observação" : selected.pressure_level === "alert" ? "Alerta" : selected.pressure_level === "crisis" ? "Crise potencial" : "Normal"}</span>}</div><button className="icon-button" onClick={() => { generation.current++; setSelected(null); }} aria-label="Fechar detalhes"><X /></button></div>
              <h2>{selected.classification_analysis ? "Análise da IA" : selected.title}</h2>
              {selected.classification_analysis && <p className="monitor-brief">{selected.classification_analysis.summary}</p>}
              <p className="detail-source"><ChannelIcon channel={selected.channel} />{selected.source_name}
                {sourceUrl && <a href={sourceUrl} target="_blank" rel="noopener noreferrer" title={selected.title}>Abrir publicação original <ExternalLink aria-hidden="true" /></a>}
              </p>
              {selected.classification_analysis && <details className="monitor-evidence">
                <summary>Trechos da fonte</summary>
                <ul>{selected.classification_analysis.evidence.map((quote) => <li key={quote}><q>{quote}</q></li>)}</ul>
              </details>}
              <div className="detail-facts"><div><span>Categoria</span><strong>{selected.category ?? (selected.classification_suggested_category
                ? `${selected.classification_suggested_category} · sugestão da IA`
                : selected.classification_review_reason ? classificationLabel(selected) : "Não classificada")}</strong></div><div><span>Município</span><strong>{selected.municipality ?? "Não identificado"}</strong></div><div><span>{selected.development_territory ? "Território de desenvolvimento" : "Território"}</span><strong>{selected.development_territory ?? selected.territory ?? selected.classification_analysis?.state ?? "Não identificado"}</strong></div><div><span>Confiança da IA</span><strong>{selected.confidence == null ? "—" : `${Math.round(selected.confidence * 100)}%`}</strong></div><div><span>Volume do caso</span><strong>{selected.case_mention_count ?? "—"} menções</strong></div><div><span>Autores/fontes</span><strong>{selected.unique_author_count ?? "—"} / {selected.source_count ?? "—"}</strong></div><div><span>Velocidade em 6h</span><strong>{selected.velocity_6h?.toLocaleString("pt-BR") ?? "0"}/hora</strong></div><div><span>Norma aplicada</span><strong>{selected.classification_policy_version ?? "Sem norma aplicada"}</strong></div></div>
              {selected.classification_status === "completed" && !selected.classification_analysis &&
                <div className="classification-action"><p>A classificação existe, mas a síntese com evidência está indisponível.</p></div>}
              {selected.classification_status !== "completed" && selected.classification_review_reason &&
                <div className="classification-action"><p>{selected.processing_stage==="ineligible"
                  ? "A publicação foi avaliada e ficou fora dos critérios de origem pública, conteúdo verificável ou termos ativos."
                  : selected.classification_review_reason==="territory_unconfirmed" ? "A fonte não permite confirmar a localização da ocorrência no Piauí."
                  : selected.classification_suggested_category
                  ? "Análise registrada pela IA. A classificação automática ainda está pendente."
                  : "A fonte coletada ainda não oferece evidência suficiente para classificar esta menção."}</p></div>}
              {selected.classification_status !== "completed" && !selected.classification_review_reason && <div className="classification-action"><p>{selected.classification_status === "failed" ? selected.classification_error : "Esta menção ainda não entrou na classificação normalizada."}</p><button className="secondary-button" onClick={classifySelected} disabled={classifying || !canGenerate}>{classifying ? <><LoaderCircle className="spin" />Classificando…</> : <><Sparkles />Classificar agora</>}</button></div>}
              {selected.severity === "P1" && <div className="risk-warning"><AlertTriangle /><span><strong>Sinal crítico apontado pela IA</strong>A prioridade reflete o risco descrito na fonte. Consulte as evidências e o status do incidente vinculado.</span></div>}
                <section className="ai-studio">
                  <MentionIncidentPanel key={selected.id} mentionId={selected.id} municipalityCode={selected.municipality_code} disabled={!canGenerate || generating || approving || classifying} onChanged={() => { generation.current++; setSuggestion(''); setDraftId(null); setApproved(false); setWarnings([]); }} />
                {!user.executiveDemo&&<><div className="ai-studio-head"><span><Bot /><strong>Sugestão de resposta</strong></span></div>
                {!suggestion ? <div className="ai-empty"><Sparkles /><p>{api.demoMode ? "A geração real exige o ambiente conectado e a OpenAI configurada." : "A sugestão usa somente fatos válidos do incidente vinculado. Sem confirmação, a resposta indicará necessidade de apuração."}</p><label>Formato<select value={format} onChange={(event) => setFormat(event.target.value)} disabled={generating}><option value="instagram_comment">Comentário para Instagram</option><option value="press_note">Nota à imprensa</option><option value="release">Release</option></select></label><button className="primary-button" onClick={generateSuggestion} disabled={generating || !canGenerate}>{generating ? <><LoaderCircle className="spin" />Gerando…</> : <><Sparkles />Gerar sugestão</>}</button></div> : <div className="suggestion-box"><button className="secondary-button" disabled={generating || approving || !canGenerate} onClick={generateSuggestion}>{generating ? "Gerando…" : "Gerar nova sugestão"}</button><label>Texto para revisão<textarea disabled={approving || !canGenerate} value={suggestion} onChange={(event) => { setSuggestion(event.target.value); setCopied(false); setApproved(false); }} rows={10} /></label>{warnings.length > 0 && <ul>{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}<div><span><Check />Revise antes de usar. A aprovação exige permissão específica.</span><button className="primary-button" disabled={approved || approving || !canGenerate || !user.canApprove || !suggestion.trim()} onClick={approveSuggestion}>{approved ? "Aprovada" : approving ? "Salvando…" : "Aprovar resposta"}</button><button className="secondary-button" disabled={!approved} onClick={exportSuggestion}>Baixar TXT</button><button className="secondary-button" disabled={!approved} onClick={copySuggestion}>{copied ? <Check /> : <Clipboard />}{copied ? "Copiado" : "Copiar resposta"}</button></div></div>}</>}
              </section>
            </>
          ) : <div className="detail-placeholder"><MessageSquarePlaceholder /><h2>Selecione uma menção</h2><p>Veja a classificação, as evidências e produza uma resposta assistida.</p></div>}
        </aside>
      </section>
    </div>
  );
}

function MessageSquarePlaceholder() {
  return <div className="placeholder-icon"><Bot /></div>;
}
