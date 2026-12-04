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
import type { Mention, Severity, User } from "../types";

const severityLabel: Record<Severity, string> = { P1: "Crítico", P2: "Alto", P3: "Médio", P4: "Baixo" };

function ChannelIcon({ channel }: { channel: string }) {
  return channel.toLowerCase().includes("instagram") ? <AtSign /> : <Newspaper />;
}

export function MonitoringPage({ user }: { user: User }) {
  const canGenerate = ["platform_admin", "tenant_admin", "operator"].includes(user.role) && !api.demoMode && !user.executiveDemo;
  const generation = useRef(0);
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

  useEffect(() => { api.mentions().then(setMentions).catch((error: Error) => setNotice(error.message)); return () => { generation.current++; }; }, []);
  const filtered = useMemo(() => mentions.filter((mention) => {
    const matchesSearch = `${mention.title} ${mention.content} ${mention.municipality}`.toLowerCase().includes(search.toLowerCase());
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
      const updated = await api.mentions();
      if (requestId !== generation.current) return;
      setMentions(updated);
      setSelected(updated.find((mention) => mention.id === selected.id) ?? selected);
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

  return (
    <div>
      <section className="page-header compact-header"><div><span className="eyebrow">Central operacional</span><h1>Monitoramento</h1><p>Menções coletadas, classificadas e priorizadas para análise humana.</p></div></section>
      {notice && <div className="inline-notice" role="status">{notice}</div>}
      <section className="monitor-toolbar">
        <label className="search-field"><Search /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar menção, município ou assunto" /></label>
        <label className="select-field"><SlidersHorizontal /><select value={severity} onChange={(event) => setSeverity(event.target.value)}><option value="all">Todas as gravidades</option><option value="P1">P1 · Crítico</option><option value="P2">P2 · Alto</option><option value="P3">P3 · Médio</option><option value="P4">P4 · Baixo</option></select></label>
        <span className="results-count">{filtered.length} resultados</span>
      </section>
      <section className="mentions-layout">
        <div className="mentions-list">
          {filtered.map((mention) => {
            const mentionSeverity = mention.severity;
            return <button className={`mention-item ${selected?.id === mention.id ? "selected" : ""}`} key={mention.id} onClick={() => openMention(mention)}>
              <span className="mention-channel"><ChannelIcon channel={mention.channel} /></span>
              <span className="mention-body">
                <span className="mention-meta"><span className={`severity severity-${(mentionSeverity ?? "pending").toLowerCase()}`}>{mentionSeverity ?? "—"}</span><span>{mentionSeverity ? severityLabel[mentionSeverity] : "Pendente"}</span><i>•</i><span>{mention.source_name}</span>{mention.pressure_level && mention.pressure_level !== "normal" && <span className={`pressure-status pressure-${mention.pressure_level}`}>{mention.pressure_level === "watch" ? "Observação" : mention.pressure_level === "alert" ? "Alerta" : "Crise potencial"}</span>}</span>
                <strong>{mention.title}</strong>
                <span className="mention-excerpt">{mention.content}</span>
                <span className="mention-foot"><MapPin />{mention.municipality ?? "Local não identificado"}<i>•</i>{mention.published_at ? new Date(mention.published_at).toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "Data não informada"}<i>•</i>{mention.classification_status === "completed" ? `Confiança ${Math.round((mention.confidence ?? 0) * 100)}%` : mention.classification_review_reason ? "Em revisão" : "Aguardando classificação"}</span>
              </span>
              <ChevronRight className="mention-arrow" />
            </button>;
          })}
        </div>
        <aside className={`mention-detail ${selected ? "is-visible" : ""}`}>
          {selected ? (
            <>
              <div className="detail-head"><div><span className={`severity severity-${(selected.severity ?? "pending").toLowerCase()}`}>{selected.severity ?? "—"}</span><span>{selected.severity ? severityLabel[selected.severity] : "Pendente"}</span>{selected.pressure_level && <span className={`pressure-status pressure-${selected.pressure_level}`}>{selected.pressure_level === "watch" ? "Observação" : selected.pressure_level === "alert" ? "Alerta" : selected.pressure_level === "crisis" ? "Crise potencial" : "Normal"}</span>}</div><button className="icon-button" onClick={() => { generation.current++; setSelected(null); }} aria-label="Fechar detalhes"><X /></button></div>
              <h2>{selected.title}</h2>
              <p className="detail-source"><ChannelIcon channel={selected.channel} />{selected.source_name}{selected.canonical_url && <a href={selected.canonical_url} target="_blank" rel="noreferrer" aria-label="Abrir publicação original"><ExternalLink /></a>}</p>
              <blockquote>{selected.content}</blockquote>
              <div className="detail-facts"><div><span>Categoria</span><strong>{selected.category ?? (selected.classification_suggested_category
                ? `${selected.classification_suggested_category} · sugestão da IA`
                : selected.classification_review_reason ? "Em revisão" : "Não classificada")}</strong></div><div><span>Município</span><strong>{selected.municipality ?? "Não identificado"}</strong></div><div><span>Território</span><strong>{selected.territory ?? "Não identificado"}</strong></div><div><span>Confiança da IA</span><strong>{selected.confidence == null ? "—" : `${Math.round(selected.confidence * 100)}%`}</strong></div><div><span>Volume do caso</span><strong>{selected.case_mention_count ?? "—"} menções</strong></div><div><span>Autores/fontes</span><strong>{selected.unique_author_count ?? "—"} / {selected.source_count ?? "—"}</strong></div><div><span>Velocidade em 6h</span><strong>{selected.velocity_6h?.toLocaleString("pt-BR") ?? "0"}/hora</strong></div><div><span>Norma aplicada</span><strong>{selected.classification_policy_version ?? "Pendente"}</strong></div></div>
              {selected.classification_status !== "completed" && selected.classification_review_reason &&
                <div className="classification-action"><p>{selected.classification_suggested_category
                  ? "A IA sugeriu uma categoria. A classificação final depende de revisão humana."
                  : "Esta menção aguarda revisão das evidências."}</p></div>}
              {selected.classification_status !== "completed" && !selected.classification_review_reason && <div className="classification-action"><p>{selected.classification_status === "failed" ? selected.classification_error : "Esta menção ainda não entrou na classificação normalizada."}</p><button className="secondary-button" onClick={classifySelected} disabled={classifying || !canGenerate}>{classifying ? <><LoaderCircle className="spin" />Classificando…</> : <><Sparkles />Classificar agora</>}</button></div>}
              {selected.severity === "P1" && <div className="risk-warning"><AlertTriangle /><span><strong>Revisão prioritária obrigatória</strong>O conteúdo menciona possível risco próximo a serviço essencial.</span></div>}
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
