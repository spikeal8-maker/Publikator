import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {z} from 'zod';
import {config} from './config.js';
import {encryptJson,decryptJson} from './crypto.js';
import {id,db} from './db.js';
import {OwnerAutomationError,assertOwnerActor,digest,type OwnerActor} from './owner-automation.js';
import {aiRequest,getAiConnection,listAiConnections,POLZA_URL} from './owner-ai-providers.js';
import {polzaImageBytes} from './owner-ai-web.js';
import {studioImage} from './owner-ai-studio.js';

const problem=(text:string,status=400):never=>{throw new OwnerAutomationError('PORTRAIT',text,status);};
const file=(owner:string)=>path.join(config.dataDir,'.portrait-'+digest(owner)+'.enc');
const shape=z.object({revision:z.string(),photo:z.string()});
const model='google/gemini-3.1-flash-image-preview';
function session(actor:OwnerActor){
  assertOwnerActor(actor);
  if(actor.kind!=='session')problem('Личное фото доступно только владельцу в чате.',403);
}
function stored(owner:string){
  const filename=file(owner);
  if(!fs.existsSync(filename))return null;
  try{return shape.parse(decryptJson(fs.readFileSync(filename,'utf8')));}
  catch{return problem('Не удалось открыть личное фото.',409);}
}
function check(owner:string,revision:string){
  const p=stored(owner);
  if((p?.revision||'')!==revision)problem('Фото изменилось. Откройте «Моё фото» заново.',409);
  return p;
}
function provider(owner:string){
  const profile=listAiConnections(owner).find(x=>x.provider==='compatible'&&x.enabled&&x.hasKey&&x.accessMode==='OWNER_TOOLS'&&x.baseUrl===POLZA_URL);
  if(!profile)return problem('Нужна Polza AI с ключом и доступом к действиям.',409);
  return getAiConnection(owner,profile.id);
}
export function portraitState(actor:OwnerActor){
  session(actor);
  const p=stored(actor.ownerId);
  let available=true;
  try{provider(actor.ownerId);}catch{available=false;}
  return {revision:p?.revision||'',photo:p?.photo||'',available,model,
    accounts:db.prepare('SELECT id,name,platform FROM social_accounts WHERE enabled=1 ORDER BY name,id').all()};
}
export async function savePortrait(actor:OwnerActor,revision:string,input:Buffer){
  session(actor);
  check(actor.ownerId,revision);
  let bytes:Buffer;
  try{
    const img=sharp(input,{failOn:'error',limitInputPixels:32000000});
    const meta=await img.metadata();
    if(!['jpeg','png','webp'].includes(meta.format||'')||(meta.pages||1)!==1||Math.min(meta.width||0,meta.height||0)<128)throw Error();
    bytes=await img.rotate().resize(1280,1280,{fit:'inside',withoutEnlargement:true})
      .flatten({background:'white'}).jpeg({quality:91}).toBuffer();
  }catch{return problem('Выберите один снимок JPG, PNG или WebP от 128 пикселей и до 32 Мп.');}
  session(actor);
  check(actor.ownerId,revision);
  const next=id('portrait'),target=file(actor.ownerId),temp=target+'.'+next;
  try{
    fs.writeFileSync(temp,encryptJson({revision:next,photo:bytes.toString('base64')}),{mode:0o600,flag:'wx'});
    fs.renameSync(temp,target);
  }finally{fs.rmSync(temp,{force:true});}
  return portraitState(actor);
}
export function removePortrait(actor:OwnerActor,revision:string){
  session(actor);
  if(!revision||!check(actor.ownerId,revision))return problem('Личное фото не найдено.',404);
  fs.unlinkSync(file(actor.ownerId));
  return portraitState(actor);
}
export const portraitSchema=z.object({
  revision:z.string().min(1).max(100),consent:z.literal(true),
  format:z.enum(['image','post','short','story']),
  accounts:z.array(z.string().min(1).max(128)).max(20),
  time:z.string().max(80)
}).strict();
type Portrait=z.infer<typeof portraitSchema>;
export function portraitTargets(actor:OwnerActor,p:Portrait){
  session(actor);
  if(!check(actor.ownerId,p.revision))problem('Сохраните фото в профиле.');
  provider(actor.ownerId);
  const post=p.format==='post';
  if(!post&&(p.time||p.accounts.length))problem('Этот формат можно подготовить только в чате.');
  if(new Set(p.accounts).size!==p.accounts.length)problem('Выберите каждый канал один раз.');
  return p.accounts.map(account=>{
    const row=db.prepare('SELECT id,name FROM social_accounts WHERE id=? AND enabled=1').get(account) as {id:string,name:string}|undefined;
    return row||problem('Канал недоступен. Проверьте получателя.',409);
  });
}
export async function drawPortrait(owner:string,p:Portrait,prompt:string,signal:AbortSignal,transport=aiRequest){
  const c=provider(owner),photo=check(owner,p.revision)?.photo;
  if(!photo||p.consent!==true)return problem('Подтвердите выбранное фото.');
  const vertical=p.format==='short'||p.format==='story';
  const r=await transport(c,'/media',{model,input:{
    prompt:'Фотореалистичный снимок. Сохрани внешность человека с референса, черты лица, возраст и пропорции. Не добавляй надписей. '+prompt,
    aspect_ratio:vertical?'9:16':'1:1',image_resolution:'1K',
    images:[{type:'base64',data:'data:image/jpeg;base64,'+photo}]
  },async:false,response_format:'b64_json'},signal);
  signal.throwIfAborted();
  check(owner,p.revision);
  const image=r?.data?.[0]??r?.data;
  if(r?.status!=='completed'||r.warnings?.length)return problem('Модель не подтвердила обработку фото. Проверьте заказ в Polza AI.',502);
  const result=await studioImage(image?.b64_json?Buffer.from(image.b64_json,'base64'):await polzaImageBytes(image?.url));
  if(vertical){
    const meta=await sharp(Buffer.from(result.data,'base64')).metadata();
    if(!meta.width||!meta.height||Math.abs(meta.width/meta.height-9/16)>0.04)problem('Модель не вернула вертикальное изображение.',502);
  }
  return {...result,model};
}
export async function dictate(actor:OwnerActor,mime:string,bytes:Buffer,transport=aiRequest){
  session(actor);
  if(!['audio/webm','audio/ogg','audio/mp4','audio/m4a','audio/wav'].includes(mime)||!bytes.length)
    return problem('Нужна запись WebM, Ogg, WAV или M4A.');
  const c=provider(actor.ownerId);
  const r=await transport(c,'/audio/transcriptions',{model:'openai/whisper-large-v3-turbo',
    file:'data:'+mime+';base64,'+bytes.toString('base64'),language:'ru'});
  session(actor);
  if(typeof r?.text!=='string'||!r.text.trim())return problem('Не удалось разобрать речь. Попробуйте ещё раз.');
  return {text:r.text.trim().slice(0,6000)};
}
