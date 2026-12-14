import { z } from 'zod';
import { db, type Platform } from './db.js';
import { decryptJson } from './crypto.js';
import { digest, OwnerAutomationError, withOwnerReceipt, type OwnerActor } from './owner-automation.js';
import { cardLayout } from './series-layout.js';
import { saveImageVersioned } from './media.js';
import { PLATFORM_CAPABILITIES } from './platforms/capabilities.js';
import { platformPreviews } from './platform-preview.js';
import type { MediaChoice } from './owner-ai-catalog.js';

const key=z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
export const seriesOptions=z.object({
  count:z.number().int().min(2).max(10),
  through:z.number().int().min(0).max(10).optional(),
  projectId:key.optional(),targetAccountIds:z.array(key).min(1).max(10).optional(),
  resume:key.optional()
}).strict();
type Options=z.infer<typeof seriesOptions>;
type Target={id:string,name:string,platform:Platform};
type Research={sources:{title:string,url:string}[],material:string,searchNote:string};
type Services={
  request:{connectionId:string,revision:number,chatModel:string|null,message:string,image:unknown};
  targets:()=>{project:any,targets:any[]};
  sources:()=>Promise<Research>;
  images:()=>Promise<MediaChoice[]>;
  ask:(prompt:string,data:unknown)=>Promise<any>;
  studio:(options:Record<string,unknown>)=>Promise<any>;
};
const slideSchema=z.object({
  headline:z.string().trim().min(1).max(58),
  caption:z.string().trim().min(1).max(122),
  scene:z.string().trim().min(5).max(950)
});
type Plan={
  count:number,projectId:string,targets:Target[],image:MediaChoice,slides:z.infer<typeof slideSchema>[],
  title:string,captions:Record<string,string>,sources:Research['sources'],connectionId:string,revision:number
};
type Draft={postId:string,version:number,target:Target};
function stop(message:string):never {throw new OwnerAutomationError('SERIES',message,409);}
function resolve(services:Services,options:Options){
  const selected=options.targetAccountIds;
  if(!!selected!==!!options.projectId)stop('Укажите и проект, и список получателей.');
  const selection=selected ? {project:db.prepare('SELECT id FROM projects WHERE id=?').get(options.projectId),
    targets:selected.map(id=>db.prepare('SELECT id,name,platform FROM social_accounts WHERE enabled=1 AND id=?').get(id))} : services.targets();
  const targets=selection.targets as Target[];
  if(!selection.project||!targets.length||targets.length>10||targets.some(t=>!t)||new Set(targets.map(t=>t.id)).size!==targets.length)
    stop('Выберите проект и от 1 до 10 разных подключённых получателей по точным названиям.');
  for(const t of targets){
    const c=PLATFORM_CAPABILITIES[t.platform];
    if(!['telegram','vk','max'].includes(t.platform)||!c.supportsCarousel||options.count>(c.maxMediaPerPublication??10))
      stop('Проверьте поддержку серии и число карточек для выбранных площадок.');
  }
  return {projectId:(selection.project as {id:string}).id,targets};
}

