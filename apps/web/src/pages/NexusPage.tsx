import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { EmptyState, EvidenceCard, LoadingState, PageHeader } from "../design-system";
import type { NexusAnalysis, NexusMention } from "../nexus-types";
import type { User } from "../types";
import { pageHash } from "../navigation";
import "./nexus.css";

const dateFmt = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Fortaleza" });
const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const pct = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 });
const kind = {
  same_document: "Possível mesmo documento",
  possible_republication: "Possível republicação",
  possible_related: "Possível relação temática",
};
const reasons: Record<string, string> = {
  canonical_url_match: "URL equivalente",
  lexical_similarity_high: "Similaridade lexical alta",
  lexical_similarity: "Vocabulário compartilhado",
  same_municipality: "Mesmo município",
  same_category: "Mesma categoria",
  within_time_window: "Dentro da janela de associação",
};
const coverage = {
  unknown: "Cobertura desconhecida",
  blind_spot: "Sem fontes esperadas saudáveis",
  partial: "Cobertura parcial",
  configured_sources_current: "Fontes esperadas atualizadas",
};
const sourceStatus: Record<string, string> = {
  active: "Ativa", error: "Com falha", paused: "Pausada", pending_credentials: "Credenciais pendentes",
};

function timestamp(value: string | null) {
  if (!value) return "Indisponível";
  const date = new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  return Number.isFinite(date.getTime()) ? dateFmt.format(date) : "Indisponível";
}

function MentionEvidence({ mention }: { mention: NexusMention }) {
  const health = mention.sourceHealth;
  return <EvidenceCard title={mention.title || "Menção sem título"} status="reported" source={mention.source || "Fonte não identificada"}>
    <dl className="nexus-meta">
      <div><dt>Município</dt><dd>{mention.municipality || mention.municipalityCode || "Indisponível"}</dd></div>
      <div><dt>Categoria</dt><dd>{mention.category || mention.categoryCode || "Indisponível"}</dd></div>
      <div><dt>Publicação</dt><dd>{timestamp(mention.publishedAt)}</dd></div>
      <div><dt>Canal</dt><dd>{mention.channel}</dd></div>
      <div><dt>Última coleta da fonte</dt><dd>{timestamp(health.lastCollectionAt)}</dd></div>
      <div><dt>Situação da fonte</dt><dd>{health.state ? sourceStatus[health.state] || "Indisponível" : "Indisponível"}{health.warning ? " · com aviso" : ""}</dd></div>
    </dl>
    <div className="nexus-links">
      {mention.url && <a href={mention.url} target="_blank" rel="noopener noreferrer">Abrir publicação original</a>}
      {mention.caseId && <a href={pageHash("cases") + "?case=" + encodeURIComponent(mention.caseId)}>Abrir caso para revisão</a>}
    </div>
  </EvidenceCard>;
}

