import fs from 'node:fs';
import path from 'node:path';
import {Readable} from 'node:stream';
import {z} from 'zod';
import {config} from '../config.js';
import {db,id,nowIso,event} from '../db.js';
import {decryptJson,encryptJson} from '../crypto.js';
import {AgentRegistryError} from '../agent-registry-error.js';
import {assertEffectiveAgentGrant,type VerifiedAgentIdentity} from '../agent-grant-acl.js';
import {beginRuntimeActivity} from '../runtime-gate.js';
import {listAiConnections,POLZA_URL} from '../owner-ai-providers.js';
import {calendarTime,prepareEditorialContent} from '../owner-ai-editorial.js';
import {canonicalJson,digest,OwnerAutomationError} from '../owner-automation.js';
import {saveImageVersioned,saveVideoVersioned} from '../media.js';
import {proposalTime} from './calendar.js';
import {createScopedAgentDraft} from './agent-text-drafts.js';

const operation='chatgptEditorial';
const settingsFile=()=>path.join(config.dataDir,'.chatgpt-editorial.json');
const choice=z.object({mode:z.enum(['off','daily','unlimited']),limit:z.number().int().min(1).max(10000),connectionId:z.string().max(128),confirm:z.literal(true)}).strict();
type Policy={mode:string,limit:number,connectionId:string,revision:number,binding:string,nonce:string};
const unavailable=():never=>{throw new AgentRegistryError('POLICY_DENIED','Владелец должен включить автозадачи для этого подключения в настройках ИИ.',403);};
function binding(){
  const agentId=process.env.PUBLIKATOR_CHATGPT_AGENT_ID;
  if(!agentId)return '';
  const row=db.prepare("SELECT p.token_version,g.grant_version FROM agent_principals p JOIN agent_grants g ON p.id=g.agent_id WHERE p.id=? AND p.status='ACTIVE' AND p.owner_admin_id='owner' AND p.client_kind='chatgpt'").get(agentId);
  return row?digest(JSON.stringify([agentId,row])):'';
}
function profiles(){
  return listAiConnections('owner').filter(c=>c.enabled&&c.hasKey&&c.accessMode==='OWNER_TOOLS'&&c.baseUrl===POLZA_URL&&c.provider==='compatible');
}
function readPolicy():Policy|null{
  try{
    const p=decryptJson<Policy>(fs.readFileSync(settingsFile(),'utf8'));
    if(!p.binding||binding()!==p.binding||!['daily','unlimited'].includes(p.mode))return null;
    return profiles().some(c=>c.id===p.connectionId&&p.revision===c.revision)?p:null;
  }catch{return null;}
}
export function taskSettings(){
  const p=readPolicy();
  return {mode:p?.mode||'off',limit:p?.limit||3,connectionId:p?.connectionId||'',available:!!binding(),
    models:profiles().map(c=>({id:c.id,name:c.name,model:c.model}))};
}
export function setTaskSettings(raw:unknown){
  const checked=choice.safeParse(raw);
  if(!checked.success)throw new OwnerAutomationError('INVALID_TASK_SETTINGS','Проверьте режим, лимит и подтверждение.');
  const {mode,connectionId,limit}=checked.data;
  if(mode==='off'){fs.rmSync(settingsFile(),{force:true});return taskSettings();}
  const current=binding(),c=profiles().find(c=>c.id===connectionId);
  if(!current||!c)throw new OwnerAutomationError('UNAVAILABLE','Подключите ChatGPT и Polza AI с доступом к действиям.');
  const nonce=id('policy');
  const file=settingsFile()+'.'+nonce;
  try{
    fs.writeFileSync(file,encryptJson({mode,limit,connectionId,revision:c.revision,binding:current,nonce}),{flag:'wx',mode:0o600});
    fs.renameSync(file,settingsFile());
  }finally{fs.rmSync(file,{force:true});}
  return taskSettings();
}

