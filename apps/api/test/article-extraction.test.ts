import {afterEach,expect,it,vi} from 'vitest';
import {articleHtmlText,extractPortalArticle,ARTICLE_EXTRACTOR_VERSION} from '../src/collectors/article-extraction';
import {collectDirectWeb} from '../src/collectors/direct-web';
import {collectRss} from '../src/collectors/rss';
import {testDatabase} from './database';
import type {CollectionSource,MonitoringTerm} from '../src/types';
const url='https://portal.example/pesquisa/';
const politics='A pesquisa eleitoral ouviu duas mil pessoas e apresenta intenções de voto para a eleição presidencial. ';
const term={term:'sem água',action:'include',status:'active',channels_json:'["all"]'} as MonitoringTerm;
const source={id:'web',tenant_id:'a',type:'news_portal',provider:'direct',name:'Portal',base_url:'https://portal.example/',config_json:'{}'} as CollectionSource;
const page=`<article><h1>Pesquisa eleitoral</h1><div class="tdb_single_content"><p>${politics}</p></div><div class="tdb_single_next_prev"><a href="/abastecimento/">Moradores estão sem água e cobram solução na cidade</a></div><div class="tdb_single_related">sem água nas notícias relacionadas</div><div class="td_module_flex">sem água nas últimas notícias</div></article>`;
afterEach(()=>vi.unstubAllGlobals());
it('isolates the TagDiv body and keeps related URLs out of article evidence',()=>{
 const a=extractPortalArticle(page,url)!;expect(a.content).toBe(politics.trim());expect(a.title).toBe('Pesquisa eleitoral');expect(a.extractorVersion).toBe(ARTICLE_EXTRACTOR_VERSION);
});
it('ignores related structured articles and refuses ambiguous bodies',()=>{
 const schema=JSON.stringify({'@graph':[{'@type':'NewsArticle',url,headline:'Pesquisa eleitoral',datePublished:'2026-01-01'},{'@type':'NewsArticle',url:'https://portal.example/other/',headline:'sem água',articleBody:'sem água '.repeat(30),datePublished:'2026-02-02'}]});
 const a=extractPortalArticle(`<script type="application/ld+json">${schema}</script>`+page,url)!;
 expect(a.content).not.toContain('sem água');expect(a.publishedAt).toBe('2026-01-01T00:00:00.000Z');
 expect(extractPortalArticle(`<h1>Portal</h1><div class="entry-content">${politics}</div><div class="entry-content">${politics}</div>`,url)).toBeNull();
});
it('cleans embedded widgets in API and RSS HTML while retaining genuine inline links and headings',async()=>{
 const prose=`<p>${politics}</p><h2>Abastecimento</h2><p>A reportagem confirma que moradores estão <a href="/documento">sem água</a> desde ontem.</p>`;
 expect(articleHtmlText(prose+'<div class="yarpp-related">propaganda</div>')).toContain('sem água');
 const body=`<p>${politics}</p><p><strong>Leia também:</strong> <a href="/outro">sem água no bairro</a></p><div class="widget_recent_entries">sem água</div>`;
 expect(articleHtmlText(body)).not.toContain('sem água');
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(`<rss><item><title>Pesquisa eleitoral</title><link>${url}</link><content:encoded><![CDATA[${body}]]></content:encoded></item></rss>`)));
 expect((await collectRss(source,[term])).items).toHaveLength(0);
 expect((await collectRss(source,[])).items).toHaveLength(0);
});
it('refetches old cached bodies and reads a relevant widget URL separately before accepting it',async()=>{
 const {env,sqlite}=testDatabase();try{
  sqlite.exec("INSERT INTO sources(id,tenant_id,type,provider,name) VALUES('web','a','news_portal','direct','Portal'); INSERT INTO collection_runs(id,tenant_id,trigger_type) VALUES('r','a','manual');");
  sqlite.prepare("INSERT INTO web_backlog(tenant_id,source_id,url,title,state,item_json) VALUES('a','web',?,'Pesquisa','ready',?)").run(url,JSON.stringify({url,title:'Pesquisa',content:politics+'sem água'}));
  vi.stubGlobal('fetch',vi.fn(async(u:string)=>new Response(u===url?page:u.endsWith('/abastecimento/')?`<h1>Abastecimento</h1><div class="entry-content">${'Moradores estão sem água e cobram providências. '.repeat(4)}</div>`:'<html></html>')));
  const first=await collectDirectWeb(env,source,[term],'r');expect(first.items).toHaveLength(0);
  expect(sqlite.prepare('SELECT state,item_json FROM web_backlog WHERE url=?').get(url)).toMatchObject({state:'filtered',item_json:null});
  const second=await collectDirectWeb(env,source,[term],'r');expect(second.items).toHaveLength(1);expect(second.items[0].canonicalUrl).toBe('https://portal.example/abastecimento/');expect(second.items[0].content).not.toContain('pesquisa');
 }finally{sqlite.close();}
});


it('uses the original article time when the structured publication date is a placeholder', () => {
  const url = 'https://example.org/noticias/agua';
  const article = extractPortalArticle(`<article><h1>Manutenção na rede</h1>
    <time datetime="{{published}}"></time><time datetime="2026-10-27T13:58:57-03:00"></time>
    <div class="article-body"><p>As equipes realizaram manutenção de bombas e registros para melhorar o sistema de abastecimento no Piauí.</p></div>
    </article><script type="application/ld+json">{"@type":"NewsArticle","url":"${url}","datePublished":"{{published}}"}</script>`,url);
  expect(article?.publishedAt).toBe('2026-10-27T16:58:57.000Z');
});
