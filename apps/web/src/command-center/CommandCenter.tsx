import { lazy, Suspense, useMemo, useState } from "react";
import type { DashboardData, PressureCluster, MunicipalityPressure } from "../types";
import { buildInsights, countLabel, dateLabel, municipalityLevel, number, PRESSURE_LABEL, rankCases, rankMunicipalities, sourceRatio, timestamp } from "./model";
import { LoadingState } from "../design-system";
import { SentinelSummary } from "../sentinel/SentinelProvider";
import "./command-center.css";

type Props = {
  data: DashboardData; demo: boolean; synthetic?: boolean; updating: boolean; failed: boolean; atlasEnabled?: boolean;

};
const pct = (v: number | null | undefined) => typeof v === "number" && v >= 0 && v <= 100 ? `${number(v,1)}%` : "—";
function Level({ level, unavailable = "Sem dados de pressão" }: { level?: PressureCluster["pressure_level"]; unavailable?: string }) {
  return <span className="occ-level" data-level={level}>{level ? PRESSURE_LABEL[level] : unavailable}</span>;
}
function Metric({ label, value, note }: {label:string;value:string;note:string}) {
  return <article className="occ-metric"><span>{label}</span><strong>{value}</strong><small>{note}</small></article>;
}
const GeoMap = lazy(() => import("./GeoMap"));