const identifier=z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
export const taskSchema=z.object({
  projectId:identifier,targetAccountIds:z.array(identifier).min(1).max(20),
  message:z.string().trim().min(3).max(6000),confirmCosts:z.literal(true),idempotencyKey:identifier,
  media:z.enum(['text','image','speech','image_speech','video','video_speech']),
  scheduledAt:z.string().datetime({offset:true}).optional()
}).strict();
export const lookupSchema=z.object({projectId:identifier,idempotencyKey:identifier}).strict();
type Input=z.infer<typeof taskSchema>;
type Identity=VerifiedAgentIdentity;
const active=new Map<string,{stage:string,work?:Promise<void>,controller:AbortController}>();
function authorize(who:Identity,input:Input){
  const p=readPolicy();
  if(!p||who.agentId!==process.env.PUBLIKATOR_CHATGPT_AGENT_ID)return unavailable();
  assertEffectiveAgentGrant({...who,requiredScope:'posts:read',projectId:input.projectId});
  for(const accountId of input.targetAccountIds){
    assertEffectiveAgentGrant({...who,requiredScope:'posts:write',projectId:input.projectId,accountId});
    if(!db.prepare('SELECT 1 FROM social_accounts WHERE enabled=1 AND id=?').get(accountId))return unavailable();
  }
  return p;
}
function taskKey(who:Identity,input:z.infer<typeof lookupSchema>){
  return digest(JSON.stringify([who.agentId,input.projectId,input.idempotencyKey]));
}
function receipt(who:Identity,key:string){
  return db.prepare('SELECT canonical_payload_hash AS hash,post_id AS postId,phase FROM agent_operation_receipts WHERE agent_id=? AND operation_name=? AND idempotency_key_hash=?').get(who.agentId,operation,key) as {hash:string,postId:string|null,phase:string}|undefined;
}
const recoveryStages=new Set(['Подготовка','Подбираю инструменты','Составляю поисковый запрос','Ищу источники',
  'Готовлю текст и сценарий','Готовлю ролик','Рисую обложку','Озвучиваю текст','Ожидаю видео','Получаю видео',
  'Сохраняю результат','Проверяю результат','Собираю MP4','Проверяю MP4','Сохранение черновика','Проверка прав и версии']);
export function readTask(who:Identity,input:z.infer<typeof lookupSchema>){
  assertEffectiveAgentGrant({...who,requiredScope:'posts:read',projectId:input.projectId});
  const key=taskKey(who,input),row=receipt(who,key);
  if(!row)throw new AgentRegistryError('NOT_FOUND','Задача не найдена в этом проекте.',404);
  if(row.postId)assertEffectiveAgentGrant({...who,requiredScope:'posts:read',projectId:input.projectId,postId:row.postId});
  const phase=row.phase==='CLAIMED'&&!active.has(key)?'RECOVERY_NEEDED':row.phase;
  const stopped=phase==='RECOVERY_NEEDED'?db.prepare(`SELECT safe_summary AS summary FROM agent_activity_events
    WHERE agent_id=? AND request_id=? AND operation_id=? AND stage='RECOVERY_NEEDED' ORDER BY sequence DESC LIMIT 1`)
    .get(who.agentId,'req_'+key,operation) as {summary:string}|undefined:undefined;
  const last=stopped?.summary.replace(/^Остановка на этапе «(.+)»\.$/,'$1');
  return {phase,postId:row.postId,proposedAtUtc:row.postId?proposalTime(row.postId):null,stage:active.get(key)?.stage??(last&&recoveryStages.has(last)?last:undefined),
    message:phase==='CLAIMED'?'Проверьте эту же задачу через 10 секунд. Не запускайте новую.':
      phase==='COMPLETED'?'Черновик готов. Прочитайте его через publikator_get_publication.':
      'Задача не завершена. Проверьте журнал и оплаченные заказы перед повтором.'};
}
export async function stopEditorialJobs(){
  for(const job of active.values())job.controller.abort();
  await Promise.allSettled([...active.values()].map(j=>j.work));
}

