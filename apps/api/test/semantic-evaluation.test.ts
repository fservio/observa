import { expect,it } from "vitest";
import { rank as memoryRank,type Candidate as MemoryCandidate } from "../src/memory/engine";
import { cosine,hybrid,type Candidate } from "../src/semantic/engine";
import { localSpace,localVector,nexusSuggestions } from "../src/semantic/relations";

const topics=[
  ["torneira seca","falta de água","desabastecimento","não chegou água na caixa"],
  ["cobrança em duplicidade","conta de água dobrada","tarifa lançada duas vezes","veio duas faturas pro mesmo mês"],
  ["rede de esgoto extravasou","esgoto a céu aberto","vazamento de dejetos","a rua encheu de água suja"],
  ["pressão baixa no cavalete","baixa pressão na rede","torneira com pouca força","só sai um fio d'água"],
  ["água turva com sedimentos","água barrenta","mudança na cor da água","água parece caldo de barro"],
  ["recomposição do pavimento","buraco depois da obra","asfalto danificado pela intervenção","abriram a rua e deixaram o buraco"],
  ["vazamento na adutora","estouro de tubulação","rompimento da rede","cano estourado jorrando na pista"],
  ["rodízio de abastecimento","escala de fornecimento","horário reduzido da distribuição","água agora só vem de madrugada"],
  ["mau cheiro na água","odor fora do padrão","água com cheiro forte","água tá fedendo na torneira"],
  ["ligação de esgoto solicitada","pedido de conexão sanitária","solicitação de ligação","pediram pra puxar o esgoto da casa"],
  ["leitura incorreta do hidrômetro","medição errada do consumo","divergência no medidor","relógio da água marcou consumo errado"],
  ["caminhão-pipa a caminho","abastecimento emergencial","distribuição de água por carro-pipa","a comunidade espera o pipa"],
] as const;
const areas=[
  ["Teresina","2211001","bairro Primavera"],["Parnaíba","2207702","bairro Piauí"],["Picos","2208007","bairro Junco"],
  ["Floriano","2203909","bairro Irapuá"],["Piripiri","2208403","bairro Floresta"],["Oeiras","2207009","bairro Jureminha"],
] as const;
const ctx={tenantId:"benchmark",actorId:"synthetic-review"};
const now=Date.parse("2026-12-02T17:00:00Z");
const cases=topics.flatMap(([label,alternate,professional,regional],topic)=>[0,1].map(period=>{
  const [city,code,bairro]=areas[(topic+period*3)%areas.length];
  const day=period===0?"14 novembro":"27 novembro";
  const id="event-"+topic+"-"+period;
  const hour=period===0?"2026-11-14T10:00:00Z":"2026-11-27T10:00:00Z";
  const primary=`${label} em ${city} no ${bairro}, ${day}. A equipe registrou a ocorrência e iniciou a verificação da rede.`;
  const republished=`${primary} Nota reproduzida por outro veículo a partir da comunicação original.`;
  return {city,code,bairro,day,id,hour,topic,label,alternate,professional,regional,primary,republished};
}));
const entities=cases.flatMap(c=>[
  {id:c.id,text:c.primary,title:"Boletim de "+c.city},
  {id:c.id+"-rep",text:c.republished,title:"Republicação em "+c.city},
  {id:c.id+"-denial",text:`Em ${c.city} no ${c.bairro}, ${c.day}, a equipe negou ${c.label} após inspeção do equipamento.`,title:"Nota de verificação"},
  {id:c.id+"-earlier",text:`Alerta arquivado em 05 outubro: ${c.label} no ${c.bairro} de ${c.city}. A ocorrência encerrou no mesmo dia.`,title:"Registro histórico"},
]);
const candidates:Candidate[]=entities.map(row=>({id:row.id,...ctx,version:"v1",text:row.text,kind:"institutional_reference",state:"approved",
  validFrom:now-1,validUntil:null,egress:false,vector:{space:localSpace,values:localVector(row.text)!}}));
const lexicalCorpus:MemoryCandidate[]=candidates.map((item,i)=>({...item,documentId:item.id,versionId:"v1",chunkId:item.id,
  title:entities[i].title,locator:"Trecho 1",egress:0}));

