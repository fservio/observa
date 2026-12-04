import { parseDocument, DomUtils } from 'htmlparser2';

export const ARTICLE_EXTRACTOR_VERSION = 4;
export type PortalArticle = { url:string; title:string; content?:string; publishedAt?:string; extractorVersion?:number };
const clean = (s:string) => s.replace(/\s+/gu, ' ').trim();
const nodesOf = (html:string) => DomUtils.findAll(() => true, parseDocument(html).children);
const sectionLabel = /^(?:leia|veja|confira)\s+(?:também|mais)\b|^(?:últimas|outras|mais|notícias relacionadas|matérias relacionadas)\s*(?:notícias|matérias|lidas)?\s*[:!]?$/iu;

// Widget identifiers use both hyphens and underscores. Do not discard a genuine
// body merely because it also has a class such as "no-share".
export function isArticleChrome(node:any):boolean {
  if (/^(script|style|nav|aside|footer|form|button|noscript)$/u.test(node.name ?? '')) return true;
  if (['navigation','complementary'].includes(node.attribs?.role)) return true;
  const tokens = `${node.attribs?.class ?? ''} ${node.attribs?.id ?? ''}`.split(/\s+/u);
  if (tokens.some(t => /^(?:related|sidebar|advert|share|comments?|newsletter|recomendad|relacionad|yarpp|jp-relatedposts|latest-posts|recent-posts|post-navigation|posts-navigation|next-prev|tdb_single_next_prev|tdb_single_related|tdb-single-related|tdb_module_related|td_module_|td-module-|td_flex_block|tdb_single_comments)/iu.test(t) || /^(?:widget[_-](?:recent|latest|related)|(?:ultimas|outras|mais)[_-](?:noticias|materias)|(?:noticias|materias)[_-]relacionadas)/iu.test(t))) return true;
  // Inline "Leia também" promotional paragraphs are links to other articles.
  // Ordinary prose and ordinary links inside a paragraph remain article evidence.
  return /^(p|h[2-6])$/u.test(node.name ?? '') && sectionLabel.test(clean(DomUtils.textContent(node)));
}
function bodyText(node:any):string {
  if (node.type === 'text') return node.data ?? '';
  if (isArticleChrome(node)) return '';
  const parts:string[] = [];
  let linkSection = false;
  for (const child of node.children ?? []) {
    const label = /^(h[2-6]|strong|b)$/u.test(child.name ?? '') && sectionLabel.test(clean(DomUtils.textContent(child)));
    if (label) { linkSection = true; continue; }
    if (linkSection && /^(h[2-6]|p)$/u.test(child.name ?? '') && !DomUtils.findOne(e => e.name === 'a', child.children ?? [])) linkSection = false;
    if (linkSection) continue;
    parts.push(bodyText(child));
  }
  return parts.join(' ');
}
export const articleHtmlText = (html:string):string => clean(bodyText(parseDocument(html)));
const inside = (node:any, ancestor:any):boolean => { for (let p=node; p; p=p.parent) if (p===ancestor) return true; return false; };
const excluded = (node:any):boolean => { for (let p=node; p; p=p.parent) if (isArticleChrome(p)) return true; return false; };
function identity(value:unknown, base:string):string|null {
  if (typeof value !== 'string') return null;
  try { const u=new URL(value,base); u.hash=''; u.hostname=u.hostname.replace(/^www\./u,''); return u.origin+u.pathname.replace(/\/$/u,'')+u.search; } catch { return null; }
}
export function extractPortalArticle(html:string, url:string):PortalArticle|null {
  const nodes=nodesOf(html);
  const meta=(key:string)=>nodes.find(e=>e.name==='meta'&&(e.attribs.property===key||e.attribs.name===key))?.attribs.content;
  const h1=nodes.find(e=>e.name==='h1'&&!excluded(e)&&clean(bodyText(e)));
  let title=(h1?clean(bodyText(h1)):'')||meta('og:title')||clean(DomUtils.textContent(nodes.find(e=>e.name==='title')??parseDocument('')));
  const structured:any[]=[];
  for (const script of nodes.filter(e=>e.name==='script'&&e.attribs.type==='application/ld+json')) {
    try {
      const stack:any[]=[JSON.parse(DomUtils.textContent(script))]; let visited=0;
      while(stack.length&&visited++<1000) { const v=stack.pop(); if(!v||typeof v!=='object')continue;
        if ((Array.isArray(v['@type'])?v['@type']:[v['@type']]).some((t:any)=>['Article','NewsArticle','BlogPosting'].includes(t))) structured.push(v);
        stack.push(...Object.values(v).filter(x=>x&&typeof x==='object'));
      }
    } catch { /* Malformed structured data is not article evidence. */ }
  }
  const own=structured.filter(v=>{
    const refs=[v.url,v.mainEntityOfPage?.['@id'],typeof v.mainEntityOfPage==='string'?v.mainEntityOfPage:null,v['@id']].filter(x=>typeof x==='string');
    return refs.length ? refs.some(x=>identity(x,url)===identity(url,url)) : structured.length===1&&(!v.headline||!title||clean(v.headline)===clean(title));
  });
  const schema=own.length===1?own[0]:null;
  if(schema) title=title||articleHtmlText(schema.headline??'');
  const explicit=nodes.filter(e=>!excluded(e)&&(e.attribs.itemprop?.split(/\s/u).includes('articleBody')||e.attribs.id==='post_noticia'||/(?:^|\s)(?:entry-content|post-content|post_content|post-body|article-content|article-body|noticia-conteudo|conteudo-noticia|texto-noticia|materia-conteudo|texto|com-content-article__body|post-content-area|article|main-news|mat-txt|elementor-widget-theme-post-content|tdb_single_content|td-post-content)(?:\s|$)/iu.test(e.attribs.class??'')));
  // Prefer the innermost declared body, never the longest outer page wrapper.
  const substantive=explicit.filter(e=>{
    const total=clean(bodyText(e)).length;
    const links=DomUtils.findAll(n=>n.name==='a',e.children).reduce((sum,n)=>sum+clean(bodyText(n)).length,0);
    return total>=80 && links<total*0.65;
  });
  let bodies=substantive.filter(e=>!substantive.some(other=>other!==e&&inside(other,e)));
  const articleAncestor=h1?nodes.find(e=>e.name==='article'&&inside(h1,e)):null;
  if(articleAncestor&&bodies.some(e=>inside(e,articleAncestor))) bodies=bodies.filter(e=>inside(e,articleAncestor));
  const articles=nodes.filter(e=>e.name==='article'&&!excluded(e));
  if(!bodies.length&&articles.length===1&&h1&&inside(h1,articles[0])) bodies=articles;
  const texts=bodies.map(e=>clean(bodyText(e))).filter(t=>t.length>=80);
  let content=texts.length===1?texts[0]:'';
  if(!content&&texts.length===0&&typeof schema?.articleBody==='string') content=articleHtmlText(schema.articleBody);
  if(!title||content.length<80)return null;
  const dateValue = [
    schema?.datePublished, meta('article:published_time'),
    ...nodes.filter(e => e.name==='time' && !excluded(e) && (!articleAncestor || inside(e,articleAncestor)))
      .map(e => e.attribs.datetime),
    ...nodes.filter(e => /(?:^|\s)published(?:\s|$)/u.test(e.attribs.class??'') && !excluded(e) &&
      (!articleAncestor || inside(e,articleAncestor))).map(e => e.attribs.title),
  ].map(value => typeof value==='string' ? Date.parse(value) : NaN)
    .find(value => Number.isFinite(value) && value <= Date.now());
  const date = dateValue === undefined ? undefined : new Date(dateValue).toISOString();
  return {url,title:clean(title).slice(0,500),content:content.slice(0,30000),publishedAt:date,extractorVersion:ARTICLE_EXTRACTOR_VERSION};
}