export function queueTask(who:Identity,input:Input,generate=prepareEditorialContent){
  const key=taskKey(who,input),hash=digest(canonicalJson(input));
  const existing=receipt(who,key);
  if(existing){
    if(existing.hash!==hash)throw new AgentRegistryError('CONFLICT','Ключ занят другой задачей.',409);
    return readTask(who,input);
  }
  const policy=authorize(who,input);
  if(new Set(input.targetAccountIds).size!==input.targetAccountIds.length)throw new AgentRegistryError('DUPLICATE','Укажите каждый канал один раз.',422);
  let when:string|undefined;
  try{
    when=input.scheduledAt?new Date(input.scheduledAt).toISOString():calendarTime(input.message)?.iso;
    if(when&&Date.parse(when)<=Date.now())throw Error('past');
  }catch{throw new AgentRegistryError('TIME','Укажите одно будущее время с часовым поясом.',422);}
  const release=beginRuntimeActivity();
  const controller=new AbortController(),signal=AbortSignal.any([controller.signal,AbortSignal.timeout(720000)]);
  const job:{stage:string,controller:AbortController,work?:Promise<void>}={controller,stage:'Подготовка'};
  function step(stage:string){
    signal.throwIfAborted();
    if(authorize(who,input).nonce!==policy.nonce)unavailable();
    job.stage=stage;
  }
  const mark=(phase:string,postId:string|null,version?:number)=>{
    const stamp=nowIso();
    const result=phase==='COMPLETED'?JSON.stringify({postId,contentVersion:version,status:'DRAFT'}):null;
    const updated=db.prepare("UPDATE agent_operation_receipts SET phase=?,post_id=?,result_json=?,updated_at=? WHERE agent_id=? AND operation_name=? AND idempotency_key_hash=? AND phase='CLAIMED'")
      .run(phase,postId,result,stamp,who.agentId,operation,key);
    if(!updated.changes)throw Error('receipt');
    if(phase==='RECOVERY_NEEDED'){
      const label=job.stage.split(' · ')[0]!;
      const safe=recoveryStages.has(label)?label:'Подготовка';
      db.prepare(`INSERT INTO agent_activity_events
        (event_id,agent_id,actor_type,origin,request_id,operation_id,post_id,grant_version,stage,outcome,safe_summary,occurred_at)
        VALUES (?,?,'AGENT','MCP',?,?,?,?,'RECOVERY_NEEDED','FAILED',?,?)`).run(id('evt'),who.agentId,'req_'+key,operation,postId,who.grantVersion,'Остановка на этапе «'+safe+'».',stamp);
    }
    if(phase==='COMPLETED')db.prepare(`INSERT INTO agent_activity_events
      (event_id,agent_id,actor_type,origin,request_id,operation_id,post_id,grant_version,stage,outcome,safe_summary,occurred_at)
      VALUES (?,?,'AGENT','MCP',?,?,?,?,'COMPLETED','SUCCEEDED',?,?)`).run(id('evt'),who.agentId,'req_'+key,operation,postId,who.grantVersion,'Подготовлен черновик с помощью ИИ. Отправка выключена.',stamp);
  };
  try{
    db.transaction(()=>{
      step(job.stage);
      if(policy.mode==='daily'){
        const start=new Date(Math.floor((Date.now()+10800000)/86400000)*86400000-10800000).toISOString();
        const used=db.prepare('SELECT COUNT(*) AS n FROM agent_operation_receipts WHERE agent_id=? AND operation_name=? AND created_at>=?').get(who.agentId,operation,start) as {n:number};
        if(used.n>=policy.limit)throw new AgentRegistryError('RATE_LIMITED','Достигнут суточный лимит автозадач по Москве.',429);
      }
      const stamp=nowIso();
      db.prepare(`INSERT INTO agent_operation_receipts(receipt_id,agent_id,operation_name,idempotency_key_hash,canonical_payload_hash,phase,created_at,updated_at)
        VALUES(?,?,?,?,?,'CLAIMED',?,?)`).run(id('arec'),who.agentId,operation,key,hash,stamp,stamp);
    }).immediate();
  }catch(e){release();throw e;}
  active.set(key,job);
  async function run(){
    let postId:string|null=null;
    try{
      const data=await generate('owner',{connectionId:policy.connectionId,message:input.message,idempotencyKey:key,confirmCosts:true},signal,step,undefined,false,{
        image:input.media.startsWith('image'),speech:input.media.includes('speech'),video:input.media.startsWith('video')
      });
      if(!data.complete)throw Error('missing media');
      step('Сохранение черновика');
      const draft=db.transaction(()=>{
        const saved=createScopedAgentDraft(()=>who,{projectId:input.projectId,targetAccountIds:input.targetAccountIds,
          internalTitle:data.title.slice(0,160),bodyPlain:data.body,contentFormat:'TEXT_ONLY',publicationKind:'FEED',mediaAssetIds:[]},'ai:'+key,'MCP');
        if(saved.replay)throw Error('Existing draft');
        mark('CLAIMED',saved.data.postId);
        return saved.data;
      }).immediate();
      postId=draft.postId;
      let version=draft.contentVersion;
      const check=()=>{
        step('Проверка прав и версии');
        assertEffectiveAgentGrant({...who,requiredScope:'posts:write',postId:draft.postId,projectId:input.projectId});
        const current=db.prepare(`SELECT 1 FROM posts p JOIN agent_draft_ownership o ON o.post_id=p.id
          WHERE p.id=? AND p.status='DRAFT' AND p.schedule_mode='MANUAL' AND o.agent_id=? AND p.content_version=?`).get(postId,who.agentId,version);
        if(!current)throw Error('Draft changed');
      };
      if(data.attachment){
        const guard={actorSource:'agent_api' as const,beforeCommit:check};
        const saved=data.attachment.kind==='video'?
          await saveVideoVersioned(draft.postId,'film.mp4',Readable.from(data.attachment.data),version,guard):
          await saveImageVersioned(draft.postId,'cover.jpg',data.attachment.data,version,guard);
        version=saved.contentVersion;
      }
      db.transaction(()=>{
        check();
        if(when){
          if(Date.parse(when)<=Date.now())throw Error('Missed scheduled time');
          // Scoped agents cannot change MANUAL or authorize delivery. Project the proposal
          // only while this exact draft revision is current.
          event({postId:draft.postId,type:'editorial_time_proposed',
            message:'ChatGPT предложил время в календаре. Отправка выключена.',
            data:{at:when,version}});
        }
        mark('COMPLETED',postId,version);
      }).immediate();
    }catch{
      mark('RECOVERY_NEEDED',postId);
    }finally{active.delete(key);release();}
  }
  job.work=run().catch(()=>{ /* A durable CLAIMED row without a running job never causes a retry. */ });
  return readTask(who,input);
}
