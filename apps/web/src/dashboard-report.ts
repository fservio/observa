import type { DashboardData } from './types';
import type { ReportData } from './reports';

// Export the exact loaded snapshot: no second analytics request or AI invocation.
export function dashboardReport(data: DashboardData, tenantName: string): ReportData {
  const filters = data.filters ?? {};
  const series = (title: string, rows: Array<{label:string;value:number}>) => ({title, columns: ['Distribuição', 'Quantidade'], rows: rows.map(r => [r.label, r.value])});
  return {
    title: 'Dashboard de BI executivo', kind: 'executive', tenantName,
    periodDays: data.periodDays, since: data.since ?? new Date(Date.parse(data.generatedAt) - data.periodDays * 86400000).toISOString(), generatedAt: data.generatedAt,
    notes: [
      `Filtros: canal ${filters.channel || 'todos'}; território ${filters.territory || 'todos'}; tema ${filters.category || 'todos'}.`,
      'Menções por data de captura; casos por data de criação. Descartes e casos fundidos são excluídos. Com filtros, contam os casos ligados a menções correspondentes no período.',
      'Pressão é o indicador atual da localidade e categoria, calculado pela norma existente com todos os canais. Não representa o acumulado do período selecionado.',
      'Os gráficos representam os conteúdos capturados. Ausência de registros não comprova ausência de ocorrências.',
      `Classificações pendentes ou com falha no recorte: ${data.quality?.pendingClassifications ?? 'não informado'}.`,
    ],
    sections: [
      { title: 'Indicadores', columns: ['Indicador', 'Valor'], rows: [
        ['Menções monitoradas', data.kpis.mentions], ['Reclamações relevantes', data.kpis.relevantMentions],
        ['Menções de alto risco', data.kpis.highRiskMentions], ['Casos críticos abertos', data.kpis.criticalOpen],
        ['Tempo médio de primeira resposta (min)', data.kpis.averageResponseMinutes], ['Respostas dentro do SLA (%)', data.kpis.slaPercentage],
        ['Agrupamentos ativos', data.kpis.activeClusters], ['Alertas de pressão atuais', data.kpis.pressureAlerts],
      ] },
      series('Canais', data.channels), series('Temas', data.categories), series('Gravidade dos casos', data.severities), series('Territórios', data.territories),
      { title: 'Evolução diária — Fortaleza', columns: ['Dia', 'Menções', 'Alto risco'], rows: data.timeline.map(r => [r.date, r.mentions, r.critical]) },
      { title: 'Municípios', columns: ['Município', 'Menções', 'Reclamações', 'Alto risco'], rows: data.municipalities.map(r => [r.label, r.mentions, r.complaints, r.highRisk]) },
    ],
  };
}
