import { cosine, type Space } from "./engine";
import { hasWeakPublicationTitle, parseTime, tokens,type Signal } from "../nexus/engine";

export const localSpace:Space={model:"observa-char-trigrams",revision:"1",dimensions:512};
const normalize=(value:string)=>value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]+/gu," ").trim();
export function localVector(value:string) {
  const vector=Array<number>(localSpace.dimensions).fill(0);
  const normalized=normalize(value).slice(0,2500);
  if (!normalized) return null;
  const padded=" "+normalized+" ";
  for (let i=0;i+2<padded.length;i++) {
    const key=Math.imul(padded.charCodeAt(i),73856093) ^ Math.imul(padded.charCodeAt(i+1),19349663) ^
      Math.imul(padded.charCodeAt(i+2),83492791);
    vector[(key>>>0)%vector.length]+=1;
  }
  return vector.map(n=>Math.log1p(n));
}

export function nexusSuggestions(tenant:string,signals:readonly Signal[]) {
  if (signals.length>120 || signals.some(row=>row.tenantId!==tenant)) throw new Error("invalid_semantic_nexus_scope");
  const items=signals.flatMap(row=>{
    const time=parseTime(row.publishedAt);
    const normalized=normalize(row.title+" "+row.text);
    if (hasWeakPublicationTitle(row.title, row.url) || !row.municipalityCode || !/^22\d{5}$/u.test(row.municipalityCode) || !row.categoryCode ||
        !Number.isFinite(time) || normalized.length<40) return [];
    const headline = [...tokens(row.title)].filter(word => /\p{L}/u.test(word));
    const vector=localVector(normalized);
    return vector ? [{row,time,vector,headline,negative:/\b(?:sem|nao|nunca|normalizad[oa])\b/u.test(normalized)}] : [];
  });
  const suggestions=[];
  for (let i=0;i<items.length;i++) for (let j=i+1;j<items.length;j++) {
    const a=items[i],b=items[j];
    if (a.row.municipalityCode!==b.row.municipalityCode || a.row.categoryCode!==b.row.categoryCode ||
       a.negative!==b.negative || Math.abs(a.time-b.time)>48*3600000) continue;
    if (a.headline.filter(word => b.headline.includes(word)).length < 2) continue;
    const score=cosine(a.vector,b.vector,localSpace);
    if (score>=.83) suggestions.push({from:a.row.id,to:b.row.id,score});
  }
  suggestions.sort((a,b)=>b.score-a.score||a.from.localeCompare(b.from)||a.to.localeCompare(b.to));
  return {method:"local-character-trigrams-v1" as const,complete:suggestions.length<=20 && items.length===signals.length,
    suggestions:suggestions.slice(0,20).map(({from,to})=>({from,to,requiresReview:true as const}))};
}
