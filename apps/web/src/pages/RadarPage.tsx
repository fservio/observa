import { useEffect, useState, type FormEvent } from "react";
import { Radar as RadarIcon } from "lucide-react";
import { api,request } from "../api";
import { EmptyState, ErrorState, LoadingState, MetricCard, PageHeader } from "../design-system";
import type { RadarOverview, RadarTopic } from "../radar-types";
import "./radar.css";

const topicLabels: Record<RadarTopic,string> = { supply:"Abastecimento",billing:"Cobrança",sewage:"Esgoto",works:"Obras",quality:"Qualidade da água" };
const healthLabels = { unknown:"Desconhecida",blind_spot:"Ponto cego",partial:"Parcial",configured_sources_current:"Fontes esperadas atualizadas" };
const sourceLabels:Record<string,string> = {active:"Ativa",paused:"Pausada",error:"Com falha",pending_credentials:"Credenciais pendentes"};
const reviewLabels:Record<string,string> = {pending_review:"Em revisão",approved:"Aprovada na revisão",rejected:"Rejeitada"};
const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle:"short",timeStyle:"short",timeZone:"America/Fortaleza" });
function date(value: number | string | null | undefined) {
  if (value == null) return "Indisponível";
  const parsed = new Date(typeof value === "string" && !value.includes("T") ? value.replace(" ","T")+"Z" : value);
  return Number.isFinite(parsed.getTime()) ? dateFormat.format(parsed) : "Indisponível";
}
const usd = (value: number) => new Intl.NumberFormat("pt-BR",{style:"currency",currency:"USD",maximumFractionDigits:6}).format(value/1_000_000);

