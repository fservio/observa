import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, GalleryHorizontalEnd, MapPin, Layers3 } from "lucide-react";
import { request } from "../api";
import { EmptyState, LoadingState, PageHeader } from "../design-system";
import { parseGeometry, projectShapes } from "../command-center/geo";
import { normalizeSearch } from "../shell/commands";
import type { AtlasCity, AtlasCount, AtlasDetail, AtlasMetric, AtlasOverview, AtlasWindow } from "../atlas-types";
import "./atlas.css";

const fmt=new Intl.NumberFormat("pt-BR");
const calendar=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Fortaleza",dateStyle:"short"});
const clock=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Fortaleza",dateStyle:"short",timeStyle:"short"});
const metrics={signals:"Manifestações",cases:"Casos",incidents:"Incidentes"} as const;
const layers={territories:"Territórios de desenvolvimento",...metrics,coverage:"Cobertura atual"} as const;
type Layer=keyof typeof layers;
const radarLabels:Record<string,string>={configured_sources_current:"Fontes atuais",partial:"Cobertura parcial",blind_spot:"Lacuna de cobertura",unknown:"Sem evidência de cobertura"};
const statusLabels:Record<string,string>={new:"Nova",triaged:"Triada",linked:"Vinculada",archived:"Arquivada",open:"Aberto",
  monitoring:"Em monitoramento",awaiting_information:"Aguardando informação",responded:"Respondido",resolved:"Resolvido",
  investigating:"Em investigação",confirmed:"Confirmado",in_progress:"Em andamento",normalized:"Normalizado",closed:"Encerrado",confirmation_unavailable:"Confirmação sem evidência vigente"};
const alertLabels:Record<string,string>={severity_p1:"Severidade P1",severity_p2:"Severidade P2",sla_due:"Prazo de SLA próximo",
  sla_breached:"SLA vencido",pressure_recorded_alert:"Pressão registrada · alerta",pressure_recorded_crisis:"Pressão registrada · crise"};
const colors=["#82e4ce","#6dc9f3","#8faef7","#b8adf1","#e2b5e1","#f5a9bd","#f3b58c","#f4d58a","#c6df8d","#8bd8a8","#6fc2cc","#d9c6a3"];
const unavailable="#364a61";
const offFilter="#1b2a3d";
const interval=(w:AtlasWindow)=>calendar.format(w.startMs)+" a "+calendar.format(w.endMs-1);
const count=(metric:AtlasCount|null|undefined)=>metric==null?"—":fmt.format(metric.value)+(metric.complete?"":" · parcial");

