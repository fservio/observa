import {expect,it} from 'vitest';
import {dashboardReport} from './dashboard-report';
import {demoDashboard} from './demo-data';
import {reportCsv} from './reports';

it('exports the displayed snapshot and filters including unknown response metrics',()=>{
  const data={...demoDashboard,filters:{channel:'instagram',territory:'Sul'},kpis:{...demoDashboard.kpis,mentions:2,averageResponseMinutes:null,slaPercentage:null}};
  const report=dashboardReport(data,'Empresa A');
  expect(report.generatedAt).toBe(data.generatedAt);
  expect(report.sections[0].rows[0]).toEqual(['Menções monitoradas',2]);
  expect(report.sections[0].rows[4][1]).toBeNull();
  const csv=reportCsv(report);expect(csv).toContain('canal instagram; território Sul');expect(csv).toContain('Sem dados');
});
