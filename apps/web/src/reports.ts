export type ReportKind = 'executive' | 'critical' | 'territory';
export interface ReportData {
 title:string; kind:ReportKind; tenantName:string; periodDays:number; since:string; generatedAt:string;
 notes:string[]; sections:Array<{title:string; columns:string[]; rows:Array<Array<string|number|null>>}>;
}
export const reportModels:Record<ReportKind,{title:string;description:string}>={
 executive:{title:'Resumo executivo',description:'Volume de menções, temas, municípios, evolução diária e indicadores de atendimento.'},
 critical:{title:'Casos críticos e SLA',description:'Casos P1 e P2 criados no período, situação, prazos e primeiras respostas registradas.'},
 territory:{title:'Reclamações por território',description:'Todas as localidades com registros no período, distinguindo menções de reclamações relevantes.'},
};
const display=(v:string|number|null)=>v==null?'Sem dados':String(v);
export function reportCsv(report:ReportData):string {
 const cell=(v:string|number|null)=>{let s=display(v);if(typeof v==='string'&&/^[\s\u0000-\u001f]*[=+@-]/u.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
 const rows:Array<Array<string|number|null>>=[[report.title],[report.tenantName],['Início',report.since],['Gerado em',report.generatedAt],[]];
 for(const section of report.sections)rows.push([section.title],section.columns,...(section.rows.length?section.rows:[['Sem registros no período']]),[]);
 rows.push(['Critérios de leitura'],...report.notes.map(n=>[n]));
 return '\uFEFF'+rows.map(r=>r.map(cell).join(';')).join('\r\n');
}
export async function reportPdf(report:ReportData):Promise<Uint8Array> {
 const {PDFDocument,StandardFonts,rgb}=await import('pdf-lib');
 const doc=await PDFDocument.create();const font=await doc.embedFont(StandardFonts.Helvetica);const bold=await doc.embedFont(StandardFonts.HelveticaBold);
 const safe=(v:string)=>Array.from(v.replace(/[\r\n\t]+/gu,' ').replace(/[–—‑]/gu,'-')).map(c=>{try{font.encodeText(c);return c;}catch{return '?';}}).join('');
 const wrap=(value:string,width:number,size=10,strong=false)=>{
  const face=strong?bold:font;const lines:string[]=[];let line='';
  for(const word of safe(value).split(/\s+/u)){
   const candidate=line?line+' '+word:word;if(face.widthOfTextAtSize(candidate,size)<=width){line=candidate;continue;}
   if(line)lines.push(line);line='';
   for(const c of word){if(face.widthOfTextAtSize(line+c,size)>width&&line){lines.push(line);line='';}line+=c;}
  }if(line)lines.push(line);return lines.length?lines:[''];
 };
 const w=report.kind==='critical'?842:595;const h=report.kind==='critical'?595:842;const margin=40;const width=w-margin*2;
 let page=doc.addPage([w,h]);let y=h-108;
 const date=(s:string)=>new Date(s).toLocaleString('pt-BR',{timeZone:'America/Fortaleza'});
 function heading(){page.drawRectangle({x:0,y:h-84,width:w,height:84,color:rgb(.14,.24,.55)});page.drawText(safe(report.title),{x:margin,y:h-35,size:19,font:bold,color:rgb(1,1,1)});page.drawText(safe(report.tenantName).slice(0,85),{x:margin,y:h-56,size:10,font,color:rgb(1,1,1)});page.drawText(`Últimos ${report.periodDays} dias | Gerado em ${date(report.generatedAt)}`,{x:margin,y:h-72,size:9,font,color:rgb(.83,.91,.99)});}
 function next(){page=doc.addPage([w,h]);y=h-108;heading();}
 function text(value:string,size=10,strong=false){for(const line of wrap(value,width,size,strong)){if(y<55)next();page.drawText(line,{x:margin,y,size,font:strong?bold:font,color:rgb(.16,.2,.3)});y-=size+5;}}
 heading();text(`Período: ${date(report.since)} a ${date(report.generatedAt)}. Horário de Fortaleza.`,9);y-=10;
 for(const section of report.sections){
  if(y<130)next();text(section.title,13,true);y-=5;
  const n=section.columns.length;const weights=n===2?[.73,.27]:n===5?[.26,.29,.14,.19,.12]:n===6?[.27,.16,.09,.14,.17,.17]:Array.from({length:n},()=>1/n);const widths=weights.map(v=>v*width);
  const header=()=>{const lines=section.columns.map((v,i)=>wrap(v,widths[i]-12,9,true));const height=Math.max(...lines.map(l=>l.length))*13+14;page.drawRectangle({x:margin,y:y-height+10,width,height,color:rgb(.9,.94,.97)});let x=margin;lines.forEach((ls,i)=>{ls.forEach((line,j)=>page.drawText(line,{x:x+6,y:y-4-j*13,size:9,font:bold,color:rgb(.14,.24,.4)}));x+=widths[i];});y-=height;};
  header();
  if(!section.rows.length){text('Sem registros no período.',10);y-=10;continue;}
  for(const row of section.rows){const lines=section.columns.map((_,i)=>wrap(display(row[i]??null),widths[i]-12,9));const count=Math.max(...lines.map(l=>l.length));
   if(count*13+12>y-55&&count*13+12<h-180){next();text(section.title+' (continuação)',12,true);y-=5;header();}
   for(let j=0;j<count;j++){if(y<60){next();text(section.title+' (continuação)',12,true);y-=5;header();}let x=margin;for(let i=0;i<n;i++){if(lines[i][j])page.drawText(lines[i][j],{x:x+6,y,size:9,font,color:rgb(.16,.2,.3)});x+=widths[i];}y-=13;}
   y-=6;page.drawLine({start:{x:margin,y:y+2},end:{x:w-margin,y:y+2},thickness:.4,color:rgb(.86,.9,.94)});y-=6;
  }y-=16;
 }
 if(y<140)next();text('Critérios de leitura',13,true);for(const note of report.notes){text(note,9);y-=6;}
 const pages=doc.getPages();pages.forEach((p,i)=>{p.drawText('Monitoramento | '+(i+1)+' / '+pages.length,{x:margin,y:25,size:8,font,color:rgb(.4,.45,.53)});});
 doc.setTitle(report.title);doc.setAuthor(report.tenantName);doc.setCreationDate(new Date(report.generatedAt));return doc.save();
}
export async function downloadReport(report:ReportData,format:'pdf'|'csv') {
 const content=format==='pdf'?new Uint8Array(await reportPdf(report)).buffer:reportCsv(report);
 const blob=new Blob([content],{type:format==='pdf'?'application/pdf':'text/csv;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');
 a.href=url;a.download=`relatorio-${report.kind}-${report.periodDays}dias-${report.generatedAt.slice(0,10)}.${format}`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
