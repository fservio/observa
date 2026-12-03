import type {Transcript} from "./engine";
const terms={abastecimento:["falta de agua","sem agua","torneira seca","desabastecimento","baixa pressao"],
faturamento:["conta de agua","cobranca indevida","tarifa de agua"],esgoto:["esgoto a ceu aberto","extravasamento de esgoto"],
qualidade:["agua turva","agua com odor","qualidade da agua"],obras:["obra de saneamento","vazamento de agua"]} as const;
const norm=(s:string)=>s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
export function topicHints(t:Pick<Transcript,"text"|"recordingId"|"startSample"|"endSample">){
 const normalized=" "+norm(t.text)+" ";
 return Object.entries(terms).flatMap(([topic,words])=>{
  const hits=words.filter(w=>normalized.includes(" "+w+" "));
  return hits.length?[{topic,hits,recordingId:t.recordingId,startSample:t.startSample,endSample:t.endSample,status:"review_only" as const}]:[];
 });
}
