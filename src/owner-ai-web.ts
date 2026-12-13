import {isIP} from 'node:net';
import dns from 'node:dns/promises';
import {Agent,request} from 'undici';


export function searchUrls(q:string){
  return [
    new URL('https://www.bing.com/search?'+new URLSearchParams({q,format:'rss',setlang:'ru',count:'8'})),
    new URL('https://html.duckduckgo.com/html/?'+new URLSearchParams({q,kl:'ru-ru'})),
    new URL('https://ru.wikipedia.org/w/api.php?'+new URLSearchParams({action:'query',list:'search',srsearch:q,srlimit:'4',format:'json'}))
  ];
}

function clean(s:string){
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi,'$1').replace(/<[^>]{0,512}>/g,' ')
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39|#x27|#x2F);/gi,s=>({
      '&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&nbsp;':' ','&#39;':"'",'&#x27;':"'",'&#x2f;':'/'
    }[s.toLowerCase()]||' ')).replace(/\s+/g,' ').trim();
}

type Hit={title:string;url:string;content:string};
export function parseSearch(host:string,body:string):Hit[]{
  if(host==='ru.wikipedia.org'){
    const rows=JSON.parse(body)?.query?.search;
    if(!Array.isArray(rows))throw Error('wiki');
    return rows.filter(r=>Number.isSafeInteger(r?.pageid)&&r.pageid>0).slice(0,4)
      .map(row=>({title:String(row.title||''),url:'https://ru.wikipedia.org/?curid='+row.pageid,content:clean(String(row.snippet||''))}));
  }
  if(host==='www.bing.com'){
    if(!/<rss[\s>]/i.test(body))throw Error('rss');
    return body.split(/<item(?:\s[^>]*)?>/i).slice(1,11).map(part=>{
      const get=(name:string)=>clean(part.match(new RegExp('<'+name+'>([\\s\\S]*?)</'+name+'>','i'))?.[1]||'');
      return {title:get('title'),url:get('link'),content:get('description')};
    });
  }
  if(host!=='html.duckduckgo.com'||!/(?:result__a|no-results)/.test(body))throw Error('html');
  const hits:Hit[]=[];
  for(const part of body.split(/<a\s+/i).slice(1,220)){
    const end=part.indexOf('>');
    if(end<0||end>6000||!/\bresult__a\b/.test(part.slice(0,end)))continue;
    const href=clean(part.slice(0,end).match(/\bhref=["']([^"']+)["']/i)?.[1]||'');
    try{
      const link=new URL(href,'https://html.duckduckgo.com');
      const url=link.hostname==='duckduckgo.com'||link.hostname.endsWith('.duckduckgo.com')?link.searchParams.get('uddg'):link.href;
      if(url)hits.push({url,title:clean(part.slice(end+1).split('</a>')[0]||''),content:''});
    }catch{continue;}
  }
  const descriptions=[...body.matchAll(/<a\s+[^>]{0,6000}\bresult__snippet\b[^>]{0,6000}>([\s\S]{1,4096}?)<\/a>/gi)];
  for(const [i,hit] of hits.entries())hit.content=clean(descriptions[i]?.[1]||'');
  return hits.slice(0,10);
}

export function site(input:string):URL{
  const url=new URL(input);
  const host=url.hostname;
  if(url.protocol!=='https:'||url.port||url.username||url.password||host.length>253||
    !/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(host)||/\.(?:local|lan|internal|onion|localhost|home|invalid|test)$/.test(host))throw Error('host');
  url.hash='';return url;
}
// Undici emits an asynchronous error on BodyReadable.destroy(), including
// for redirects and non-200 responses with a body that was never consumed.
export function discardWebBody(body:import('node:stream').Readable){
  body.once('error',()=>{ /* cancellation of a rejected response */ });
  body.destroy();
}

async function retrieve(url:URL,article=false){
  const gateway=process.env.PUBLIKATOR_SEARCH_GATEWAY;
  if(gateway && (isIP(gateway)!==4 || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(gateway)))throw Error('gateway');
  const ip=gateway||(await dns.lookup(url.hostname,{family:4})).address;
  if(!gateway&&(!isIP(ip)||/^(?:0|10|127|192\.0\.0|192\.0\.2|192\.88\.99|198\.1[89]|198\.51\.100|203\.0\.113|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|22[4-9]|23\d|24\d|25[0-5])\./.test(ip)))throw Error('address');
  const dispatcher=new Agent({connect:{lookup:((_host:string,options:any,cb:any)=>options.all?cb(null,[{address:ip,family:4}]):cb(null,ip,4)) as any}});
  try{
    const r=await request(url,{dispatcher,method:'GET',maxRedirections:0,signal:AbortSignal.timeout(10000),
      headers:{'user-agent':'Publikator/1.0 (+https://github.com/spikeal8-maker/Publikator)','accept-encoding':'identity',accept:'application/rss+xml,application/json,text/html'}});
    if(article&&[301,302,303,307,308].includes(r.statusCode)&&typeof r.headers.location==='string'){
      discardWebBody(r.body);throw new Moved(site(new URL(r.headers.location,url).href));
    }
    if(article&&!/^(text\/(?:html|plain)|application\/xhtml\+xml)\b/i.test(String(r.headers['content-type']))){discardWebBody(r.body);throw Error('unsupported');}
    if(r.statusCode!==200){discardWebBody(r.body);throw Error('unavailable');}
    const chunks:Buffer[]=[];let total=0;
    for await(const part of r.body){
      total+=part.length;
      if(total>1024*1024){discardWebBody(r.body);throw Error('limit');}
      chunks.push(Buffer.from(part));
    }
    const text=Buffer.concat(chunks).toString('utf8');
    return article?readPage(url,text):parseSearch(url.hostname,text);
  }finally{await dispatcher.destroy();}
}

export async function searchInternet(query:string,read=retrieve){
  if(/^https?:\/\//i.test(query)){
    let link=site(query);
    for(let i=0;i<4;i++){
      try{return {results:await read(link,true),unresponsive_engines:[] as number[]};}
      catch(e){if(!(e instanceof Moved))throw e;link=e.url;}
    }
    throw Error('redirect');
  }
  const pages=await Promise.allSettled(searchUrls(query).map(url=>read(url)));
  const results:Hit[]=[],unresponsive_engines:number[]=[];
  for(let rank=0;rank<10;rank++)for(const [i,page] of pages.entries()){
    if(page.status==='rejected'){if(rank===0)unresponsive_engines.push(i);continue;}
    const hit=page.value[rank];if(hit)results.push(hit);
  }
  return {results,unresponsive_engines};
}

class Moved extends Error{constructor(public url:URL){super('moved');}}
export function readPage(url:URL,html:string){
  const title=clean(html.match(/<title\b[^>]*>([\s\S]{1,800}?)<\/title>/i)?.[1]||url.hostname);
  const body=html.replace(/<(script|style|noscript|svg|nav|footer|header|form)\b[^>]*>[\s\S]*?<\/\1>/gi,' ');
  const article=body.match(/<(?:article|main)\b[^>]*>([\s\S]+?)<\/(?:article|main)>/i)?.[1]||body;
  const content=clean(article).slice(0,15000);
  if(content.length<60)throw Error('empty');
  return [{title,url:url.href,content}];
}