export function RadarPage({contextualPreparation=false}:{contextualPreparation?:boolean}) {
  const [info,setInfo]=useState<RadarOverview|null>(null);
  const [city,setCity]=useState("");
  const [sourceId,setSourceId]=useState("");
  const [topic,setTopic]=useState<RadarTopic>("supply");
  const [queries,setQueries]=useState<string[]>([]);
  const [note,setNote]=useState("");
  const [candidate,setCandidate]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  useEffect(() => {
    const controller = new AbortController();
    api.radarOverview(controller.signal).then(setInfo).catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  },[]);

  async function act(action:()=>Promise<void>) {
    setBusy(true);setError("");setNotice("");
    try { await action(); }
    catch (error) { setError(error instanceof Error ? error.message : "Não foi possível concluir a operação."); }
    finally { setBusy(false); }
  }
  function submitQueries(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void act(async()=>{const result=await api.radarQueries(city,[topic],false);setQueries(result.queries??[]);});
  }
  function discover() {
    void act(async () => {
      await api.radarQueries(city,[topic],true);setInfo(await api.radarOverview());setNotice("Resultados disponíveis para revisão.");
    });
  }
  function expected(value:boolean) {
    void act(async()=>{await api.radarExpected(sourceId,city,value);setInfo(await api.radarOverview());setNotice("Cadastro territorial atualizado.");});
  }
  function review(decision:"approved"|"rejected") {
    void act(async()=>{await api.radarReview(candidate,decision,note);setInfo(await api.radarOverview());setCandidate("");setNote("");setNotice("Decisão registrada.");});
  }
  const selectedCity = info?.coverage.find(row=>row.municipalityCode===city);
  const plans = new Map(info?.plans.map(plan=>[plan.id,plan]));
  const health = new Map(info?.health?.map(item=>[item.id,item]));
  const canSearch = Boolean(city && info?.canReview && !busy);
  return <div className="radar-page">
    <PageHeader title="Radar" description="Acompanhe fontes, cobertura municipal, plano de coleta e orçamento de descoberta." />
    {!info && !error && <LoadingState label="Carregando fontes e cobertura…" />}
    {error && <ErrorState title="Operação indisponível" description={error} />}
    {notice && <p className="inline-notice" role="status">{notice}</p>}
    {info && <>
      {!info.schedulingAvailable && <p className="settings-warning" role="status">A coleta adaptativa está desabilitada. Fontes e cadastros podem ser revisados nesta tela.</p>}
      {info.truncated && <p className="settings-warning">A listagem atingiu o limite de resultados. Consulte o cadastro original para conferir o conjunto completo.</p>}
      <section className="obs-metric-grid" aria-label="Consumo diário">
        <MetricCard label="Fontes ativas" value={info.sources.filter(source=>source.status==="active").length} detail="Catálogo Radar" />
        <MetricCard label="Orçamento diário" value={info.budget ? usd(info.budget.daily_micros) : "—"} detail={info.budget ? info.day + " UTC" : "Indisponível"} />
        <MetricCard label="Comprometido" value={info.budget ? usd(info.budget.committed) : "—"} detail={info.budget ? info.budget.requests + " chamadas ao serviço Radar" : "Indisponível"} />
        <MetricCard label="Reservado ou incerto" value={info.budget ? usd(info.budget.pending) : "—"} detail="Inclui valores em conciliação" />
      </section>
      <section className="panel radar-panel">
        <h2>Cobertura municipal</h2>
        <p>A cobertura mostra a saúde das fontes cadastradas para o município. Cada coleta é uma medida de observação informacional.</p>
        <label>Município<select value={city} onChange={event=>{setCity(event.target.value);setQueries([]);}}>
          <option value="">Selecione um município</option>{info.cities.map(item=><option key={item.code} value={item.code}>{item.name}</option>)}
        </select></label>
        {selectedCity && <p><strong>{healthLabels[selectedCity.status]}</strong>{selectedCity.expected != null ? " · "+selectedCity.healthy+" de "+selectedCity.expected+" fontes saudáveis" : " · Cadastro indisponível"}</p>}
        {info.canReview && <div className="radar-actions">
          <label>Fonte cadastrada<select value={sourceId} onChange={event=>setSourceId(event.target.value)}>
            <option value="">Selecione uma fonte</option>{info.sources.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <button className="secondary-button" disabled={!canSearch || !sourceId} onClick={()=>expected(true)}>Incluir na cobertura</button>
          <button className="secondary-button" disabled={!canSearch || !sourceId} onClick={()=>expected(false)}>Retirar da cobertura</button>
        </div>}
      </section>
      {info.canReview && <section className="panel radar-panel">
        <h2>Consultas contextuais</h2><p>As expressões combinam o município selecionado e termos públicos do catálogo de saneamento.</p>
        {contextualPreparation && <button className="secondary-button" disabled={!canSearch} onClick={()=>void act(async()=>{
          const plan=await request<{queries:string[]}>("/api/semantic/radar-context?municipalityCode="+encodeURIComponent(city)+"&topic="+encodeURIComponent(topic));
          setQueries(plan.queries);
          setNotice("Plano contextual do Atlas preparado para revisão.");
        })}>Preparar com Atlas</button>}
        <form className="radar-actions" onSubmit={submitQueries}>
          <label>Tema<select value={topic} onChange={event=>{setTopic(event.target.value as RadarTopic);setQueries([]);}}>
            {Object.entries(topicLabels).map(([value,label])=><option value={value} key={value}>{label}</option>)}
          </select></label>
          <button className="secondary-button" disabled={!canSearch}><RadarIcon aria-hidden="true" size={16} />Ver consultas</button>
          {info.discoveryAvailable && <button type="button" className="primary-button" disabled={!canSearch || !queries.length} onClick={discover}>Buscar candidatas</button>}
        </form>
        {!info.discoveryAvailable && <p>Descoberta externa desabilitada.</p>}
        {queries.length > 0 && <ul aria-label="Consultas do catálogo">{queries.map(query=><li key={query}>{query}</li>)}</ul>}
      </section>}
      <section className="panel radar-panel">
        <h2>Fontes cadastradas</h2>
        {info.sources.length===0 && <EmptyState title="Nenhuma fonte cadastrada" description="As fontes de Fontes e APIs aparecem aqui." />}
        {info.sources.length>0 && <ul className="radar-list">{info.sources.map(item=>{
          const plan=plans.get(item.id);
          const stats=health.get(item.id);
          return <li key={item.id}><strong>{item.name}</strong><p>{item.type} · {sourceLabels[item.status] ?? item.status}{item.warning ? " · Com aviso de coleta" : ""}</p>
            <dl><div><dt>Última coleta</dt><dd>{date(item.last_collected_at)}</dd></div><div><dt>Próxima coleta Radar</dt><dd>{date(plan?.nextAt)}</dd></div>
              <div><dt>Intervalo adaptativo</dt><dd>{plan ? plan.interval+" min" : "Sem política aprovada"}</dd></div>
              {plan && <div><dt>Prioridade e bloqueio</dt><dd>{plan.reason}{plan.blockedUntil ? " · Até "+date(plan.blockedUntil) : ""}</dd></div>}
              {stats && <>
                <div><dt>Sucesso · 7 dias</dt><dd>{stats.closed ? `${stats.succeeded}/${stats.closed} janelas finalizadas` : "Sem janelas finalizadas"}</dd></div>
                <div><dt>Falhas seguidas / fila</dt><dd>{stats.failures} / {stats.backlog}</dd></div>
                <div><dt>Menções novas / duplicadas · 7 dias</dt><dd>{stats.newMentions ?? "—"} / {stats.duplicates ?? "—"}</dd></div>
                <div><dt>Latência média / custo do provedor · 7 dias</dt><dd>{stats.averageMs===null?"—":stats.averageMs+" ms"} / {stats.reportedMicroUsd===null?"—":usd(stats.reportedMicroUsd)}</dd></div>
              </>}</dl></li>;
        })}</ul>}
      </section>
      <section className="panel radar-panel">
        <h2>Candidatas à revisão</h2>
        {info.candidates.length===0 && <EmptyState title="Nenhuma candidata registrada" description="Resultados autorizados de descoberta entram em revisão." />}
        {info.candidates.length>0 && <ul className="radar-list">{info.candidates.map(item=><li key={item.id}>
          <strong>{item.title}</strong><p>{item.domain} · {item.municipality} · {topicLabels[item.topic]} · {reviewLabels[item.status]}</p>
          <p>{item.provider} · {item.discovery_query}</p><a href={item.url} target="_blank" rel="noreferrer noopener">Abrir referência</a>
          {item.review_note && <p>{item.review_note}</p>}
          {info.canReview && item.status==="pending_review" && <button className="text-button" onClick={()=>{setCandidate(item.id);setNote("");}}>Revisar candidata</button>}
          {candidate===item.id && <div className="radar-actions"><label>Justificativa<input maxLength={4000} value={note} onChange={event=>setNote(event.target.value)} /></label>
            <button className="secondary-button" disabled={busy || !note.trim()} onClick={()=>review("approved")}>Aprovar revisão</button>
            <button className="secondary-button" disabled={busy || !note.trim()} onClick={()=>review("rejected")}>Rejeitar candidata</button></div>}
        </li>)}</ul>}
      </section>
    </>}
  </div>;
}