export function NexusPage({ user }: { user: User }) {
  const [days, setDays] = useState(2);
  const [result, setResult] = useState<NexusAnalysis | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const [shown, setShown] = useState(10);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  async function analyze(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setPending(true);
    setFailure("");
    setResult(null);
    setShown(10);
    try {
      const next = await api.nexusAnalysis(user, days, controller.signal);
      if (!controller.signal.aborted) setResult(next);
    } catch (error) {
      if (!controller.signal.aborted) setFailure(error instanceof Error ? error.message : "Não foi possível consultar as relações.");
    } finally {
      running.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  const byId = new Map(result?.mentions.map(mention => [mention.id, mention]));
  return <div className="nexus-page">
    <PageHeader title="Relações Nexus" description="Revise menções com vocabulário, território e período em comum. As relações são hipóteses para análise." />
    <form className="nexus-controls" onSubmit={analyze}>
      <label>Período de publicação<select value={days} disabled={pending} onChange={e => setDays(Number(e.target.value))}>
        <option value={1}>Últimas 24 horas</option><option value={2}>Últimas 48 horas</option><option value={7}>Últimos 7 dias</option>
        <option value={90}>Últimos 90 dias · histórico</option>
      </select></label>
      <button className="primary-button" disabled={pending}>Analisar relações</button>
    </form>
    {pending && <LoadingState label="Analisando a amostra…" />}
    {failure && <p className="form-error" role="alert">{failure}</p>}
    {result && <div aria-live="polite" className="nexus-results">
      <section className="panel nexus-sample" aria-labelledby="nexus-sample-title">
        <h2 id="nexus-sample-title">Amostra analisada</h2>
        <p>{timestamp(result.window.since)} a {timestamp(result.window.until)} · America/Fortaleza</p>
        <p>{result.processed} menções classificadas · {result.edges.length} relações exibíveis · Até {result.limits.maxHours} h entre duas menções</p>
        <p>A análise considera as {result.limits.candidates} capturas recentes disponíveis no período e até {result.limits.signals} menções válidas. Exclui menções descartadas, pendentes e publicações sem data válida.</p>
        {!result.complete && <p className="settings-warning" role="status">
          Amostra incompleta. {result.scanTruncated ? "Há mais capturas que o limite consultado. " : ""}
          {result.sampleTruncated ? "Há mais menções elegíveis que o limite analisado. " : ""}
          {result.weakPublicationTitles ? `${result.weakPublicationTitles} títulos insuficientes para correlação temática. ` : ""}
          {result.textTruncated ? `${result.textTruncated} textos analisados parcialmente. ` : ""}
          {result.invalidTimeIds.length ? `${result.invalidTimeIds.length} datas rejeitadas na validação. ` : ""}
          {result.omittedEdges ? `${result.omittedEdges} relações além do limite de exibição.` : ""}
        </p>}
      </section>
      {result.semanticReview && <section className="panel nexus-panel">
        <h2>Sugestões por similaridade textual</h2>
        <p>Candidatos do mesmo município e tema em até 48 horas. Cada par exige revisão.</p>
        {!result.semanticReview.complete && <p>Amostra parcial.</p>}
        {result.semanticReview.suggestions.length ? <ul>{result.semanticReview.suggestions.map(pair=>
          <li key={pair.from+"-"+pair.to}>{result.mentions.find(item=>item.id===pair.from)?.title ?? "Menção selecionada"} ⇄ {result.mentions.find(item=>item.id===pair.to)?.title ?? "Menção selecionada"}</li>)}</ul>
          : <p>Nenhum par no recorte disponível.</p>}
      </section>}
      {!result.edges.length && <EmptyState title="Nenhuma relação na amostra" description="As menções analisadas ficaram abaixo dos critérios de associação." />}
      {result.edges.slice(0, shown).map(edge => {
        const first = byId.get(edge.from), second = byId.get(edge.to);
        if (!first || !second) return null;
        return <article className="panel nexus-edge" key={JSON.stringify([edge.from, edge.to])}>
          <h2>{kind[edge.kind]}</h2>
          <p>{pct.format(edge.similarity)} de similaridade lexical · {decimal.format(edge.hours)} h entre as publicações</p>
          <ul className="nexus-reasons">{edge.reasons.map(reason => <li key={reason}>{reasons[reason] ?? reason}</li>)}</ul>
          <div className="nexus-evidence"><MentionEvidence mention={first} /><MentionEvidence mention={second} /></div>
        </article>;
      })}
      {shown < result.edges.length && <button className="secondary-button" onClick={() => setShown(value => value + 10)}>Mostrar mais relações</button>}
      <section className="panel nexus-sample" aria-labelledby="nexus-territory">
        <h2 id="nexus-territory">Cobertura territorial</h2>
        <p>A cobertura depende do cadastro de fontes esperadas por município. Para avaliar anomalias, são necessários 14 dias anteriores completos com cobertura comparável e um dia de referência completo.</p>
        <p>Histórico comparável de {result.anomaly.date.split("-").reverse().join("/")}: {result.anomaly.sample} dias válidos.</p>
        {result.territorialCoverage.length > 0 && <ul className="nexus-territories">{result.territorialCoverage.map(city => <li key={city.municipalityCode}>
          <strong>{city.name}</strong><span>{coverage[city.status]} · {city.signals} menções na amostra</span>
        </li>)}</ul>}
      </section>
    </div>}
  </div>;
}