async function prepare(services:Services, options:Options):Promise<Plan>{
  const {projectId,targets}=resolve(services,options);
  const images=await services.images();
  if(!images.length)stop('Выберите модель для иллюстраций.');
  const {sources,material,searchNote}=await services.sources();
  if(searchNote&&!sources.length)stop('Поиск не подтвердил источники. Добавьте материал к заданию.');
  const platforms=[...new Set(targets.map(t=>t.platform))];
  const limits=Object.fromEntries(platforms.map(p=>{
    const rules=PLATFORM_CAPABILITIES[p].textRules;
    return [p,rules.captionMaxChars??rules.maxChars??20000];
  }));
  const result=await services.ask(
    'Ты русскоязычный редактор. Сделай серию из count карточек. Первая задаёт вопрос, затем механизм и пример, в конце вывод. '+
    'Пиши конкретно. Если есть источники, бери факты из них. Не выдумывай факты и ссылки. Не сообщай о публикации. '+
    'Для каждой запрошенной платформы нужна своя подпись. Telegram — короткая подводка к альбому, MAX — история с вопросом, VK — подробный разбор с абзацами. '+
    'Без разметки, в пределах limits с запасом на ссылку. Для каждого кадра дай разную сцену в едином стиле без надписей, по центру. '+
    'JSON {"title":"тема","imageModel":"из списка","captions":{"vk":"...","max":"...","telegram":"..."},'+
    '"slides":[{"headline":"до 58 знаков","caption":"до 122 знаков","scene":"описание иллюстрации"}]}.',
    {message:services.request.message,material,count:options.count,limits,images:images.map(m=>m.model)});
  const validated=z.object({title:z.string().trim().min(1).max(180),slides:z.array(slideSchema).length(options.count)}).safeParse(result);
  if(!validated.success)stop('Модель не подготовила нужное число коротких карточек. Заказы изображений не отправлены.');
  const captions:Record<string,string>={};
  for(const p of platforms){
    let body=typeof result.captions?.[p]==='string'?result.captions[p].trim():'';
    if(!body)stop('Нет текста для '+p+'. Изображения не заказаны.');
    if(sources.length && !body.includes(sources[0]!.url))body+='\n\n'+sources[0]!.url;
    if(body.length>limits[p]!)stop('Подпись слишком длинная для '+p+'. Изображения не заказаны.');
    captions[p]=body;
  }
  const image=images.find(m=>m.model===result.imageModel)??images[0]!;
  return {...validated.data,captions,targets,projectId,count:options.count,image,sources,
    connectionId:services.request.connectionId,revision:services.request.revision};
}

function verify(d:Draft,count:number){
  const row=db.prepare(`SELECT content_version,status,schedule_mode,
    (SELECT COUNT(*) FROM media WHERE post_id=posts.id) AS n,
    (SELECT group_concat(account_id) FROM post_targets WHERE post_id=posts.id AND enabled=1) AS dest
    FROM posts WHERE id=?`).get(d.postId) as any;
  if(!row||row.status!=='DRAFT'||row.schedule_mode!=='MANUAL'||row.content_version!==d.version||row.dest!==d.target.id||row.n!==count)
    stop('Черновик или получатель изменился. Откройте публикацию и проверьте её перед продолжением.');
}