function shade(city:AtlasCity,layer:Layer) {
  if(layer==="territories") return colors[Number(city.territoryId?.slice(2))-1]??unavailable;
  if(layer==="coverage") return ({configured_sources_current:"#78d4d0",partial:"#f4c775",blind_spot:"#df9aa9"} as Record<string,string>)[city.radarStatus??""]??unavailable;
  const metric=city[layer];
  if(!metric) return unavailable;
  if(!metric.complete) return "#f4c775";
  return metric.value===0?"#b6c9e7":metric.value<5?"#759fed":"#abbaef";
}
function Legend({layer,overview}:{layer:Layer;overview:AtlasOverview}) {
  const items=layer==="territories"?overview.territories.map(t=>[t.name,colors[Number(t.id.slice(2))-1]]):
    layer==="coverage"?[["Fontes atuais","#78d4d0"],["Parcial","#f4c775"],["Lacuna","#df9aa9"],["Sem evidência",unavailable]]:
    [["0 observado","#b6c9e7"],["1 a 4","#759fed"],["5 ou mais","#abbaef"],["Parcial","#f4c775"],["Sem dados",unavailable]];
  return <ul className="atlas-legend" aria-label="Legenda do mapa">{items.map(([label,color])=>
    <li key={label}><i style={{background:color}} aria-hidden="true" />{label}</li>)}</ul>;
}
function MapView({overview,visible,layer,selected,onSelect}:{overview:AtlasOverview;visible:AtlasCity[];
  layer:Layer;selected:string;onSelect:(code:string)=>void}) {
  const [paths,setPaths]=useState<ReturnType<typeof projectShapes>>();
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    fetch(import.meta.env.BASE_URL+"geo/piaui-municipios.geojson",{signal:controller.signal,credentials:"omit",redirect:"error"})
      .then(response=>{ if(!response.ok) throw Error("Malha indisponível"); return response.json(); })
      .then(raw=>{
        const shapes=parseGeometry(raw);
        const official=new Set(overview.municipalities.map(city=>city.code));
        if(shapes.length!==224 || shapes.some(shape=>!official.has(shape.code))) throw Error("Malha fora do catálogo");
        const projected=projectShapes(shapes,380,450);
        if(projected.length!==224) throw Error("Projeção inválida");
        if(!controller.signal.aborted) setPaths(projected);
      }).catch(()=>{if(!controller.signal.aborted) setFailed(true);});
    return ()=>controller.abort();
  },[overview.municipalities]);
  const byCode=useMemo(()=>new Map(visible.map(city=>[city.code,city])),[visible]);
  return <>
    {failed ? <p role="status">Malha indisponível. Consulte a tabela abaixo.</p> : paths ?
      <svg viewBox="0 0 380 450" className="atlas-map" role="img" aria-label="Mapa municipal do Piauí. Use a tabela para seleção por teclado.">
        {paths.map(shape=>{
          const city=byCode.get(shape.code);
          const label=city && (layer==="territories"?overview.territories.find(t=>t.id===city.territoryId)?.name:
            layer==="coverage"?radarLabels[city.radarStatus??"unknown"]:count(city[layer]));
          return <path key={shape.code} d={shape.path} fill={city?shade(city,layer):offFilter} fillRule="evenodd"
            stroke={shape.code===selected?"#fff":"#172735"} strokeWidth={shape.code===selected?2.5:.65}
            vectorEffect="non-scaling-stroke" className={city?"atlas-map-target":undefined}
            onClick={city?()=>onSelect(shape.code):undefined}><title>{shape.name}{label?" · "+label:""}</title></path>;
        })}
      </svg> : <LoadingState label="Carregando malha municipal…" />}
    <Legend layer={layer} overview={overview} />
  </>;
}
function MetricValue({label,value,note}:{label:string;value:string;note?:string}) {
  return <div className="atlas-number"><span>{label}</span><strong>{value}</strong>{note&&<small>{note}</small>}</div>;
}
function DNA({data}:{data:AtlasDetail}) {
  return <div className="atlas-dna-content">
    <p className="atlas-muted">{data.territory?.name??"Território indisponível"} · IBGE {data.municipality.code}</p>
    <dl className="atlas-facts">
      <div><dt>População residente</dt><dd>{data.population?fmt.format(data.population.value):"Indisponível"}</dd><small>Censo IBGE 2022</small></div>
      <div><dt>Cobertura atual</dt><dd>{radarLabels[data.coverageStatus]??radarLabels.unknown}</dd>
        {data.coverage&&<small>{data.coverage.healthy} de {data.coverage.expected} fontes configuradas atuais</small>}</div>
    </dl>
    {!data.operationalAvailable&&<p className="atlas-gap">Indicadores operacionais indisponíveis para este recorte autorizado.</p>}
    <div className="atlas-numbers">{Object.entries(metrics).map(([key,label])=>
      <MetricValue key={key} label={label} value={count(data[key as AtlasMetric])} />)}</div>
    <p className="atlas-muted">Período {interval(data.window)} · Atualizado {clock.format(data.generatedAt)}</p>
    <p className="atlas-gap">Cobertura histórica sem comprovação. Os totais referem-se aos registros autorizados no sistema.</p>
    <details open>
      <summary>Histórico de acontecimentos</summary>
      {data.events ? <>
        {data.events.items.length?<ol className="atlas-history">{data.events.items.map((row,i)=>
          <li key={i}><time dateTime={row.occurredAt}>{clock.format(new Date(row.occurredAt))}</time>
            <span>{metrics[row.kind as AtlasMetric]} · {statusLabels[row.status]??"Status registrado"}</span></li>)}</ol>:
          <p>Nenhum acontecimento no recorte disponível.</p>}
        {data.events.truncated&&<small>São exibidos os 20 mais recentes.</small>}
      </>:<p>Histórico indisponível.</p>}
    </details>
    <details><summary>Alertas existentes · Sentinel</summary>
      {data.sentinel?.items.length ? <ul>{data.sentinel.items.map((row,i)=><li key={i}>
        {alertLabels[row.kind]??"Alerta registrado"} · {row.closed?"Encerrado":"Aberto"} · {clock.format(new Date(row.openedAt))}</li>)}</ul>
        : <p>{data.sentinel?"Nenhum alerta no recorte.":"Alertas indisponíveis."}</p>}
      {data.sentinel?.truncated&&<small>São exibidos os 20 mais recentes.</small>}
    </details>
    <details><summary>Relações entre acontecimentos · Nexus</summary>
      {data.nexus ? <p>{data.nexus.count} relação(ões) candidatas para revisão · {interval(data.nexus.window)}{!data.nexus.complete?" · amostra parcial":""}.</p>
        : <p>Relações indisponíveis para este recorte.</p>}
    </details>
    <details><summary>Referências institucionais · Memory</summary>
      {data.memory?.items.length ? <ul>{data.memory.items.map((row,i)=><li key={i}>{row.title} · versão {row.version}</li>)}</ul>:
        <p>{data.memory?"Nenhuma referência vigente e autorizada vinculada a este município.":"Referências indisponíveis."}</p>}
      {data.memory?.truncated&&<small>São exibidas até 20 referências.</small>}
    </details>
  </div>;
}
export function AtlasPage({semanticAvailable=false}:{semanticAvailable?:boolean}) {
  const [overview,setOverview]=useState<AtlasOverview>();
  const [detail,setDetail]=useState<AtlasDetail>();
  const params=new URLSearchParams(window.location.hash.split("?")[1]);
  const linkedDays=params.get("days")??"";
  const [linked,setLinked]=useState(params.get("basis")==="executive"&&Boolean(params.get("asOf")));
  const [days,setDays]=useState((linked?["7","30","90","180","365"]:["7","30","90"]).includes(linkedDays)?linkedDays:"30");
  const apiQuery=new URLSearchParams({days,basis:linked?"executive":"live"});
  if(linked) for(const key of ["basis","asOf","channel","territory","category"]) {
    const value=params.get(key);
    if(value) apiQuery.set(key,value);
  }
  const selection=apiQuery.toString();
  const [query,setQuery]=useState("");
  const [territory,setTerritory]=useState("");
  const [layer,setLayer]=useState<Layer>("territories");
  const linkedCode=params.get("code")??"";
  const [selected,setSelected]=useState(/^22\d{5}$/u.test(linkedCode)?linkedCode:"");
  const dnaHeading=useRef<HTMLHeadingElement>(null);
  const [page,setPage]=useState(0);
  const [error,setError]=useState("");
  const [detailError,setDetailError]=useState("");
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setError("");setOverview(undefined);
    request<AtlasOverview>("/api/atlas/overview?"+selection,{signal:controller.signal}).then(setOverview)
      .catch((err:Error)=>{if(!controller.signal.aborted)setError(err.message);});
    return ()=>controller.abort();
  },[selection,retry]);
  useEffect(()=>{
    setDetail(undefined);setDetailError("");
    if(!selected) return;
    const controller=new AbortController();
    request<AtlasDetail>("/api/atlas/municipalities/"+selected+"?"+selection,{signal:controller.signal}).then(setDetail)
      .catch((err:Error)=>{if(!controller.signal.aborted)setDetailError(err.message);});
    return ()=>controller.abort();
  },[selected,selection,retry]);
  const term=normalizeSearch(query);
  const visible=useMemo(()=>(overview?.municipalities??[]).filter(city=>
    (!territory||city.territoryId===territory)&&(!term||[city.name,city.code,...(city.aliases??[])].some(value=>normalizeSearch(value).includes(term)))),
    [overview,territory,term]);
  const region=overview?.regions.find(row=>row.territoryId===territory);
  const current=overview?.municipalities.find(city=>city.code===selected);
  return <div className="atlas-page">
    <PageHeader eyebrow="Inteligência territorial" title="Atlas" description="Explore os municípios do Piauí, as fontes monitoradas e os acontecimentos no recorte autorizado." />
    <div className="panel atlas-controls">
      <label><span id="atlas-filter-search">Buscar por município ou código IBGE</span><input aria-labelledby="atlas-filter-search" type="search" value={query} maxLength={160} placeholder="Ex. Teresina ou 2211001"
        onChange={e=>{setQuery(e.target.value);setPage(0);}}/></label>
      <label><span id="atlas-filter-territory">Território de desenvolvimento</span><select aria-labelledby="atlas-filter-territory" value={territory} onChange={e=>{setTerritory(e.target.value);setPage(0);}}>
        <option value="">Todos os territórios</option>{overview?.territories.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      <label><span id="atlas-filter-period">Período</span><select aria-labelledby="atlas-filter-period" value={linked?"executive":days} onChange={e=>{setLinked(false);setDays(e.target.value);setPage(0);}}>
        {linked&&<option value="executive">Visão Executiva · últimos {days} dias</option>}
        <option value="7">Últimos 7 dias</option><option value="30">Últimos 30 dias</option><option value="90">Últimos 90 dias</option></select></label>
    </div>
    <p className="atlas-gap">{linked
      ? "As manifestações usam o mesmo período e filtros da Visão Executiva. Casos e incidentes são contados por cadastro no período."
      : "O período inclui as manifestações capturadas hoje. Casos e incidentes são contados por cadastro."}</p>
    {error && <div className="panel atlas-section"><p role="alert" className="form-error">{error}</p>
      <button className="secondary-button" onClick={()=>setRetry(retry+1)}>Tentar novamente</button></div>}
    {!overview&&!error&&<LoadingState label="Carregando recorte territorial…" />}
    {overview&&<>
      <div className="atlas-grid">
        <section className="atlas-map-card" aria-labelledby="atlas-map-title">
          <div className="atlas-map-header"><div><small><Layers3 size={15} aria-hidden="true"/> Piauí · IBGE</small><h2 id="atlas-map-title">Mapa territorial</h2></div>
            <label><span id="atlas-filter-layer">Camada</span><select aria-labelledby="atlas-filter-layer" value={layer} onChange={e=>setLayer(e.target.value as Layer)}>
              {Object.entries(layers).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label></div>
          <MapView overview={overview} visible={visible} layer={layer} selected={selected} onSelect={setSelected} />
        </section>
        <section className="panel atlas-section atlas-dna" aria-labelledby="atlas-dna-title">
          <div className="atlas-section-heading"><MapPin size={19} aria-hidden="true" /><span>Municipal DNA</span></div>
          <h2 id="atlas-dna-title" tabIndex={-1} ref={dnaHeading}>{current?.name??"Ficha municipal"}</h2>
          {detail && detail.municipality.code===selected && <DNA data={detail} />}
          {semanticAvailable && detail?.operationalAvailable && <a href={`#/conhecimento?ibge=${detail.municipality.code}`}>Pesquisar evidências deste município</a>}
          {detailError&&<p role="alert" className="form-error">{detailError}</p>}
          {!detail&&!detailError&&(selected?<LoadingState label="Carregando indicadores municipais…"/>:
            <EmptyState title="Selecione um município" description="Abra pelo mapa ou pela tabela abaixo para consultar os indicadores e a origem dos dados." />)}
        </section>
      </div>
      {region&&<section className="panel atlas-section"><h2>Recorte regional</h2>
        <p className="atlas-muted">Subtotais dos municípios com informação acessível. A área autorizada pode cobrir apenas parte do território.</p>
        <div className="atlas-numbers">{Object.entries(metrics).map(([key,label])=>{
          const value=region[key as AtlasMetric];
          return <MetricValue label={label} key={key} value={value.observedSubtotal===null?"—":fmt.format(value.observedSubtotal)}
            note={value.reportedMunicipalities+" de "+value.expectedMunicipalities+" municípios com registros consultáveis"} />;
        })}</div></section>}
      <section className="panel atlas-section"><div className="atlas-section-heading"><GalleryHorizontalEnd size={18} aria-hidden="true" /><span>Consulta municipal</span></div>
        <h2>Municípios e indicadores</h2><p className="atlas-muted">Período {interval(overview.window)} · Atualizado {clock.format(overview.generatedAt)}</p>
        {visible.length?<div className="atlas-table-frame" tabIndex={0} role="region" aria-label="Tabela de municípios e indicadores">
          <table className="atlas-table">
            <caption>Selecione um município para abrir o Municipal DNA.</caption>
            <thead><tr><th scope="col">Município</th><th scope="col">Código IBGE</th><th scope="col">Manifestações</th><th scope="col">Casos</th><th scope="col">Incidentes</th><th scope="col">Cobertura atual</th></tr></thead>
            <tbody>{visible.slice(page*15,page*15+15).map(city=><tr key={city.code}>
              <th scope="row"><button className="atlas-city-button" aria-pressed={selected===city.code} onClick={()=>{setSelected(city.code);dnaHeading.current?.focus();}}>{city.name}<ArrowRight size={14} aria-hidden="true"/></button></th>
              <td>{city.code}</td><td>{count(city.signals)}</td><td>{count(city.cases)}</td><td>{count(city.incidents)}</td>
              <td>{radarLabels[city.radarStatus??"unknown"]}</td>
            </tr>)}</tbody></table>
        </div>:<p role="status">Nenhum município corresponde aos filtros.</p>}
        {visible.length>15&&<div className="atlas-pagination"><button className="secondary-button" disabled={page===0} onClick={()=>setPage(page-1)}>Anterior</button>
          <span role="status">Página {page+1} de {Math.ceil(visible.length/15)}</span>
          <button className="secondary-button" disabled={(page+1)*15>=visible.length} onClick={()=>setPage(page+1)}>Próxima</button></div>}
      </section>
      <section className="panel atlas-section"><h2>Fontes e critérios</h2>
        <ul className="atlas-sources">{Object.values(overview.sources).map(source=><li key={source.revision}>
          <a href={source.url} rel="noreferrer">{source.label}</a><small>{source.revision} · Consulta {source.retrieved}</small>
        </li>)}</ul>
        <p className="atlas-muted">Monitoramento por captura. Casos e incidentes por cadastro. Os territórios da SEPLAN são divisões de planejamento. A cobertura atual descreve a saúde das fontes configuradas.</p>
      </section>
    </>}
  </div>;
}
