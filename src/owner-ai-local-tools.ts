import {searchInternet} from './owner-ai-web.js';
import {randomUUID,randomInt} from 'node:crypto';
import {isIP} from 'node:net';
import {OwnerAutomationError,objectValue,boundedString} from './owner-automation.js';
import {studioImage} from './owner-ai-studio.js';

const problem=(text:string,code=502):never=>{throw new OwnerAutomationError('LOCAL_AI',text,code);};
function origin(value:string|undefined){
  if(!value)return null;
  try{
    const url=new URL(value);
    if(url.pathname!=='/'||url.hash||url.search||url.username||url.password||!['http:','https:'].includes(url.protocol))return null;
    // The operator pins a private IPv4. No name lookup, redirect, or URL from a model.
    if(isIP(url.hostname)!==4||!/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(url.hostname))return null;
    return url.origin;
  }catch{return null;}
}
function config(){
  const name=process.env.PUBLIKATOR_COMFY_CHECKPOINT||'';
  return {image:origin(process.env.PUBLIKATOR_COMFY_URL),
    name:/^[\p{L}\p{N}_. -]{1,140}\.safetensors$/u.test(name)?name:''};
}
export function localOptions(){
  const c=config();
  return {search:true,image:Boolean(c.image&&c.name),checkpoint:c.image?c.name:''};
}
async function request(base:string,path:string,body?:object,png=false):Promise<any>{
  try{
    const r=await fetch(base+path,{method:body?'POST':'GET',signal:AbortSignal.timeout(20000),redirect:'error',
      headers:body?{'content-type':'application/json'}:{accept:png?'image/png':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{})});
    if(!r.ok||!r.body){await r.body?.cancel();return problem('Локальный сервис не принял запрос. Проверьте адрес и профиль.');}
    const reader=r.body.getReader(), chunks:Buffer[]=[];let total=0;
    for(;;){
      const part=await reader.read();
      if(part.done)break;
      total+=part.value.byteLength;
      if(total>(png?12:2)*1024*1024){await reader.cancel();return problem('Сервис вернул слишком большой ответ.');}
      chunks.push(Buffer.from(part.value));
    }
    const buf=Buffer.concat(chunks);
    return png?buf:JSON.parse(buf.toString('utf8'));
  }catch(e){
    if(e instanceof OwnerAutomationError)throw e;
    return problem('Нет ответа от локального сервиса. Проверьте его доступность на сервере Публикатора.');
  }
}
function plain(v:unknown,limit:number){return typeof v==='string'?v.replace(/<[^>]{0,256}>/g,' ').replace(/\s+/gu,' ').trim().slice(0,limit):'';}
export function searchEvidence(data:any,request=''){
  const engines=['Bing','DuckDuckGo','Википедия'];
  const missing=engines.filter((_,i)=>Array.isArray(data?.unresponsive_engines)&&data.unresponsive_engines.includes(i));
  const reason=missing.length?'Нет ответа от '+missing.join(', ')+'. ':'';
  if(!Array.isArray(data?.results))return problem('Поисковый сервис вернул неверный формат.');
  const sources:{url:string,title:string}[]=[],text:string[]=[];
  for(const entry of data.results.slice(0,48)){
    if(typeof entry?.url!=='string'||entry.url.length>2500)continue;
    let u:URL;
    try{u=new URL(entry.url);}catch{continue;}
    if(u.protocol!=='https:'||u.username||u.password||isIP(u.hostname)||!u.hostname.includes('.')||/\.(local|internal|localhost)$/.test(u.hostname))continue;
    u.hash='';
    if(sources.some(s=>s.url===u.href))continue;
    const title=plain(entry.title,210)||u.hostname;
    sources.push({title,url:u.href});
    text.push([sources.length+'. '+title,plain(entry.content,data.results.length===1?15000:760),u.href].join('\n'));
    if(sources.length>=6)break;
  }
  if(!sources.length)return problem(reason+(data.results.length?'Поиск не вернул подходящих публичных страниц.':
    data.received?'Нет совпадений по теме. Уточните запрос или вставьте ссылку на статью.':
    data.unresponsive_engines?.length?'Поисковые системы не ответили.':'По запросу ничего не найдено.')+' Вставьте ссылку на статью или выберите поиск Polza AI.',422);
  const wikiOnly=sources.every(s=>/(^|\.)wikipedia\.org$/i.test(new URL(s.url).hostname));
  const direct=/^https:\/\//i.test(request.trim());
  const current=/(?:последн\S*\s+новост|свеж\S*\s+(?:новост|данн|событ|информац|цен)|актуальн\S*\s+(?:новост|данн|цен|курс|информац)|новости\s+(?:за|на|сегодня)|прямо сейчас|сегодняшн\S*\s+(?:курс|новост|цен))/iu.test(request);
  const note=(reason+(wikiOnly&&!direct?'Найдены только статьи Википедии. Это справочные материалы.':'')).trim();
  if(current&&wikiOnly&&!direct)return problem(note+' Для актуальной публикации нужна свежая статья. Вставьте её HTTPS-ссылку или выберите поиск Polza AI.',422);
  return {type:'search',...(note?{note}:{}),text:text.join('\n\n').slice(0,19500),sources,partial:Boolean(data.unresponsive_engines?.length)};
}
function graph(name:string,prompt:string,prefix:string){
  return {
    '3':{class_type:'KSampler',inputs:{cfg:7,denoise:1,latent_image:['5',0],model:['4',0],negative:['7',0],positive:['6',0],
      sampler_name:'euler',scheduler:'normal',seed:randomInt(1,2147483647),steps:24}},
    '4':{class_type:'CheckpointLoaderSimple',inputs:{ckpt_name:name}},
    '5':{class_type:'EmptyLatentImage',inputs:{width:1024,height:1024,batch_size:1}},
    '6':{class_type:'CLIPTextEncode',inputs:{clip:['4',1],text:prompt}},
    '7':{class_type:'CLIPTextEncode',inputs:{clip:['4',1],text:''}},
    '8':{class_type:'VAEDecode',inputs:{samples:['3',0],vae:['4',2]}},
    '9':{class_type:'SaveImage',inputs:{images:['8',0],filename_prefix:prefix}}
  };
}
const running=new Set<string>();
const jobs=new Map<string,{owner:string;origin:string;prefix:string;expires:number}>();
export async function runLocal(owner:string,value:unknown,send=request,search=searchInternet){
  const b=objectValue(value),c=config();
  if(b.confirm!==true)return problem('Подтвердите действие.',400);
  if(running.has(owner))return problem('Дождитесь предыдущего запроса.',409);
  running.add(owner);
  try{
    if(b.action==='search'){
      const input=boundedString(b.prompt,'запрос',2000);
      if(!input.startsWith('https://')&&input.length>500)return problem('Сократите запрос до 500 символов.',400);
      const data=await search(input).catch(()=>problem('Не удалось прочитать страницу. Укажите общедоступный HTTPS-адрес текстовой статьи.'));
      return searchEvidence(data,input);
    }
    if(!c.image||!c.name||!['image','status'].includes(b.action))return problem('Локальный инструмент не настроен.',409);
    for(const [key,item] of jobs)if(item.expires<Date.now())jobs.delete(key);
    if(b.action==='image'){
      const prompt=boundedString(b.prompt,'описание',4000);
      if([...jobs.values()].filter(item=>item.owner===owner).length>=3)return problem('Уже есть три задания. Проверьте их статус.',409);
      const info=await send(c.image,'/object_info/CheckpointLoaderSimple');
      const names=info?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
      if(!Array.isArray(names)||!names.includes(c.name))return problem('ComfyUI не нашёл настроенный checkpoint.',422);
      const id=randomUUID(),prefix='publikator_'+id.replaceAll('-','');
      const result=await send(c.image,'/prompt',{prompt_id:id,client_id:id,prompt:graph(c.name,prompt,prefix)});
      const ref=result?.prompt_id;
      if(typeof ref!=='string'||!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(ref)||jobs.has(ref))return problem('ComfyUI не подтвердил номер задания. Не отправляйте его повторно до проверки очереди.');
      jobs.set(ref,{owner,origin:c.image,prefix,expires:Date.now()+3600000});
      return {type:'pending',id:ref};
    }
    const id=boundedString(b.job,'задание',80),job=jobs.get(id);
    if(!job||job.owner!==owner||job.origin!==c.image)return problem('Нет активного задания с этим номером.',404);
    const history=await send(c.image,'/history/'+id);
    const entry=history?.[id];
    if(entry?.status?.status_str==='error'){jobs.delete(id);return problem('ComfyUI сообщил об ошибке генерации.');}
    if(!entry?.status?.completed)return {type:'pending',id};
    const outputs=entry.outputs?.['9']?.images;
    const out=outputs?.[0];
    if(entry.status.status_str!=='success'||entry.prompt?.[1]!==id||entry.prompt?.[2]?.['9']?.inputs?.filename_prefix!==job.prefix||
      !Array.isArray(outputs)||outputs.length!==1||out?.type!=='output'||out?.subfolder!==''||
      typeof out?.filename!=='string'||!new RegExp('^'+job.prefix+'_[0-9]{5,}_[.]png$').test(out.filename))return problem('ComfyUI вернул неподтверждённое изображение.');
    const data=await send(c.image,'/view?'+new URLSearchParams({filename:out.filename,subfolder:'',type:'output'}),undefined,true);
    const result=await studioImage(data);
    jobs.delete(id);return result;
  }finally{running.delete(owner);}
}