// The identity is bound to the authenticated actor. The same receipt cannot be used from another key.
export async function buildSeries(actor:OwnerActor,options:Options,requestKey:string,
  execute:(actor:OwnerActor,name:string,input:unknown)=>Promise<any>,step:(s:string)=>void,services:Services){
  if(options.through!==undefined&&options.through>options.count)stop('Номер последней карточки превышает размер серии.');
  const job=options.resume??requestKey;
  const prefix='series:'+digest(actor.actorId+':'+job);
  const scope={...services.request,count:options.count,projectId:options.projectId??null,targets:options.targetAccountIds??null};
  let plan:Plan;
  if(options.resume){
    const row=db.prepare("SELECT result_encrypted FROM owner_automation_receipts WHERE actor_id=? AND operation='series.plan' AND request_key_hash=? AND status='COMPLETED'")
      .get(actor.actorId,digest(prefix)) as any;
    if(!row)stop('Сохранённый план серии не найден для этого подключения.');
    plan=decryptJson<Plan>(row.result_encrypted);
    if(plan.count!==options.count||plan.connectionId!==services.request.connectionId||plan.revision!==services.request.revision)
      stop('Укажите исходную модель и количество карточек.');
  }else{
    plan=await withOwnerReceipt(actor,'series.plan',scope,prefix,()=>prepare(services,options));
  }
  const drafts:Draft[]=[];
  const max=options.through??plan.count;
  const assertTargets=()=>{
    for(const t of plan.targets)if(!db.prepare('SELECT 1 FROM social_accounts WHERE id=? AND platform=? AND name=? AND enabled=1').get(t.id,t.platform,t.name))
      stop('Получатель изменился или отключён. Проверьте подключения.');
  };
  step('Сохраняю версии для площадок');
  assertTargets();
  for(const [index,t] of plan.targets.entries()){
    const response=await execute(actor,'publikator_create_post',{projectId:plan.projectId,title:plan.title+' · '+t.platform.toUpperCase(),
      body:plan.captions[t.platform],contentFormat:'MEDIA',targetAccountIds:[t.id],idempotencyKey:prefix+':post:'+index});
    if(response.status!==201||!response.data?.id)stop('Создание черновика не подтверждено. Проверьте публикации.');
    drafts.push({postId:response.data.id,version:response.data.content_version??response.data.contentVersion??1,target:t});
  }
  let completed=0;
  for(const [i,slide] of plan.slides.entries()){
    const slideKey=prefix+':slide:'+i;
    if(i>=max&&!db.prepare("SELECT 1 FROM owner_automation_receipts WHERE actor_id=? AND operation='series.slide' AND request_key_hash=? AND status='COMPLETED'").get(actor.actorId,digest(slideKey)))break;
    const label='Карточка '+(i+1)+' из '+plan.count;
    step(label);
    const saved=await withOwnerReceipt(actor,'series.slide',{index:i,drafts},slideKey,async()=>{
      assertTargets();
      drafts.forEach(d=>verify(d,i));
      const layouts=new Map<boolean,Awaited<ReturnType<typeof cardLayout>>>();
      for(const d of drafts){
        const tall=d.target.platform==='vk';
        if(!layouts.has(tall))layouts.set(tall,await cardLayout(slide,i,plan.count,tall));
      }
      step(label);
      const model=plan.image;
      const image=await services.studio({connectionId:model.connectionId,expectedRevision:model.revision,action:'image',
        confirm:true,model:model.model,mediaModel:model.model,size:'1536x1024',
        prompt:'Editorial illustration, rich teal shadows, warm light and vivid colors. Centered subject, no text, no labels. '+slide.scene});
      if(image?.type!=='image'||!image.data)stop('Проверьте заказ изображения у поставщика. Повторное списание заблокировано.');
      const versions:number[]=[];
      for(const d of drafts){
        const data=await layouts.get(d.target.platform==='vk')!(Buffer.from(image.data,'base64'));
        step(label);
        const result=await saveImageVersioned(d.postId,'card-'+String(i+1).padStart(2,'0')+'.jpg',data,d.version,{
          actorSource:'manual',beforeCommit(){step(label);assertTargets();verify(d,i);}
        });
        if(result.contentVersion===d.version)stop('Повторяющееся изображение. Проверьте черновик.');
        versions.push(result.contentVersion);
      }
      return {versions};
    });
    drafts.forEach((d,j)=>{d.version=saved.versions[j];});
    completed++;
  }
  step('Проверяю черновики');
  const posts=drafts.map(d=>{
    verify(d,completed);
    const view=platformPreviews(d.postId).find(p=>p.enabled&&p.accountId===d.target.id);
    return {id:d.postId,name:d.target.name,platform:d.target.platform,version:d.version,body:plan.captions[d.target.platform],
      media:view?.media.map(m=>({url:m.url,width:m.width,height:m.height})),issues:view?.issues};
  });
  const primary=posts.length===1?posts[0]:undefined;
  const complete=completed===plan.count;
  const text=[plan.title+' · '+completed+' из '+plan.count+' карточек. Черновики без даты и отправки.',
    ...posts.map(p=>p.name+'\n'+p.body),...plan.sources.slice(1).map(s=>s.url)].join('\n\n');
  return {job,complete,completed,count:plan.count,posts,postId:complete?primary?.id:undefined,version:primary?.version,
    visual:plan.slides.map(s=>s.headline).join(' · '),text,media:[],sources:plan.sources,scheduled:false,attached:completed>0};
}
