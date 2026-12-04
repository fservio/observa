import { robotsAllows } from "../radar/private-rss";
import { parseDocument, DomUtils } from 'htmlparser2';
import type { CollectionResult, CollectionSource, Env, MonitoringTerm } from '../types';
import { matchMonitoringTerms, parseConfig, sha256, decodeXml, normalizeText } from './common';
import { publicResultUrl } from './scrapfly-search';

import { extractPortalArticle, articleHtmlText, ARTICLE_EXTRACTOR_VERSION, type PortalArticle } from './article-extraction';
export { extractPortalArticle } from './article-extraction';
type Candidate = PortalArticle;
const clean = (s:string) => s.replace(/\s+/gu,' ').trim();
const family = (u:string) => new URL(u).hostname.replace(/^www\./u,'');
export function searchableArticleUrl(value:string):boolean {
  const safe=publicResultUrl(value);if(!safe)return false;
  const path=new URL(safe).pathname;
  return path!=='/'&&!/\.(?:pdf|docx?|xlsx?|zip|jpg|jpeg|png|gif|webp|mp4|xml)$/iu.test(path)
    && !/^\/(?:comunicados?|licitacoes|licitacao|noticias|saneamento|busca|search)\/?$/iu.test(path)
    && !/\/(?:tag|tags|category|categoria|author|autor|wp-admin|wp-json)(?:\/|$)/iu.test(path);
}
export function hasPiauiEvidence(text:string, municipalities:string[]) {
  const normalized=normalizeText(text);
  if(/\b(piaui|piauienses?|teresina)\b/u.test(normalized)) return true;
  if(!/\bpi\b/u.test(normalized)) return false;
  const words=' '+normalized.replace(/[^a-z0-9]+/gu,' ')+' ';
  return municipalities.some(city=>words.includes(' '+normalizeText(city).replace(/[^a-z0-9]+/gu,' ')+' '));
}
export function portalUrl(value:string, base:string):string|null {
  try { const url=publicResultUrl(new URL(value,base).href);return url && family(url)===family(base) ? url : null; } catch { return null; }
}
const elements = (html:string) => DomUtils.findAll(()=>true,parseDocument(html).children);
function text(node:any):string {
  if(node.type==='text')return node.data??'';
  if(/^(script|style|nav|aside|footer|form|button)$/u.test(node.name??'') || /(?:^|\s)(related|sidebar|advert|share|comments|newsletter|recomendad|relacionad)/iu.test(node.attribs?.class??''))return '';
  return (node.children??[]).map(text).join(' ');
}
const htmlText=articleHtmlText;
export function discoverPortalLinks(html:string,base:string,includeWidgets=false):Candidate[] {
  const out=new Map<string,Candidate>();
  for(const el of elements(html)){
    if(el.name!=='a'||!el.attribs.href)continue;
    let excluded=false;for(let parent:any=el.parent;parent;parent=parent.parent){if(/^(aside|nav|footer)$/u.test(parent.name??'')||/(?:^|\s)(sidebar|related|advert)/iu.test(parent.attribs?.class??'')){excluded=true;break;}}if(excluded&&!includeWidgets)continue;
    const url=portalUrl(el.attribs.href,base);const title=clean(text(el));
    if(!url||title.length<30||title.length>600)continue;
    const path=new URL(url).pathname;
    if(path==='/'||/\.(?:jpg|jpeg|png|gif|webp|pdf|xml|css|js|mp4)$/iu.test(path)||/\/(?:tag|tags|category|categoria|author|autor|wp-admin|wp-json|busca|search|contato)(?:\/|$)/iu.test(path))continue;
    if(!out.has(url))out.set(url,{url,title});
  }
  return [...out.values()].slice(0,150);
}
export function feedCandidates(xml:string,base:string):Candidate[]{
  const nodes=DomUtils.findAll(e=>['item','entry'].includes(e.name),parseDocument(xml,{xmlMode:true}).children);
  return nodes.slice(0,100).flatMap(node=>{
    const children=DomUtils.findAll(()=>true,node.children);
    const link=children.find(e=>e.name==='link'&&(!e.attribs.rel||e.attribs.rel==='alternate'));
    const raw=link?.attribs.href||(link?DomUtils.textContent(link):'');
    const url=portalUrl(decodeXml(raw),base);const title=clean(DomUtils.textContent(children.find(e=>e.name==='title')??node));
    return url?[{url,title:title.slice(0,500)}]:[];
  });
}
export function sitemapLinks(xml:string,base:string):string[]{
  return [...xml.matchAll(/<loc(?:\s[^>]*)?>([\s\S]*?)<\/loc>/giu)].map(m=>portalUrl(decodeXml(m[1]),base)).filter((u):u is string=>Boolean(u)).slice(0,1000);
}
export function recentSitemapLinks(xml:string,base:string,since:number):string[]{
  const entries=DomUtils.findAll(e=>e.name==='url',parseDocument(xml,{xmlMode:true}).children);
  return entries.map(e=>{const nodes=DomUtils.findAll(()=>true,e.children);const loc=nodes.find(n=>n.name==='loc');const mod=nodes.find(n=>n.name==='lastmod');return {url:loc?portalUrl(DomUtils.textContent(loc),base):null,date:mod?Date.parse(DomUtils.textContent(mod)):NaN};})
    .filter(e=>e.url&&(!Number.isFinite(e.date)||e.date>=since)).sort((a,b)=>(Number.isFinite(b.date)?b.date:0)-(Number.isFinite(a.date)?a.date:0)).slice(0,100).map(e=>e.url!);
}
export async function collectDirectWeb(env:Env,source:CollectionSource,allTerms:MonitoringTerm[],runId:string,managed=false):Promise<CollectionResult>{
  const config=parseConfig(source.config_json);
  const searchMode=source.provider==='openai'&&config.mode==='openai_articles';
  const validated=searchMode?'https://www.pi.gov.br/':source.base_url?publicResultUrl(source.base_url):null;
  if(!validated)throw new Error('Endereço público do portal inválido.');
  const base:string=validated;
  const terms=allTerms.filter(t=>t.status!=='paused'&&(()=>{try{return JSON.parse(t.channels_json).some((c:string)=>['web','all'].includes(c));}catch{return false;}})());
  if(!terms.some(t=>t.action==='include'&&t.term.trim()))throw new Error('Cadastre termos de inclusão para sites antes de coletar.');
  const municipalityNames=searchMode?(await env.DB.prepare('SELECT name FROM municipalities').all<{name:string}>()).results.map(row=>row.name):[];
  const token=crypto.randomUUID();
  const state=await env.DB.prepare(`INSERT INTO web_collection_state(source_id,tenant_id,token,lease_until) VALUES(?,?,?,datetime('now','+10 minutes'))
    ON CONFLICT(source_id) DO UPDATE SET token=excluded.token,lease_until=excluded.lease_until WHERE web_collection_state.tenant_id=excluded.tenant_id AND (web_collection_state.token IS NULL OR datetime(web_collection_state.lease_until)<CURRENT_TIMESTAMP) RETURNING sitemap_cursor`)
    .bind(source.id,source.tenant_id,token).first<{sitemap_cursor:number}>();
  if(!state)throw new Error('Já existe uma leitura em andamento para este portal.');
  let requests=0,extracted=0,filtered=0,failed=0;const warnings:string[]=[];const items:CollectionResult['items']=[];
  const fingerprint=await sha256(JSON.stringify(['direct-web-v'+ARTICLE_EXTRACTOR_VERSION,terms.map(t=>[t.term,t.action]).sort()]));
  const days=typeof config.days==='number'&&Number.isFinite(config.days)?Math.max(1,Math.min(90,config.days)):14;
  const since=Date.now()-days*86400000;
  const piauiApi=config.publicApi==='piaui_noticias'&&family(base)==='piauinoticias.com';
  const candidates=new Map<string,Candidate>();
  const add=(c:Candidate)=>{if(c.url!==base&&!candidates.has(c.url))candidates.set(c.url,c);};
  const robots = new Map<string, string | null>();
  async function checkRobots(url: URL) {
    if (url.protocol !== "https:") throw new Error("Coleta gerenciada exige HTTPS.");
    if (!robots.has(url.origin)) {
      const response = await fetch(new URL("/robots.txt",url.origin), {
        redirect:"manual",signal:AbortSignal.timeout(5000),headers:{"User-Agent":"ObservaRadar/1.0"},
      });
      let policy: string | null = null;
      if (response.status === 404 || response.status === 410) policy = "";
      else if (response.ok && response.body) {
        const reader = response.body.getReader(), decoder = new TextDecoder();
        let value = "", length = 0;
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) { policy = value + decoder.decode(); break; }
            length += chunk.value.length;
            if (length > 32000) break;
            value += decoder.decode(chunk.value,{stream:true});
          }
        } finally { await reader.cancel(); }
      } else { await response.body?.cancel(); }
      robots.set(url.origin,policy);
    }
    const policy = robots.get(url.origin);
    if (policy == null || !robotsAllows(policy,url.pathname+url.search)) throw new Error("Leitura sem autorização pelo robots.txt.");
  }
  async function read(value:string):Promise<string>{
    let current=searchMode?publicResultUrl(value):portalUrl(value,base);if(!current)throw new Error('Link público inválido ou fora do domínio do portal.');
    const originalFamily=family(current);
    for(let redirect=0;redirect<4;redirect++){
      if(requests>=16)throw new Error('Limite de 16 requisições atingido.');requests++;
      const start=Date.now();let status=0;
      try{
        const init:RequestInit={redirect:'manual',signal:AbortSignal.timeout(20000),headers:{'User-Agent':managed?'ObservaRadar/1.0':'ObservaMonitor/1.0','Accept':'text/html,application/xml,application/json;q=0.9'}};
        if (managed) await checkRobots(new URL(current));
        const response=!managed&&config.mode==='reader_publico'&&family(base)==='cidadesnanet.com'
          ? await fetch('https://r.jina.ai/'+current,{...init,headers:{'X-Return-Format':'html','X-Timeout':'15','X-Cache-Tolerance':'300'}})
          : await fetch(current,init);status=response.status;
        if(status>=300&&status<400){current=portalUrl(response.headers.get('location')??'',current);await response.body?.cancel();if(!current||family(current)!==originalFamily)throw new Error('Redirecionamento para outro domínio; verificar endereço cadastrado.');continue;}
        if(!response.ok){await response.body?.cancel();throw new Error(`Portal respondeu HTTP ${status}.`);}
        const reader=response.body?.getReader();if(!reader)return '';
        const chunks:Uint8Array[]=[];let length=0;
        try{while(true){const result=await reader.read();if(result.done)break;length+=result.value.length;if(length>2000000)throw new Error('Página excede o limite de 2 MB.');chunks.push(result.value);}}finally{await reader.cancel();}
        const bytes=new Uint8Array(length);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}
        const charset=/charset\s*=\s*["']?([\w-]+)/iu.exec(response.headers.get('content-type')??'')?.[1]??'utf-8';
        try{return new TextDecoder(charset).decode(bytes);}catch{return new TextDecoder().decode(bytes);}
      }catch(e){throw new Error(status?(e as Error).message:'Portal indisponível: falha de rede, certificado ou tempo limite.');}
      finally{await env.DB.prepare(`INSERT INTO collection_usage(id,tenant_id,run_id,source_id,provider,request_count,provider_credits,duration_ms,metadata_json) VALUES(?,?,?,?,'direct',1,0,?,?)`).bind(crypto.randomUUID(),source.tenant_id,runId,source.id,Date.now()-start,JSON.stringify({mode:'direct_web',httpStatus:status})).run();}
    }throw new Error('Redirecionamentos em excesso.');
  }
  try{
    const continuation=searchMode||await env.DB.prepare("SELECT id FROM collection_usage WHERE tenant_id=? AND source_id=? AND run_id=? AND provider='direct' AND json_extract(metadata_json,'$.discovered') IS NOT NULL LIMIT 1").bind(source.tenant_id,source.id,runId).first();
    if(!continuation){
    let home='';try{home=await read(base);discoverPortalLinks(home,base).forEach(add);}catch(e){warnings.push((e as Error).message);}
    const feed=typeof config.feedUrl==='string'?config.feedUrl:elements(home).find(e=>e.name==='link'&&/application\/(rss|atom)\+xml/u.test(e.attribs.type??''))?.attribs.href;
    if(feed){try{const found=feedCandidates(await read(new URL(feed,base).href),base);found.forEach(add);if(!found.length)warnings.push('RSS sem matérias: mantendo descoberta pela página e mapa do site.');}catch(e){warnings.push('RSS: '+(e as Error).message);}}
    if(piauiApi){try{
      const data=JSON.parse(await read(new URL('/api/home-news',base).href));
      for(const p of Object.values(data.news??{}).flat() as any[]){if(typeof p.slug==='string'&&typeof p.title==='string')add({url:new URL('/noticia/'+encodeURIComponent(p.slug),base).href,title:p.title});}
    }catch(e){warnings.push('API pública de notícias: '+(e as Error).message);}}
    if(config.wordpress===true){try{
      const url=new URL('/wp-json/wp/v2/posts',base);url.search=new URLSearchParams({per_page:'30',_fields:'link,title,content,date_gmt'}).toString();
      const posts=JSON.parse(await read(url.href));if(!Array.isArray(posts))throw new Error('API sem lista de matérias.');
      for(const p of posts){const url=typeof p.link==='string'?portalUrl(p.link,base):null;const content=typeof p.content?.rendered==='string'?htmlText(p.content.rendered):'';if(url){candidates.set(url,{url,title:htmlText(p.title?.rendered??''),content:content.length>=160?content.slice(0,30000):undefined,publishedAt:typeof p.date_gmt==='string'&&Number.isFinite(Date.parse(p.date_gmt+'Z'))&&Date.parse(p.date_gmt+'Z')<=Date.now()?new Date(p.date_gmt+'Z').toISOString():undefined});}}
    }catch(e){warnings.push('API do portal: '+(e as Error).message);}}
    if(typeof config.sitemapUrl==='string'&&requests<7){try{
      const xml=await read(config.sitemapUrl);let urls=recentSitemapLinks(xml,base,since);
      if(/<sitemapindex\b/iu.test(xml)){const maps=sitemapLinks(xml,base).filter(u=>!/category|tag|author|image|video|page-sitemap/iu.test(u));if(maps.length){const child=maps[state.sitemap_cursor%maps.length];urls=recentSitemapLinks(await read(child),base,since);await env.DB.prepare('UPDATE web_collection_state SET sitemap_cursor=sitemap_cursor+1 WHERE source_id=? AND token=?').bind(source.id,token).run();}}
      urls.filter(u=>!u.endsWith('.xml')).slice(0,100).forEach(url=>add({url,title:''}));
    }catch(e){warnings.push('Mapa do site: '+(e as Error).message);}}
    }
    if(candidates.size){const stmts=[...candidates.values()].slice(0,200).map(c=>env.DB.prepare(`INSERT INTO web_backlog(tenant_id,source_id,url,title,priority,item_json) VALUES(?,?,?,?,?,?) ON CONFLICT(tenant_id,source_id,url) DO NOTHING`).bind(source.tenant_id,source.id,c.url,c.title,matchMonitoringTerms(c.title,'web',terms)?.length?1:0,c.content?JSON.stringify({...c,extractorVersion:ARTICLE_EXTRACTOR_VERSION}):null));for(let i=0;i<stmts.length;i+=50)await env.DB.batch(stmts.slice(i,i+50));}
    await env.DB.prepare("UPDATE web_backlog SET state='pending',attempts=0 WHERE tenant_id=? AND source_id=? AND state='filtered' AND term_fingerprint<>?").bind(source.tenant_id,source.id,fingerprint).run();
    await env.DB.prepare("UPDATE web_backlog SET item_json=NULL,state='pending' WHERE tenant_id=? AND source_id=? AND state IN ('pending','ready') AND item_json IS NOT NULL AND COALESCE(json_extract(item_json,'$.extractorVersion'),0)<>?").bind(source.tenant_id,source.id,ARTICLE_EXTRACTOR_VERSION).run();
    const backlog=await env.DB.prepare("SELECT * FROM web_backlog WHERE tenant_id=? AND source_id=? AND state IN ('pending','ready') ORDER BY priority DESC,id LIMIT 30").bind(source.tenant_id,source.id).all<{url:string;item_json:string|null}>();
    if(!continuation&&!candidates.size&&!backlog.results.length)throw new Error(warnings.join(' ')||'Nenhuma matéria descoberta; verificar endereço, bloqueio ou necessidade de um adaptador específico.');
    for(const row of backlog.results){
      if(!row.item_json&&requests>=16)break;
      if(searchMode&&!searchableArticleUrl(row.url)){
        await env.DB.prepare("UPDATE web_backlog SET state='filtered',item_json=NULL,term_fingerprint=?,last_error='Arquivo ou listagem fora da leitura de matérias.' WHERE tenant_id=? AND source_id=? AND url=?").bind(fingerprint,source.tenant_id,source.id,row.url).run();filtered++;continue;
      }
      if(searchMode&&await env.DB.prepare("SELECT id FROM web_discoveries WHERE tenant_id=? AND canonical_url=? AND status='dismissed'").bind(source.tenant_id,row.url).first()){
        await env.DB.prepare("UPDATE web_backlog SET state='filtered',item_json=NULL,term_fingerprint=? WHERE tenant_id=? AND source_id=? AND url=?").bind(fingerprint,source.tenant_id,source.id,row.url).run();continue;
      }
      const known=await env.DB.prepare('SELECT id FROM mentions WHERE tenant_id=? AND canonical_url=? LIMIT 1').bind(source.tenant_id,row.url).first();
      if(known){await env.DB.prepare("UPDATE web_backlog SET state='processed',item_json=NULL WHERE tenant_id=? AND source_id=? AND url=?").bind(source.tenant_id,source.id,row.url).run();continue;}
      try{
        let article:Candidate|null;
        if(row.item_json)article=JSON.parse(row.item_json);
        else if(piauiApi){
          const slug=new URL(row.url).pathname.split('/').filter(Boolean).at(-1)!;
          const data=JSON.parse(await read(new URL('/api/posts/'+slug,base).href)).post;
          const content=typeof data?.body==='string'?htmlText(data.body).slice(0,30000):'';
          const date=typeof data?.published_at==='string'?Date.parse(data.published_at):NaN;
          article=content.length>=80&&typeof data?.title==='string'?{url:row.url,title:data.title,content,publishedAt:Number.isFinite(date)&&date<=Date.now()?new Date(date).toISOString():undefined}:null;
        }else {
          const html=await read(row.url);
          article=extractPortalArticle(html,row.url);
          // A widget may discover another URL, but can never supply its body.
          const linked=searchMode?[]:discoverPortalLinks(html,row.url,true).filter(c=>c.url!==row.url&&matchMonitoringTerms(c.title,'web',terms)?.length).slice(0,10);
          if(linked.length)await env.DB.batch(linked.map(c=>env.DB.prepare(`INSERT INTO web_backlog(tenant_id,source_id,url,title,priority) VALUES(?,?,?,?,1) ON CONFLICT(tenant_id,source_id,url) DO NOTHING`).bind(source.tenant_id,source.id,c.url,c.title)));
        }
        if(!article?.content)throw new Error('Corpo da matéria não reconhecido.');extracted++;
        if(managed&&!article.publishedAt) {
          failed++;
          await env.DB.prepare(`UPDATE web_backlog SET state='failed',item_json=NULL,last_error='Data de publicação não comprovada na página original.',
            updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND source_id=? AND url=?`).bind(source.tenant_id,source.id,row.url).run();
          continue;
        }
        if(article.publishedAt&&Date.parse(article.publishedAt)<since){filtered++;await env.DB.prepare("UPDATE web_backlog SET state='filtered',item_json=NULL,term_fingerprint=?,last_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND source_id=? AND url=?").bind(fingerprint,source.tenant_id,source.id,row.url).run();continue;}
        const matched=matchMonitoringTerms(article.title+' '+article.content,'web',terms);
        if(!matched?.length){filtered++;await env.DB.prepare("UPDATE web_backlog SET state='filtered',item_json=NULL,term_fingerprint=?,last_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND source_id=? AND url=?").bind(fingerprint,source.tenant_id,source.id,row.url).run();continue;}
        if(searchMode&&!hasPiauiEvidence(article.title+' '+article.content,municipalityNames)){
          // Ambiguous cities must not inherit the search's geography as a fact.
          await env.DB.prepare("UPDATE web_backlog SET state='failed',last_error='Localização no Piauí não confirmada no corpo da matéria; revisar a fonte.',updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND source_id=? AND url=?").bind(source.tenant_id,source.id,row.url).run();failed++;continue;
        }
        await env.DB.prepare("UPDATE web_backlog SET state='ready',item_json=?,term_fingerprint=?,last_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND source_id=? AND url=?").bind(JSON.stringify({...article,extractorVersion:ARTICLE_EXTRACTOR_VERSION}),fingerprint,source.tenant_id,source.id,row.url).run();
        items.push({externalId:row.url,canonicalUrl:row.url,title:article.title,content:article.content,channel:'web',publishedAt:article.publishedAt,matchedTerms:matched});
      }catch(e){failed++;await env.DB.prepare("UPDATE web_backlog SET attempts=attempts+1,state=CASE WHEN attempts+1>=3 THEN 'failed' ELSE 'pending' END,last_error=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND source_id=? AND url=?").bind((e as Error).message,source.tenant_id,source.id,row.url).run();}
    }
    const pending=await env.DB.prepare("SELECT COUNT(*) n FROM web_backlog WHERE tenant_id=? AND source_id=? AND state='pending'").bind(source.tenant_id,source.id).first<{n:number}>();
    if(pending?.n)warnings.push(`${pending.n} links guardados para os próximos ciclos.`);if(failed)warnings.push(`${failed} matérias ainda sem leitura validada.`);
    if(!extracted&&failed)warnings.push('Nenhum corpo de matéria extraído; ausência de resultados não comprova ausência de notícias.');
    return {items,requestCount:requests,providerCredits:0,metadata:{mode:searchMode?'openai_articles':'direct_web',usageRecorded:true,discovered:candidates.size,extracted,filtered,failed,pending:pending?.n??0,warnings}};
  }finally{await env.DB.prepare('UPDATE web_collection_state SET token=NULL,lease_until=NULL WHERE source_id=? AND tenant_id=? AND token=?').bind(source.id,source.tenant_id,token).run();}
}