function Geography({ rows, atlasQuery }: { rows: MunicipalityPressure[]; atlasQuery?:string }) {
  const atlasLink = (code?:string) => "#/atlas?" + atlasQuery + (code?"&code="+code:"");
  const [showMap, setShowMap] = useState(false);
  return <section className="occ-panel occ-geography" aria-labelledby="occ-geography-title">
    <header>
      <h2 id="occ-geography-title">Matriz territorial</h2>
      <p>Menções capturadas no recorte. A pressão atual usa a data de publicação das reclamações elegíveis de todos os canais, com ou sem caso vinculado.</p>
    </header>
    <button type="button" className="occ-button" aria-expanded={showMap} aria-controls="occ-map-region"
      onClick={() => setShowMap(value => !value)}>{showMap ? "Ocultar mapa" : "Abrir mapa do Piauí"}</button>
    {atlasQuery && <a className="occ-button" href={atlasLink()}>Explorar no Atlas</a>}
    <div id="occ-map-region" hidden={!showMap}>
      {showMap && <Suspense fallback={<LoadingState label="Preparando mapa…" />}><GeoMap rows={rows} /></Suspense>}
    </div>
    {rows.length ? <div className="occ-table-scroll" tabIndex={0} role="region" aria-label="Indicadores por município">
      <table>
        <thead><tr><th scope="col">Localidade</th><th scope="col">Pressão atual</th><th scope="col">Menções</th><th scope="col">Reclamações</th><th scope="col">Alto risco</th><th scope="col">Por 10 mil ligações</th></tr></thead>
        <tbody>{rows.map((row, index) => {
          const level = municipalityLevel(row);
          const unavailable = { municipal: row.pendingClassifications ? "Classificação pendente" : "Sem reclamações elegíveis",
            statewide: "Sem pressão municipal", unresolved: "Município sem confirmação" };
          return <tr key={row.ibgeCode ?? `${row.label}-${index}`}>
            <th scope="row">{atlasQuery && row.ibgeCode && /^22\d{5}$/u.test(row.ibgeCode) ? <a href={atlasLink(row.ibgeCode)}>{row.label}</a> : row.label}{row.ibgeCode && <small className="occ-score">IBGE {row.ibgeCode}</small>}</th>
            <td><Level level={level} unavailable={row.geographicScope && unavailable[row.geographicScope]} />{level && <small className="occ-score">{number(row.pressureScore)}/100</small>}</td>
            <td>{number(row.mentions)}</td><td>{number(row.complaints)}</td><td>{number(row.highRisk)}</td>
            <td>{(row.activeConnections ?? 0) > 0 ? number(row.complaintsPer10kConnections, 2) : "—"}</td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <p className="occ-muted">Sem registros municipais neste recorte.</p>}
    <small>— = informação indisponível. A taxa usa ligações ativas cadastradas, conforme os valores retornados pela API.</small>
  </section>;
}

export function CommandCenter({ data, demo, synthetic = false, updating, failed, atlasEnabled }:Props) {
  const cases=useMemo(()=>rankCases(data.pressureClusters),[data.pressureClusters]);
  const municipalities=useMemo(()=>rankMunicipalities(data.municipalities),[data.municipalities]);
  const insights=useMemo(()=>buildInsights(data),[data]);
  const [expanded,setExpanded]=useState(false);
  const ratio = sourceRatio(data);
  const generated = timestamp(data.generatedAt);
  const stale = !demo && (failed || (generated !== null && Date.now() - generated > 600_000));
  const status = demo ? "Demonstração" : stale ? "Leitura desatualizada" : updating ? "Atualizando" : generated === null ? "Data da leitura indisponível" : synthetic ? "Dados sintéticos" : "Dados reais";
  const relevance = data.kpis.mentions > 0 ? data.kpis.relevantMentions * 100 / data.kpis.mentions : null;
  return <section className="occ" aria-label="Centro de comando Observa">
    <header className="occ-hero"><div><h2>Inteligência situacional</h2><p>Prioridades, sinais territoriais e qualidade da informação.</p></div><div className="occ-meta"><strong>{status}</strong><small>{demo ? "Amostra fixa" : `Leitura: ${dateLabel(data.generatedAt)} · Fortaleza`}</small></div></header>
    {synthetic && <p className="occ-warning" role="status">Demonstração executiva com dados sintéticos. Os filtros consultam a base local da demonstração.</p>}
    {demo && <p className="occ-warning" role="status">Amostra demonstrativa: os números não representam a operação real, e os filtros de período não recalculam a amostra.</p>}
    {stale && <p className="occ-warning">Os números são da última leitura disponível. Consulte a data da leitura antes de usar o painel.</p>}
    <div className="occ-metrics">
      <Metric label="Menções monitoradas" value={number(data.kpis.mentions)} note="Capturas no período"/>
      <Metric label="Reclamações relevantes" value={number(data.kpis.relevantMentions)} note={relevance === null ? "Sem base para proporção" : `${pct(relevance)} das menções`}/>
      <Metric label="Casos críticos abertos" value={number(data.kpis.criticalOpen)} note="P1/P2 criados no período"/>
      <Metric label="Alertas de concentração" value={number(data.kpis.pressureAlerts)} note={`${countLabel(data.kpis.activeClusters, "agrupamento ativo", "agrupamentos ativos")}`}/>
      <Metric label="Tempo médio de resposta" value={data.kpis.averageResponseMinutes==null?"—":number(data.kpis.averageResponseMinutes,1)==="—"?"—":`${number(data.kpis.averageResponseMinutes,1)} min`} note="Casos com primeira resposta registrada"/>
    </div>
    <SentinelSummary />
    <div className="occ-grid">
      <section className="occ-panel"><header><h2>Briefing executivo</h2><p>Resumo por regras a partir desta leitura do painel.</p></header>
        {insights.map(i=><article className="occ-insight" data-tone={i.tone} key={i.title}><h3>{i.title}</h3><p>{i.evidence}</p><small>Próximo passo: {i.action}</small></article>)}
      </section>
      <section className="occ-panel"><header><h2>Fila de prioridades</h2><p>Agrupamentos retornados pela API, ordenados por severidade, pressão, pontuação e última menção.</p></header>
        {(expanded?cases:cases.slice(0,5)).map(c=><article className="occ-case" key={c.id}><div className="occ-case-top"><span className="occ-severity">{c.severity}</span><Level level={c.pressure_observed === false ? undefined : c.pressure_level}/>{c.pressure_observed !== false && <strong>{number(c.pressure_score)}/100</strong>}</div><h3>{c.title}</h3><p>{c.municipality||"Município não informado"} · {countLabel(c.mention_count, "menção", "menções")} · {countLabel(c.unique_author_count, "autor", "autores")} · {countLabel(c.source_count, "fonte", "fontes")}</p><small>Última menção: {dateLabel(c.last_mention_at)} · {c.pressure_observed === false ? "Ritmo indisponível" : `${number(c.velocity_6h, 1)} por hora nas últimas 6h`} · {({open:"Aberto", monitoring:"Em monitoramento", investigating:"Em apuração"} as Record<string, string>)[c.status] ?? c.status}</small></article>)}
        {!cases.length&&<p>Sem agrupamentos retornados. Isso não comprova ausência de risco.</p>}
        {cases.length>5&&<button type="button" className="occ-button" onClick={()=>setExpanded(v=>!v)} aria-expanded={expanded}>{expanded?"Mostrar menos":`Ver todos (${cases.length})`}</button>}
      </section>
      <section className="occ-panel occ-quality-panel"><header><h2>Qualidade e cobertura</h2><p>Cobertura geral de fontes cadastradas, não de população ou municípios.</p></header>
        <dl className="occ-quality"><div><dt>Fontes ativas / cadastradas</dt><dd>{data.coverage?`${number(data.coverage.active)} / ${number(data.coverage.total)}`:"—"}</dd></div><div><dt>Proporção de fontes ativas</dt><dd>{pct(ratio)}</dd></div><div><dt>Fontes com erro registrado</dt><dd>{number(data.coverage?.errors)}</dd></div><div><dt>Classificações pendentes ou com falha</dt><dd>{number(data.quality?.pendingClassifications)}</dd></div><div><dt>Última captura no recorte</dt><dd>{dateLabel(data.quality?.lastCapturedAt)}</dd></div><div><dt>Última coleta geral</dt><dd>{dateLabel(data.coverage?.lastCollection)}</dd></div></dl>
        <p className="occ-muted">Ausência de captura não significa ausência de ocorrência. A pressão é um indicador atual que considera todos os canais da localidade, mesmo com filtros no BI.</p>
      </section>
    </div>
    <Geography rows={municipalities} atlasQuery={!demo && atlasEnabled
      ? new URLSearchParams({basis:"executive",days:String(data.periodDays),asOf:data.generatedAt,...data.filters}).toString()
      : undefined} />
  </section>;
}
