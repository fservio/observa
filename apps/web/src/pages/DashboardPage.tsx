import { useEffect, useState } from "react";
import {
  ExternalLink,
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Clock3,
  Download,
  Filter,
  Gauge,
  MessageSquareText,
  RefreshCw,
  ShieldAlert,
  Target,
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
import { api } from "../api";
import { dashboardReport } from "../dashboard-report";
import type { DashboardData, DashboardFilters } from "../types";

const chartColors = ["#253e92", "#00a9ac", "#6ccdd0", "#7b8ab8"];
const pressureLabels = { normal: "Normal", watch: "Observação", alert: "Alerta", crisis: "Crise potencial" } as const;

function KpiCard({ icon: Icon, label, value, note, trend, tone = "blue" }: {
  icon: typeof Activity; label: string; value: string; note: string; trend?: "up" | "down"; tone?: string;
}) {
  return (
    <article className={`kpi-card tone-${tone}`}>
      <div className="kpi-top"><span className="kpi-icon"><Icon /></span>{trend && <span className={`trend ${trend}`}>{trend === "up" ? <ArrowUpRight /> : <ArrowDownRight />}{note}</span>}</div>
      <strong>{value}</strong>
      <p>{label}</p>
      {!trend && <small>{note}</small>}
    </article>
  );
}

const formatDate = (value: string | null | undefined) => value ? new Date(value.includes('T') ? value : value.replace(' ', 'T') + 'Z').toLocaleString('pt-BR', {timeZone:'America/Fortaleza'}) : 'Sem registros';
const channelName = (value: string) => ({web:'Portais', instagram:'Instagram', news:'Notícias', facebook:'Facebook', youtube:'YouTube'}[value] ?? value);

export function DashboardPage({ tenantName, standalone = false }: { tenantName: string; standalone?: boolean }) {
  const initial = new URLSearchParams(window.location.search);
  const [days, setDays] = useState(() => [7,30,90,180,365].includes(Number(initial.get('days'))) ? Number(initial.get('days')) : 30);
  const [filters, setFilters] = useState<DashboardFilters>(() => Object.fromEntries(['channel','territory','category'].flatMap(key => initial.get(key) ? [[key,initial.get(key)!]] : [])));
  const [snapshot, setSnapshot] = useState<{key:string;data:DashboardData} | null>(null);
  const [exporting, setExporting] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const [showGeography, setShowGeography] = useState(false);
  const key = JSON.stringify([days, filters]);
  const data = snapshot?.key === key ? snapshot.data : null;

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setUpdating(true); setNotice(''); setFailed(false);
    api.dashboard(days, filters, controller.signal).then(value => {
      if (active) setSnapshot({key, data:value});
    }).catch((error: Error) => {
      if (active) { setNotice(error.message); setFailed(true); }
    }).finally(() => { if (active) setUpdating(false); });
    const query = new URLSearchParams({days:String(days), ...filters});
    if (standalone) window.history.replaceState(null, '', '/bi?' + query);
    return () => { active = false; controller.abort(); };
  }, [days, filters, key, revision, standalone]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setRevision(value => value + 1);
    }, 300000);
    return () => window.clearInterval(timer);
  }, []);

  async function exportReport(format: 'pdf' | 'csv') {
    if (!data) return;
    setExporting(true); setNotice('');
    try {
      if (api.demoMode) throw new Error('A exportação de dados reais exige o ambiente conectado.');
      const { downloadReport } = await import('../reports');
      await downloadReport(dashboardReport(data, tenantName), format);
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
  const relevantPercentage = data.kpis.mentions ? (data.kpis.relevantMentions / data.kpis.mentions * 100).toFixed(1) : "0";

  return (
    <div className="dashboard-page">
      <section className="page-header">
        <div><span className="eyebrow">BI executivo</span><h1>Panorama da reputação</h1><p>Acompanhe demandas, riscos e capacidade de resposta em todo o estado.</p></div>
        <div className="header-actions">
          {!standalone && <a className="secondary-button" href="/bi" target="_blank" rel="noopener noreferrer"><ExternalLink />Abrir BI separado</a>}
          <button className="secondary-button" disabled={exporting || updating || failed} onClick={() => exportReport('pdf')}><Download />{exporting ? 'Exportando…' : 'Exportar PDF'}</button>
          <button className="secondary-button" disabled={exporting || updating || failed} onClick={() => exportReport('csv')}>Exportar CSV</button>
          <button className="primary-button" onClick={refresh} disabled={updating}><RefreshCw className={updating ? "spin" : ""} />{updating ? "Atualizando…" : "Atualizar indicadores"}</button>
        </div>
      </section>
      {notice && <div className="toast" role={failed ? 'alert' : 'status'}>{failed ? 'Não foi possível atualizar. Os dados abaixo são da última leitura. ' : ''}{notice}</div>}
      <div className="bi-freshness"><span className={api.demoMode ? '' : 'bi-live-dot'} />{api.demoMode ? 'Dados demonstrativos' : 'Dados reais'} · Atualizado em {formatDate(data.generatedAt)} (Fortaleza)<span>Atualização a cada 5 minutos com esta aba visível.</span></div>
      <section className="filters-bar" aria-label="Filtros do BI">
        <div className="filter-leading"><Filter /><span>Filtros</span></div>
        <label><span>Período</span><select aria-label="Período" value={days} onChange={(event) => setDays(Number(event.target.value))}><option value={7}>Últimos 7 dias</option><option value={30}>Últimos 30 dias</option><option value={90}>Últimos 90 dias</option><option value={180}>Últimos 180 dias</option><option value={365}>Últimos 365 dias</option></select></label>
        <label><span>Território</span><select aria-label="Território" value={filters.territory ?? ''} disabled={api.demoMode} onChange={event => changeFilter('territory', event.target.value)}><option value="">Todos os territórios</option>{[...new Set([...(data.filterOptions?.territories ?? []), ...(filters.territory ? [filters.territory] : [])])].map(value => <option key={value}>{value}</option>)}</select></label>
        <label><span>Canal</span><select aria-label="Canal" value={filters.channel ?? ''} disabled={api.demoMode} onChange={event => changeFilter('channel', event.target.value)}><option value="">Todos os canais</option>{[...new Set([...(data.filterOptions?.channels ?? []), ...(filters.channel ? [filters.channel] : [])])].map(value => <option key={value} value={value}>{channelName(value)}</option>)}</select></label>
        <label><span>Tema</span><select aria-label="Tema" value={filters.category ?? ''} disabled={api.demoMode} onChange={event => changeFilter('category', event.target.value)}><option value="">Todos os temas</option>{[...new Set([...(data.filterOptions?.categories ?? []), ...(filters.category ? [filters.category] : [])])].map(value => <option key={value}>{value}</option>)}</select></label>
        {Object.keys(filters).length > 0 && <button className="text-button" onClick={() => setFilters({})}>Limpar filtros</button>}
      </section>
      {data.quality && <div className="bi-quality"><span><strong>{data.quality.pendingClassifications}</strong> classificações pendentes ou com falha neste recorte</span><span>Última captura: {formatDate(data.quality.lastCapturedAt)}</span>{data.coverage && <span>Cobertura geral: {data.coverage.active}/{data.coverage.total} fontes ativas · {data.coverage.errors} com erro registrado</span>}</div>}
      {data.kpis.mentions === 0 && <div className="bi-empty" role="status">Nenhuma menção capturada para estes filtros. Isso não comprova ausência de ocorrências.</div>}
      <section className="kpi-grid">
        <KpiCard icon={MessageSquareText} label="Menções monitoradas" value={data.kpis.mentions.toLocaleString("pt-BR")} note={api.demoMode ? "Amostra demonstrativa" : `Capturadas nos últimos ${days} dias`} />
        <KpiCard icon={Target} label="Reclamações relevantes" value={data.kpis.relevantMentions.toLocaleString("pt-BR")} note={`${relevantPercentage}% das menções`} tone="aqua" />
        <KpiCard icon={ShieldAlert} label="Casos críticos abertos" value={String(data.kpis.criticalOpen)} note="P1 e P2 criados no período" tone="red" />
        <KpiCard icon={Clock3} label="Tempo médio de resposta" value={data.kpis.averageResponseMinutes == null ? "—" : `${data.kpis.averageResponseMinutes} min`} note={data.kpis.averageResponseMinutes == null ? "Sem respostas registradas" : "Casos com primeira resposta registrada"} tone="purple" />
        <KpiCard icon={Gauge} label="Alertas por concentração" value={String(data.kpis.pressureAlerts)} note={`${data.kpis.activeClusters} agrupamentos ativos`} tone="red" />
      </section>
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
      <section className="pressure-dashboard-grid">
        <article className="panel pressure-panel">
          <div className="panel-heading"><div><h2>Pressão de reclamações</h2><p>Pressão atual por categoria e cidade, considerando todos os canais da localidade.</p></div><span className="policy-version">Indicador atual</span></div>
          <div className="pressure-list">
            {data.pressureClusters.length ? data.pressureClusters.map((cluster) => (
              <div className="pressure-row" key={cluster.id}>
                <span className={`pressure-status pressure-${cluster.pressure_level}`}>{pressureLabels[cluster.pressure_level]}</span>
                <span className="pressure-description"><strong>{cluster.title}</strong><small>{cluster.unique_author_count} autores · {cluster.source_count} fontes · {cluster.velocity_6h.toLocaleString("pt-BR")} por hora</small></span>
                <span className="pressure-volume"><strong>{cluster.mention_count}</strong><small>menções</small></span>
                <span className="pressure-score"><i style={{ width: `${cluster.pressure_score}%` }} /><small>{cluster.pressure_score}/100</small></span>
              </div>
            )) : <div className="pressure-empty">Nenhum agrupamento ativo no período.</div>}
          </div>
        </article>
        <article className="panel municipality-panel">
          <div className="panel-heading"><div><h2>Municípios sob maior pressão</h2><p>Volume comparável por cidade e código IBGE.</p></div></div>
          <div className="municipality-pressure-list">
            {data.municipalities.slice(0, 6).map((municipality, index) => (
              <div key={municipality.ibgeCode ?? municipality.label}>
                <span>{String(index + 1).padStart(2, "0")}</span>
                <span><strong>{municipality.label}</strong><small>{municipality.complaints} reclamações · {municipality.highRisk} de alto risco</small></span>
                <span className={`pressure-status pressure-${municipality.pressureLevel}`}>{pressureLabels[municipality.pressureLevel]}</span>
              </div>
            ))}
          </div>
          {data.municipalities.some((item) => item.activeConnections == null) && <p className="connection-note">Cadastre ligações ativas para habilitar a taxa por 10 mil ligações.</p>}
        </article>
      </section>
      <section className="panel territories-panel">
        <div className="panel-heading"><div><h2>Territórios com maior volume</h2><p>Distribuição consolidada das demandas monitoradas.</p></div><button className="text-button" onClick={() => setShowGeography(value => !value)} aria-expanded={showGeography}>{showGeography ? "Recolher análise geográfica" : "Ver análise geográfica"}</button></div>
        <div className="territory-grid">{data.territories.slice(0, showGeography ? undefined : 8).map((territory, index) => <div key={territory.label}><span className="territory-position">{String(index + 1).padStart(2, "0")}</span><span><strong>{territory.label}</strong><small>{territory.value} menções</small></span><div><i style={{ width: `${(territory.value / Math.max(...data.territories.map((item) => item.value))) * 100}%` }} /></div></div>)}</div>
      </section>
      {showGeography && <section className="panel bi-geography"><div className="panel-heading"><div><h2>Todos os municípios do recorte</h2><p>Registros sem município confirmado permanecem identificados como tal.</p></div></div><div className="bi-table-scroll"><table><thead><tr><th>Município</th><th>Menções</th><th>Reclamações</th><th>Alto risco</th><th>Por 10 mil ligações</th></tr></thead><tbody>{data.municipalities.map(row => <tr key={row.ibgeCode ?? row.label}><td>{row.label}</td><td>{row.mentions}</td><td>{row.complaints}</td><td>{row.highRisk}</td><td>{row.complaintsPer10kConnections ?? 'Sem base cadastrada'}</td></tr>)}</tbody></table></div></section>}
      <details className="bi-methodology"><summary>Como interpretar os indicadores</summary><p>Menções são contabilizadas pela data de captura. Casos, pela data de criação. Com filtros, entram apenas casos ligados a menções correspondentes no período. Descartes e casos fundidos ficam fora dos indicadores.</p><p>A pressão representa a situação atual da categoria e localidade, considerando todos os canais, mesmo quando o painel é filtrado. A classificação segue as regras já cadastradas; pendências podem alterar os números após o processamento.</p><p>O painel consulta dados armazenados e não inicia coletas nem chamadas de IA. Falhas de fontes podem reduzir a cobertura. Ausência de captura não significa ausência de ocorrências.</p></details>
    </div>
  );
}