function labels(query:string,c:typeof cases[number],negative=false,archives=false,outOfDomain=false) {
  const grades:Record<string,number> = outOfDomain ? {} : negative ? {[c.id+"-denial"]:3} : archives ?
    {[c.id+"-earlier"]:3} : {[c.id]:3,[c.id+"-rep"]:2};
  return {query,grades};
}
const queries=cases.flatMap(c=>[
  labels(`${c.label} ${c.city} ${c.day}`,c),
  labels(`${c.alternate} ${c.city} ${c.day}`,c),
  labels(`${c.regional} ${c.bairro} ${c.city} ${c.day}`,c),
  labels(`${c.professional} ${c.city} ${c.day}`,c),
  labels(`equipe desmentiu ${c.label} em ${c.city} ${c.day}`,c,true),
  labels(`alerta arquivado 05 outubro ${c.label} ${c.city}`,c,false,true),
  labels(`republicação ${c.label} ${c.city} ${c.day}`,c),
  labels(`houve ${c.alternate} no ${c.bairro} dia ${c.day}`,c),
  labels(`patrimônio arqueológico siderurgia ${c.city}`,c,false,false,true),
  labels(`incisivo odontológico importação ${c.city} ${c.day}`,c,false,false,true),
]);

function stats(found:string[],grade:Record<string,number>) {
  const gold=Object.values(grade).sort((a,b)=>b-a);
  const relevances=found.map(id=>grade[id]??0);
  const dcg=(values:number[])=>values.reduce((acc,n,i)=>acc+(2**n-1)/Math.log2(i+2),0);
  const first=relevances.findIndex(n=>n>0);
  return { recall: gold.length ? relevances.filter(n=>n>0).length/gold.length : 0,
    mrr:first<0?0:1/(first+1),ndcg:gold.length?dcg(relevances)/dcg(gold):0,
    tp:relevances.filter(n=>n>0).length, fp:relevances.filter(n=>n===0).length };
}

it("measures 240 labeled queries and 96 association pairs without an external provider",()=>{
  const measures:Record<string,ReturnType<typeof stats>[]>={lexical:[],vectorial:[],hybrid:[]};
  const times:Record<string,number[]>={lexical:[],vectorial:[],hybrid:[]};
  function evaluate(which:keyof typeof measures,query:typeof queries[number],get:()=>string[]){
    const start=performance.now(), rows=get();
    times[which].push(performance.now()-start);
    measures[which].push(stats(rows,query.grades));
  }
  for(const query of queries){
    evaluate("lexical",query,()=>memoryRank(ctx,query.query,lexicalCorpus,"local",now).map(row=>row.chunkId));
    evaluate("vectorial",query,()=>{
      const target=localVector(query.query)!;
      return candidates.map(row=>({id:row.id,score:cosine(target,row.vector!.values,localSpace)}))
        .filter(row=>row.score>=.55).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,8).map(row=>row.id);
    });
    evaluate("hybrid",query,()=>hybrid(ctx,query.query,localVector(query.query)!,localSpace,candidates,"local",now,{complete:true})
      .results.map(row=>row.candidate.id));
  }
  const totalPositive=queries.filter(q=>Object.keys(q.grades).length>0).length;
  const byMethod=Object.fromEntries(Object.entries(measures).map(([method,m])=>{
    const total=(key:keyof ReturnType<typeof stats>)=>m.reduce((sum,item)=>sum+item[key],0);
    const ordered=times[method].sort((a,b)=>a-b);
    return [method,{recall8:total("recall")/totalPositive,mrr8:total("mrr")/totalPositive,
      ndcg8:total("ndcg")/totalPositive,p95Ms:ordered[Math.ceil(ordered.length*.95)-1],
      falsePositives:total("fp"), precision:total("tp")/(total("tp")+total("fp")),
      unsupportedQueriesWithResults:queries.filter((q,i)=>!Object.keys(q.grades).length && m[i].fp>0).length}];
  }));
  let tp=0,fp=0,fn=0;
  for(const c of cases){
    const original={id:"a",tenantId:ctx.tenantId,title:c.label,text:c.primary,municipalityCode:c.code,
      categoryCode:"topic-"+c.topic,publishedAt:c.hour,sourceId:"original"};
    const pairs=[
      {truth:true,other:{...original,text:c.republished}},
      {truth:false,other:{...original,municipalityCode:c.code==="2211001"?"2207702":"2211001"}},
      {truth:false,other:{...original,publishedAt:"2026-11-05T09:00:00Z"}},
      {truth:false,other:{...original,text:"Não houve ocorrência. "+c.primary}},
    ];
    for(const p of pairs){
      const hit=nexusSuggestions(ctx.tenantId,[original,{...p.other,id:"b",sourceId:"portal"}]).suggestions.length>0;
      if (hit && p.truth) tp++;
      if (hit && !p.truth) fp++;
      if (!hit && p.truth) fn++;
    }
  }
  expect(queries).toHaveLength(240);
  expect(candidates).toHaveLength(96);
  expect(fp).toBe(0);
  console.info("semantic-eval",JSON.stringify({queries:queries.length,withGold:totalPositive,corpus:candidates.length,
    model:"local-character-trigrams-v1",threshold:.55,providersCalled:0,externalCostUsd:0,byMethod,
    associations:{pairs:96,tp,fp,fn,precision:tp/(tp+fp)}}));
});
