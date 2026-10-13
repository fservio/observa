import type { Env } from './types';
import { HttpError } from './http';

type Section = { title:string; columns:string[]; rows:Array<Array<string|number|null>> };
const titles = { executive:'Resumo executivo', critical:'Casos críticos e SLA', territory:'Reclamações por território' };
export async function generateReport(env:Env, tenantId:string, daysValue:string|null, kindValue:string|null) {
  const days=Number(daysValue??30); const kind=kindValue??'executive';
  if(![7,30,90,180,365].includes(days)||!Object.hasOwn(titles,kind))throw new HttpError(400,'Selecione um modelo e um período válidos.');
  const generatedAt=new Date().toISOString(); const since=new Date(Date.parse(generatedAt)-days*86400000).toISOString();
  const period="tenant_id=? AND status<>'dismissed' AND datetime(captured_at)>=datetime(?) AND datetime(captured_at)<=datetime(?)";
  const args=[tenantId,since,generatedAt];
  const [tenant,totals,coverage]=await Promise.all([
    env.DB.prepare('SELECT name FROM tenants WHERE id=?').bind(tenantId).first<{name:string}>(),
    env.DB.prepare(`SELECT COUNT(*) mentions, SUM(CASE WHEN relevance_score>=0.6 AND classification_kind='complaint' THEN 1 ELSE 0 END) complaints,
      SUM(CASE WHEN severity IN ('P1','P2') THEN 1 ELSE 0 END) high_risk,
      SUM(CASE WHEN classification_status<>'completed' THEN 1 ELSE 0 END) pending FROM mentions WHERE ${period}`).bind(...args).first<{mentions:number;complaints:number|null;high_risk:number|null;pending:number|null}>(),
    env.DB.prepare("SELECT status,COUNT(*) count FROM sources WHERE tenant_id=? AND deleted_at IS NULL AND provider<>'native' GROUP BY status").bind(tenantId).all<{status:string;count:number}>(),
  ]);
  const sections:Section[]=[];
  const notes=[`Menções contadas pela data de captura; período de ${since} a ${generatedAt}. Registros descartados não entram nos resultados.`,
    'Reclamações relevantes: classificação como reclamação com relevância de pelo menos 60%. Notícias, perguntas e elogios não são somados como reclamações.',
    `${totals?.pending??0} menções do período ainda sem classificação concluída. Indicadores podem mudar após o processamento.`,
    `Situação atual das fontes: ${coverage.results.filter(r=>r.status==='active').reduce((n,r)=>n+r.count,0)} ativas; ${coverage.results.filter(r=>r.status==='error').reduce((n,r)=>n+r.count,0)} com falha. A ausência de registros não comprova ausência de publicações.`,
    'Relatório consolidado automaticamente a partir dos registros do sistema, sem nova análise por IA.'];
  if(kind==='executive'){
    sections.push({title:'Indicadores do período',columns:['Indicador','Quantidade'],rows:[['Menções monitoradas',totals?.mentions??0],['Reclamações relevantes',totals?.complaints??0],['Menções P1/P2',totals?.high_risk??0],['Classificações pendentes',totals?.pending??0]]});
    const [channels,categories,timeline]=await Promise.all([
      env.DB.prepare(`SELECT channel label,COUNT(*) count FROM mentions WHERE ${period} GROUP BY channel ORDER BY count DESC,label`).bind(...args).all<{label:string;count:number}>(),
      env.DB.prepare(`SELECT COALESCE(category,'Não classificado') label,COUNT(*) count FROM mentions WHERE ${period} GROUP BY category ORDER BY count DESC,label`).bind(...args).all<{label:string;count:number}>(),
      env.DB.prepare(`SELECT date(captured_at,'-3 hours') label,COUNT(*) count FROM mentions WHERE ${period} GROUP BY label ORDER BY label`).bind(...args).all<{label:string;count:number}>(),
    ]);
    sections.push(...[{title:'Menções por canal',data:channels},{title:'Menções por tema',data:categories},{title:'Evolução diária (horário de Fortaleza)',data:timeline}].map(s=>({title:s.title,columns:['Grupo','Menções'],rows:s.data.results.map(r=>[r.label,r.count])})));
  }
  if(kind==='executive'||kind==='territory'){
    const cities=await env.DB.prepare(`SELECT COALESCE(territory,'Não informado') territory,COALESCE(municipality,'Não informado') municipality,COUNT(*) mentions,
      SUM(CASE WHEN relevance_score>=0.6 AND classification_kind='complaint' THEN 1 ELSE 0 END) complaints,
      SUM(CASE WHEN severity IN ('P1','P2') THEN 1 ELSE 0 END) high_risk FROM mentions WHERE ${period}
      GROUP BY territory,municipality ORDER BY complaints DESC,mentions DESC,territory,municipality`).bind(...args).all<{territory:string;municipality:string;mentions:number;complaints:number;high_risk:number}>();
    sections.push({title:'Distribuição por território e município',columns:['Território','Município','Menções','Reclamações','P1/P2'],rows:cities.results.map(r=>[r.territory,r.municipality,r.mentions,r.complaints,r.high_risk])});
  }
  if(kind==='executive'||kind==='critical'){
    const casePeriod="tenant_id=? AND status<>'dismissed' AND merged_into IS NULL AND datetime(created_at)>=datetime(?) AND datetime(created_at)<=datetime(?)";
    const stats=await env.DB.prepare(`SELECT COUNT(*) count,
      SUM(CASE WHEN status<>'resolved' AND severity IN ('P1','P2') THEN 1 ELSE 0 END) critical_open,
      SUM(CASE WHEN status<>'resolved' AND first_response_at IS NULL AND datetime(sla_due_at)<datetime(?) THEN 1 ELSE 0 END) overdue,
      AVG(CASE WHEN first_response_at IS NOT NULL THEN (julianday(first_response_at)-julianday(created_at))*1440 END) response_minutes,
      AVG(CASE WHEN first_response_at IS NOT NULL AND sla_due_at IS NOT NULL THEN CASE WHEN datetime(first_response_at)<=datetime(sla_due_at) THEN 100.0 ELSE 0.0 END END) sla
      FROM cases WHERE ${casePeriod}${kind==='critical'?" AND severity IN ('P1','P2')":''}`).bind(generatedAt,...args).first<{count:number;critical_open:number|null;overdue:number|null;response_minutes:number|null;sla:number|null}>();
    sections.push({title:kind==='critical'?'Indicadores dos casos P1/P2 criados no período':'Casos criados no período',columns:['Indicador','Valor'],rows:[['Casos',stats?.count??0],['P1/P2 abertos',stats?.critical_open??0],['Sem primeira resposta e com prazo vencido',stats?.overdue??0],['Tempo médio até a primeira resposta (min)',stats?.response_minutes==null?null:Math.round(stats.response_minutes)],['Primeiras respostas dentro do SLA (%)',stats?.sla==null?null:Math.round(stats.sla)]]});
    notes.push('Casos são selecionados pela data de criação. SLA mede a primeira resposta registrada; valores sem dados aparecem como "Sem dados". Casos mesclados e descartados são excluídos.');
    if(kind==='critical'){
      const cases=await env.DB.prepare(`SELECT title,municipality,severity,status,sla_due_at,first_response_at FROM cases WHERE ${casePeriod} AND severity IN ('P1','P2') ORDER BY severity,created_at DESC LIMIT 1001`).bind(...args).all<{title:string;municipality:string|null;severity:string;status:string;sla_due_at:string|null;first_response_at:string|null}>();
      if(cases.results.length>1000)throw new HttpError(422,'Mais de 1.000 casos no período. Selecione um período menor para exportar todos os casos.');
      const labels:Record<string,string>={open:'Aberto',monitoring:'Em acompanhamento',awaiting_information:'Aguardando informações',responded:'Respondido',resolved:'Resolvido'};
      const date=(v:string|null)=>v?new Date(v.includes('T')?v:v.replace(' ','T')+'Z').toLocaleString('pt-BR',{timeZone:'America/Fortaleza'}):null;
      sections.push({title:'Detalhamento dos casos críticos',columns:['Caso','Município','Gravidade','Situação','Prazo de resposta','Primeira resposta'],rows:cases.results.map(c=>[c.title,c.municipality,c.severity,labels[c.status]??c.status,date(c.sla_due_at),date(c.first_response_at)])});
    }
  }
  return {title:titles[kind as keyof typeof titles],kind,tenantName:tenant?.name??'Monitoramento',periodDays:days,since,generatedAt,notes,sections};
}
