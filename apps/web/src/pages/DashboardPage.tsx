import { useEffect, useState } from "react";
import {
  ExternalLink,
  Activity,
  AlertTriangle,
  Download,
  Filter,
  Gauge,
  RefreshCw,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api, ApiError } from "../api";
import { CommandCenter } from "../command-center/CommandCenter";
import { demoDashboard } from "../demo-data";
import { dashboardReport } from "../dashboard-report";
import type { DashboardData, DashboardFilters } from "../types";

const chartColors = ["#253e92", "#00a9ac", "#6ccdd0", "#7b8ab8"];
const channelName = (value: string) => ({web:'Portais', instagram:'Instagram', news:'Notícias', facebook:'Facebook', youtube:'YouTube'}[value] ?? value);

export function DashboardPage({ tenantId, tenantName, standalone = false, atlasAvailable = false, forecastAvailable = false, synthetic = false, pilotAvailable = false, finopsAvailable = false, customerSuccessAvailable = false }: { tenantId: string; tenantName: string; standalone?: boolean; atlasAvailable?: boolean; forecastAvailable?: boolean; synthetic?: boolean; pilotAvailable?: boolean; finopsAvailable?: boolean; customerSuccessAvailable?: boolean }) {
  const initial = new URLSearchParams(window.location.search);
  const [days, setDays] = useState(() => api.demoMode ? demoDashboard.periodDays : [7,30,90,180,365].includes(Number(initial.get('days'))) ? Number(initial.get('days')) : 30);
  const [filters, setFilters] = useState<DashboardFilters>(() => api.demoMode ? {} : Object.fromEntries(['channel','territory','category'].flatMap(key => initial.get(key) ? [[key,initial.get(key)!]] : [])));
  const [snapshot, setSnapshot] = useState<{key:string;data:DashboardData} | null>(null);
  const [exporting, setExporting] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);

  const key = JSON.stringify([tenantId, days, filters]);
  const data = snapshot?.key === key ? snapshot.data : null;

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setUpdating(true); setNotice(''); setFailed(false);
    api.dashboard(days, filters, controller.signal, tenantId).then(value => {
      if (active) setSnapshot({key, data:value});
    }).catch((error: Error) => {
      if (active) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) setSnapshot(null);
        setNotice(error.message); setFailed(true);
      }
    }).finally(() => { if (active) setUpdating(false); });
    const query = new URLSearchParams({days:String(days), ...filters});
    if (standalone) window.history.replaceState(null, '', '/bi?' + query);
    return () => { active = false; controller.abort(); };
  }, [days, filters, key, revision, standalone, tenantId]);

  useEffect(() => {
    if (api.demoMode) return;
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') setRevision(value => value + 1);
    };
    const timer = window.setInterval(refreshVisible, 300000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, []);

  async function exportReport(format: 'pdf' | 'csv') {
    if (!data) return;
    setExporting(true); setNotice('');
    try {
      if (api.demoMode) throw new Error('A exportação de dados reais exige o ambiente conectado.');
      const { downloadReport } = await import('../reports');
      const report=dashboardReport(data, tenantName);
      if(synthetic) report.notes.unshift("Demonstração executiva com dados sintéticos.");
      await downloadReport(report, format);
      setNotice('Download iniciado com os dados e filtros deste painel.');
    } catch(error) { setNotice(error instanceof Error ? error.message : 'Falha ao exportar o painel.'); }
    finally { setExporting(false); }
  }
  const refresh = () => setRevision(value => value + 1);
  const changeFilter = (field: keyof DashboardFilters, value: string) => setFilters(current => {
    const next = {...current}; if (value) next[field] = value; else delete next[field]; return next;
  });
  if (!data) return <div className="page-loading" role="status">{notice || <><RefreshCw className="spin" /> Carregando indicadores…</>}{notice && <button className="secondary-button" onClick={refresh}>Tentar novamente</button>}</div>;
  const channelTotal = data.channels.reduce((sum, item) => sum + item.value, 0);

  return (
    <div className="dashboard-page">
      <section className="page-header">
        <div><span className="eyebrow">BI executivo</span><h1>Panorama da reputação</h1><p>Acompanhe demandas, riscos e capacidade de resposta em todo o estado.</p></div>
        <div className="header-actions">
          {!standalone && customerSuccessAvailable && <a className="secondary-button" href="#/visao-executiva?painel=customer-success">Customer Success</a>}
          {!standalone && finopsAvailable && <a className="secondary-button" href="#/visao-executiva?painel=finops">Controle financeiro</a>}
          {!standalone && pilotAvailable && <a className="secondary-button" href="#/visao-executiva?painel=piloto">Abrir painel do piloto</a>}
          {!standalone && synthetic && <a className="secondary-button" href="#/visao-executiva?jornada=executiva">Abrir jornada executiva</a>}
          {!standalone && forecastAvailable && <a className="secondary-button" href="#/forecast">Abrir Forecast</a>}
          {!standalone && <a className="secondary-button" href="/bi" target="_blank" rel="noopener noreferrer"><ExternalLink />Abrir BI separado</a>}
          <button className="secondary-button" disabled={api.demoMode || exporting || updating || failed} onClick={() => exportReport('pdf')}><Download />{exporting ? 'Exportando…' : 'Exportar PDF'}</button>
          <button className="secondary-button" disabled={api.demoMode || exporting || updating || failed} onClick={() => exportReport('csv')}>Exportar CSV</button>
          <button className="primary-button" onClick={refresh} disabled={api.demoMode || updating}><RefreshCw className={updating ? "spin" : ""} />{updating ? "Atualizando…" : "Atualizar indicadores"}</button>
        </div>
      </section>
      {notice && <div className="toast" role={failed ? 'alert' : 'status'}>{failed ? 'Não foi possível atualizar. Os dados abaixo são da última leitura. ' : ''}{notice}</div>}
      <section className="filters-bar" aria-label="Filtros do BI">
        <div className="filter-leading"><Filter /><span>Filtros</span></div>
        <label><span>Período</span><select aria-label="Período" value={days} disabled={api.demoMode} onChange={(event) => setDays(Number(event.target.value))}><option value={7}>Últimos 7 dias</option><option value={30}>Últimos 30 dias</option><option value={90}>Últimos 90 dias</option><option value={180}>Últimos 180 dias</option><option value={365}>Últimos 365 dias</option></select></label>
        <label><span>Território</span><select aria-label="Território" value={filters.territory ?? ''} disabled={api.demoMode} onChange={event => changeFilter('territory', event.target.value)}><option value="">Todos os territórios</option>{[...new Set([...(data.filterOptions?.territories ?? []), ...(filters.territory ? [filters.territory] : [])])].map(value => <option key={value}>{value}</option>)}</select></label>
        <label><span>Canal</span><select aria-label="Canal" value={filters.channel ?? ''} disabled={api.demoMode} onChange={event => changeFilter('channel', event.target.value)}><option value="">Todos os canais</option>{[...new Set([...(data.filterOptions?.channels ?? []), ...(filters.channel ? [filters.channel] : [])])].map(value => <option key={value} value={value}>{channelName(value)}</option>)}</select></label>
        <label><span>Tema</span><select aria-label="Tema" value={filters.category ?? ''} disabled={api.demoMode} onChange={event => changeFilter('category', event.target.value)}><option value="">Todos os temas</option>{[...new Set([...(data.filterOptions?.categories ?? []), ...(filters.category ? [filters.category] : [])])].map(value => <option key={value}>{value}</option>)}</select></label>
        {Object.keys(filters).length > 0 && <button className="text-button" onClick={() => setFilters({})}>Limpar filtros</button>}
      </section>
      <CommandCenter data={data} demo={api.demoMode} synthetic={synthetic} updating={updating} failed={failed} atlasDays={!standalone && atlasAvailable && [7,30,90].includes(days) ? days : (!standalone && atlasAvailable ? 30 : undefined)} />
      <section className="dashboard-grid dashboard-grid-main">
        <article className="panel chart-panel wide-panel">
          <div className="panel-heading"><div><h2>Evolução das menções</h2><p>Capturas por dia em Fortaleza; alto risco inclui P1 e P2.</p></div><div className="chart-legend"><span><i className="legend-aqua" />Menções</span><span><i className="legend-red" />Alta criticidade</span></div></div>
          <div className="chart-height">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.timeline} margin={{ top: 12, right: 8, left: -20, bottom: 0 }}>
                <defs><linearGradient id="mentionsGradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#00a9ac" stopOpacity={0.28}/><stop offset="100%" stopColor="#00a9ac" stopOpacity={0.02}/></linearGradient></defs>
                <CartesianGrid vertical={false} stroke="#e5eaf2" />
                <XAxis tickFormatter={value => String(value).slice(5).split("-").reverse().join("/")} dataKey="date" axisLine={false} tickLine={false} tick={{ fill: "#768098", fontSize: 11 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: "#768098", fontSize: 11 }} />
                <Tooltip contentStyle={{ borderRadius: 12, border: "1px solid #dce3ef", boxShadow: "0 10px 30px #12204d18" }} />
                <Area isAnimationActive={false} type="monotone" dataKey="mentions" name="Menções" stroke="#00a9ac" strokeWidth={3} dot={{r:3}} fill="url(#mentionsGradient)" />
                <Area isAnimationActive={false} type="monotone" dataKey="critical" name="Alta criticidade" stroke="#d64357" strokeWidth={2} fill="transparent" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </article>
        <article className="panel chart-panel">
          <div className="panel-heading"><div><h2>Distribuição por canal</h2><p>Origem das menções.</p></div></div>
          <div className="donut-layout">
            <div className="donut-chart"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie isAnimationActive={false} data={data.channels} dataKey="value" nameKey="label" innerRadius={52} outerRadius={75} paddingAngle={3} stroke="none">{data.channels.map((entry, index) => <Cell key={entry.label} fill={chartColors[index % chartColors.length]} />)}</Pie><Tooltip /></PieChart></ResponsiveContainer><div><strong>{data.kpis.mentions.toLocaleString("pt-BR")}</strong><span>menções</span></div></div>
            <div className="donut-legend">{data.channels.map((item, index) => <div key={item.label}><i style={{ backgroundColor: chartColors[index % chartColors.length] }} /><span>{channelName(item.label)}</span><strong>{channelTotal ? (item.value / channelTotal * 100).toFixed(1) : "0"}%</strong></div>)}</div>
          </div>
        </article>
      </section>
      <section className="dashboard-grid dashboard-grid-lower">
        <article className="panel chart-panel">
          <div className="panel-heading"><div><h2>Principais temas</h2><p>Demandas classificadas no período.</p></div></div>
          <div className="bar-chart-height" style={{height:Math.max(210, data.categories.length * 32)}}><ResponsiveContainer width="100%" height="100%"><BarChart data={data.categories} layout="vertical" margin={{ left: 8, right: 20 }}><XAxis type="number" hide /><YAxis dataKey="label" type="category" axisLine={false} tickLine={false} width={95} tick={{ fill: "#59647c", fontSize: 11 }} /><Tooltip /><Bar isAnimationActive={false} dataKey="value" name="Menções" fill="#253e92" radius={[0, 7, 7, 0]} barSize={11} /></BarChart></ResponsiveContainer></div>
        </article>
        <article className="panel severity-panel">
          <div className="panel-heading"><div><h2>Casos por gravidade</h2><p>Criados no período; abertos e encerrados.</p></div></div>
          <div className="severity-list">{data.severities.map((item) => { const max = Math.max(...data.severities.map((entry) => entry.value), 1); return <div className="severity-row" key={item.label}><span className={`severity severity-${item.label.toLowerCase()}`}>{item.label}</span><div><i style={{ width: `${Math.max((item.value / max) * 100, 4)}%` }} /></div><strong>{item.value}</strong></div>; })}</div>
          <div className="critical-note"><AlertTriangle /><span><strong>{data.kpis.highRiskMentions} menções de alto risco</strong> identificadas no período.</span></div>
        </article>
        <article className="panel sla-panel">
          <div className="panel-heading"><div><h2>Cumprimento de SLA</h2><p>Casos respondidos no prazo.</p></div></div>
          <div className="sla-gauge" style={{ "--sla": `${(data.kpis.slaPercentage ?? 0) * 3.6}deg` } as React.CSSProperties}><div><strong>{data.kpis.slaPercentage == null ? "—" : `${data.kpis.slaPercentage}%`}</strong><span>{data.kpis.slaPercentage == null ? "sem dados" : "dentro do prazo"}</span></div></div>
          <div className="sla-foot"><Activity /><span>Meta proposta: 90%</span><strong>{data.kpis.slaPercentage == null ? "Não apurado" : data.kpis.slaPercentage >= 90 ? "Atingida" : `${90 - data.kpis.slaPercentage} p.p. abaixo`}</strong></div>
        </article>
      </section>
      <section className="panel territories-panel">
        <div className="panel-heading"><div><h2>Territórios por volume</h2><p>Distribuição das menções no recorte.</p></div></div>
        {data.territories.length ? <div className="territory-grid">{data.territories.map((territory, index) => <div key={territory.label}>
          <span className="territory-position">{String(index + 1).padStart(2, "0")}</span>
          <span><strong title={territory.label}>{territory.label}</strong><small>{territory.value} menções</small></span>
          <div><i style={{ width: `${territory.value / Math.max(1, ...data.territories.map(item => item.value)) * 100}%` }} /></div>
        </div>)}</div> : <p>Sem territórios no recorte.</p>}
      </section>
      <details className="bi-methodology"><summary>Como interpretar os indicadores</summary><p>Menções são contabilizadas pela data de captura. Casos, pela data de criação. Com filtros, entram apenas casos ligados a menções correspondentes no período. Descartes e casos fundidos ficam fora dos indicadores.</p><p>A pressão representa a situação atual da categoria e localidade, considerando todos os canais, mesmo quando o painel é filtrado. A classificação segue as regras já cadastradas; pendências podem alterar os números após o processamento.</p><p>O painel consulta dados armazenados e não inicia coletas nem chamadas de IA. Falhas de fontes podem reduzir a cobertura. Ausência de captura não significa ausência de ocorrências.</p></details>
    </div>
  );
}
