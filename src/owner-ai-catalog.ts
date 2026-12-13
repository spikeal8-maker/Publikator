import { aiRequest, getAiConnection, listAiConnections, POLZA_URL } from './owner-ai-providers.js';

export type MediaChoice={kind:'image'|'speech'|'video',connectionId:string,revision:number,provider:string,model:string,description:string};
const cache=new Map<string,{until:number,rows:MediaChoice[]}>();
export function catalogRows(c:any,models:any[]):MediaChoice[]{
  const rows:MediaChoice[]=[];
  for(const m of models.slice(0,800)){
    if(typeof m?.id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,149}$/.test(m.id)||!Array.isArray(m.endpoints))continue;
    const supports=(path:string)=>m.endpoints.includes('/api/v1/'+path);
    const kind=supports('images/generations')?'image':supports('audio/speech')?'speech':
      m.type==='video'&&supports('media')&&['wan/2.6','google/veo-3.1-lite'].includes(m.id)?'video':null;
    if(!kind)continue;
    rows.push({kind,provider:'Polza AI',connectionId:c.id,revision:c.revision,model:m.id,
      description:String(m.short_description||m.name||m.id).replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').slice(0,320)});
  }
  return rows;
}
export async function mediaCatalog(owner:string,transport=aiRequest){
  const models:MediaChoice[]=[];
  let unavailable=false;
  const all=listAiConnections(owner).filter(c=>c.enabled);
  const profiles=all.filter(c=>c.hasKey&&c.provider==='compatible'&&c.baseUrl===POLZA_URL);
  if(profiles.length){
    const c=profiles[0],key=JSON.stringify([owner,c.id,c.revision]);
    let saved=cache.get(key);
    if(!saved||saved.until<Date.now()){
      try{
        const data=await transport(getAiConnection(owner,c.id),'/models',undefined,AbortSignal.timeout(12000));
        const rows=catalogRows(c,data.data);
        if(!rows.length)throw Error('catalog');
        saved={until:Date.now()+300000,rows};
        if(cache.size>32)cache.clear();
        cache.set(key,saved);
      }catch{unavailable=true;saved=undefined;}
    }
    for(const profile of profiles){
      if(saved)models.push(...saved.rows.map(row=>({...row,connectionId:profile.id,revision:profile.revision})));
    }
  }
  for(const c of all.filter(c=>c.hasKey&&c.provider==='openai'&&c.baseUrl==='https://api.openai.com/v1')){
    for(const model of ['gpt-image-2.5-flare','gpt-image-2.5-sunburst']){
      models.push({kind:'image',provider:'OpenAI',connectionId:c.id,revision:c.revision,model,description:'Изображение по описанию. Доступ зависит от аккаунта OpenAI.'});
    }
  }
  return {models,unavailable,text:all.map(c=>({model:c.model,connectionId:c.id,access:c.accessMode}))};
}
