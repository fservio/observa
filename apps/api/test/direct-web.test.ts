import {afterEach,expect,it,vi} from 'vitest';
import {collectDirectWeb,discoverPortalLinks,extractPortalArticle,feedCandidates,portalUrl,sitemapLinks,recentSitemapLinks} from '../src/collectors/direct-web';
import {testDatabase} from './database';
import type {CollectionSource,MonitoringTerm} from '../src/types';
const source={id:'web',tenant_id:'a',type:'news_portal',provider:'direct',name:'Portal',base_url:'https://portal.example/',config_json:JSON.stringify({feedUrl:'https://portal.example/feed/'})} as CollectionSource;
const term={term:'sem água',action:'include',status:'active',channels_json:'["web"]'} as MonitoringTerm;
const article=(body:string)=>`<html><h1>Título da notícia</h1><div class="texto"><p>${body}</p></div><aside>sem água no rodapé</aside></html>`;
afterEach(()=>vi.unstubAllGlobals());
it('orders recent sitemap entries and leaves undated entries eligible',()=>{
 const xml='<urlset><url><loc>https://portal.example/old</loc><lastmod>2020-01-01</lastmod></url><url><loc>https://portal.example/unknown</loc></url><url><loc>https://portal.example/new</loc><lastmod>2026-09-12</lastmod></url></urlset>';
 expect(recentSitemapLinks(xml,source.base_url!,Date.parse('2026-09-01'))).toEqual(['https://portal.example/new','https://portal.example/unknown']);
});
it('reads the public Piauí Notícias API and filters the full body before returning an item',async()=>{
 const {env,sqlite}=testDatabase();try{
  sqlite.exec("INSERT INTO sources(id,tenant_id,type,provider,name) VALUES('web','a','news_portal','direct','Portal'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES('r','a','manual');");
  const fetcher=vi.fn(async(u:string)=>new Response(u.endsWith('/api/home-news')?JSON.stringify({news:{cidade:[{slug:'falta-agua',title:'Moradores relatam problemas no bairro'}]}}):u.endsWith('/api/posts/falta-agua')?JSON.stringify({post:{title:'Moradores relatam problemas no bairro',body:'<p>'+('Moradores estão sem água na cidade. '.repeat(8))+'</p>'}}):'<div id="root"></div>'));
  vi.stubGlobal('fetch',fetcher);
  const result=await collectDirectWeb(env,{...source,base_url:'https://piauinoticias.com/',config_json:'{"publicApi":"piaui_noticias"}'},[term],'r');
  expect(result.items).toHaveLength(1);expect(result.items[0].canonicalUrl).toBe('https://piauinoticias.com/noticia/falta-agua');expect(result.providerCredits).toBe(0);expect(fetcher).toHaveBeenCalledTimes(3);
 }finally{sqlite.close();}
});
it('extracts the article body without sidebars and rejects an index of article cards',()=>{
 expect(extractPortalArticle('<abbr class="published" title="2025-01-03T08:00:00-03:00"></abbr>'+article('Esporte na cidade. '.repeat(10)),source.base_url!)?.publishedAt).toBe('2025-01-03T11:00:00.000Z');
 expect(extractPortalArticle('<script type="application/ld+json">{"@type":"NewsArticle","datePublished":"2025-01-02T00:00:00Z"}</script>'+article('Esporte na cidade. '.repeat(10)),source.base_url!)?.publishedAt).toBe('2025-01-02T00:00:00.000Z');
 expect(extractPortalArticle(article('Esporte e futebol. '.repeat(12)),'https://portal.example/noticia/1')?.content).not.toContain('sem água');
 expect(extractPortalArticle('<h1>Portal</h1><article>'+('Notícias sem água. '.repeat(12))+'</article><article>Outro</article>','https://portal.example/')).toBeNull();
 expect(extractPortalArticle('<meta property="og:title" content="Título"><meta property="og:description" content="sem água">','https://portal.example/1')).toBeNull();
});
it('discovers links from HTML, RSS, Atom and sitemap without following unrelated or private hosts',()=>{
 expect(portalUrl('http://127.0.0.1/admin',source.base_url!)).toBeNull();
 expect(portalUrl('https://portal.example.evil.com/noticia',source.base_url!)).toBeNull();
 expect(portalUrl('https://www.portal.example/a?utm_source=x',source.base_url!)).toBe('https://www.portal.example/a');
 expect(discoverPortalLinks('<a href="/noticia/1">Moradores reclamam de interrupção de água na cidade</a><a href="/categoria/politica">Todas as notícias de política local</a>',source.base_url!)).toHaveLength(1);
 expect(feedCandidates('<feed><entry><title>Uma notícia</title><link href="https://portal.example/1"/></entry></feed>',source.base_url!)[0]?.url).toBe('https://portal.example/1');
 expect(sitemapLinks('<urlset><url><loc>https://portal.example/a</loc></url><url><loc>http://localhost/a</loc></url></urlset>',source.base_url!)).toEqual(['https://portal.example/a']);
});
it('uses the homepage when RSS is empty and saves filtered results without another article request',async()=>{
 const {env,sqlite}=testDatabase();try{
  sqlite.exec("INSERT INTO sources(id,tenant_id,type,provider,name) VALUES('web','a','news_portal','direct','Portal'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES('r','a','manual');");
  const fetcher=vi.fn(async(u:string)=>new Response(u.includes('/feed/')?'<rss><channel/></rss>':u.endsWith('/noticia/1')?article('Futebol e esporte na praça. '.repeat(8)):'<a href="/noticia/1">Futebol e esporte marcam o domingo na praça</a>'));
  vi.stubGlobal('fetch',fetcher);
  const first=await collectDirectWeb(env,source,[term],'r');expect(first.items).toHaveLength(0);expect(first.metadata).toMatchObject({extracted:1,filtered:1});expect(first.requestCount).toBe(3);
  const second=await collectDirectWeb(env,source,[term],'r');expect(second.requestCount).toBe(2);expect(second.items).toHaveLength(0);
  expect(sqlite.prepare('SELECT state,item_json FROM web_backlog').get()).toMatchObject({state:'filtered',item_json:null});
  const changed=await collectDirectWeb(env,source,[{...term,term:'futebol'}],'r');expect(changed.items).toHaveLength(1);
  const recovered=await collectDirectWeb(env,source,[{...term,term:'futebol'}],'r');expect(recovered.requestCount).toBe(2);expect(recovered.items).toHaveLength(1);
  fetcher.mockClear();await expect(collectDirectWeb(env,source,[],'r')).rejects.toThrow('termos');expect(fetcher).not.toHaveBeenCalled();
 }finally{sqlite.close();}
});
it('does not fetch an external redirect and does not report a blank feed as successful coverage',async()=>{
 const {env,sqlite}=testDatabase();try{
  sqlite.exec("INSERT INTO sources(id,tenant_id,type,provider,name) VALUES('web','a','news_portal','direct','Portal'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES('r','a','manual');");
  const fetcher=vi.fn(async()=>new Response(null,{status:302,headers:{location:'http://127.0.0.1/private'}}));vi.stubGlobal('fetch',fetcher);
  await expect(collectDirectWeb(env,{...source,config_json:'{}'},[term],'r')).rejects.toThrow('Redirecionamento');expect(fetcher).toHaveBeenCalledTimes(1);
  expect(sqlite.prepare('SELECT token FROM web_collection_state').get()).toMatchObject({token:null});
 }finally{sqlite.close();}
});
