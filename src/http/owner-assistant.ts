import { changeCosts, ownerCosts } from '../owner-costs.js';
import {z as schema} from 'zod';
import {portraitState,removePortrait,savePortrait,dictate} from '../owner-ai-portrait.js';
import {taskSettings,setTaskSettings} from './chatgpt-editorial.js';
import {assembleFilm,awaitFilm} from '../owner-ai-film.js';
import {mediaCatalog} from '../owner-ai-catalog.js';
import {localOptions,runLocal} from '../owner-ai-local-tools.js';
import { runStudio } from '../owner-ai-studio.js';
import { composePostText } from '../owner-ai-composer.js';
import { changeDraftSchema, collectOwnerConsoleStatus, prepareOwnerChangeDraft } from '../owner-console.js';
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { db, nowIso } from '../db.js';
import { config } from '../config.js';
import { authenticateOwnerKey, createOwnerAutomationKey, listOwnerAutomationKeys, revokeOwnerAutomationKey, sessionActor, safeOutput, OwnerAutomationError, objectValue, boundedString, type OwnerActor } from '../owner-automation.js';
import { ownerMutationOriginMatches } from './security.js';
import { listAiConnections, saveAiConnection, saveVerifiedAiConnection, getAiConnection, listAiModels, discoverAiModels, updateAiConnectionAccess } from '../owner-ai-providers.js';
import { availableChatTools, createAiThread, listAiThreads, getAiThread, startAiRun, getAiRun, stopAiRun, testAiConnection, recoverInterruptedAiRuns, stopAllAiRuns } from '../owner-ai-chat.js';
import { generatedFile, stageOwnerUpload, cleanupOwnerUploads } from '../owner-ai-uploads.js';
import type { createOwnerTools } from '../owner-tools.js';

type Registry=ReturnType<typeof createOwnerTools>;
const keyRequests=new Map<string,{at:number,count:number}>();
function fail(reply:FastifyReply,error:unknown):any {
  if(error instanceof OwnerAutomationError)return reply.code(error.status).send({error:{code:error.code,message:error.message}});
  return reply.code(500).send({error:{code:'ASSISTANT_ERROR',message:'Не удалось выполнить действие. Проверьте журнал приложения.'}});
}
function owner(request:FastifyRequest,mutation=false):OwnerActor {
  const actor=sessionActor(request);
  if(mutation&&!ownerMutationOriginMatches(request))throw new OwnerAutomationError('INVALID_ORIGIN','Требуется запрос из интерфейса Publikator.',403);
  return actor;
}
export async function registerOwnerAssistant(app:FastifyInstance,registry:Registry,chatgpt?:{url:string;agentId:string}|null):Promise<void> {
  recoverInterruptedAiRuns();
  db.prepare("UPDATE owner_ai_uploads SET state='BROKEN' WHERE state='WRITING'").run();
  await cleanupOwnerUploads();
  app.addHook('onClose',async()=>{await stopAllAiRuns();});
  app.get('/api/assistant/status',async(req,reply)=>{try{owner(req);return {enabled:true,role:'OWNER_ADMIN',mcpPath:'/mcp',mcpUrl:(config.publicBaseUrl||'http://127.0.0.1:8080')+'/mcp',authentication:'owner-issued bearer key',oauthAvailable:Boolean(chatgpt),chatgptMcpUrl:chatgpt?.url??null,chatgptAgentId:chatgpt?.agentId??null,tools:registry.tools.map(t=>({name:t.name,description:t.description,readOnly:t.readOnly})),chatTools:availableChatTools(registry,true).map(t=>t.name),operationCount:registry.operations.size,cloudClientConnectionVerified:false};}catch(e){return fail(reply,e);}});
  app.get('/api/assistant/connections',async(req,reply)=>{try{const a=owner(req);return {connections:listAiConnections(a.ownerId)};}catch(e){return fail(reply,e);}});
  app.get<{Params:{id:string}}>('/api/assistant/generated/:id',async(req,reply)=>{
    try{
      const data=generatedFile(owner(req),req.params.id);
      if(!data)return reply.code(404).send({error:{message:'Срок хранения файла истёк.'}});
      return reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff')
        .header('Cross-Origin-Resource-Policy','same-origin').type(data.mime).send(data.stream);
    }catch(e){return fail(reply,e);}
  });
  app.get('/api/assistant/portrait',async(req,reply)=>{
    try{return reply.header('Cache-Control','private, no-store').send(portraitState(owner(req)));}catch(e){return fail(reply,e);}
  });
  const revision=(req:FastifyRequest)=>String(req.headers['x-portrait-revision']||'');
  async function single(req:FastifyRequest,limit:number){
    const part=await req.file({limits:{fileSize:limit,files:1,parts:2}});
    if(!part)throw new OwnerAutomationError('FILE_REQUIRED','Выберите файл.');
    const bytes=await part.toBuffer().catch(()=>{throw new OwnerAutomationError('LARGE','Файл слишком большой.',413);});
    if(part.file.truncated)throw new OwnerAutomationError('LARGE','Файл слишком большой.',413);
    return {mime:part.mimetype,bytes};
  }
  app.put('/api/assistant/portrait',{bodyLimit:9*1024*1024},async(req,reply)=>{
    try{
      const a=owner(req,true);
      reply.header('Cache-Control','private, no-store');
      return await savePortrait(a,revision(req),(await single(req,8*1024*1024)).bytes);
    }catch(e){return fail(reply,e);}
  });
  app.delete('/api/assistant/portrait',async(req,reply)=>{
    try{return removePortrait(owner(req,true),revision(req));}catch(e){return fail(reply,e);}
  });
  app.post('/api/assistant/dictate',{bodyLimit:5*1024*1024},async(req,reply)=>{
    try{
      const a=owner(req,true);
      if(req.headers['x-dictate-consent']!=='polza')throw new OwnerAutomationError('CONSENT','Подтвердите отправку записи в Polza AI.',403);
      const {mime,bytes}=await single(req,4*1024*1024);
      reply.header('Cache-Control','private, no-store');
      return await dictate(a,mime,bytes);
    }catch(e){return fail(reply,e);}
  });
  app.get('/api/assistant/chatgpt-tasks',async(req,reply)=>{
    try{owner(req);return taskSettings();}catch(e){return fail(reply,e);}
  });
  app.put('/api/assistant/chatgpt-tasks',{bodyLimit:4096},async(req,reply)=>{
    try{owner(req,true);return setTaskSettings(req.body);}catch(e){return fail(reply,e);}
  });
  app.get('/api/assistant/media-models',async(req,reply)=>{
    try{const a=owner(req);reply.header('cache-control','private, no-store');return await mediaCatalog(a.ownerId);}catch(e){return fail(reply,e);}
  });
  app.get('/api/assistant/local-tools',async(req,reply)=>{
    try{owner(req);return localOptions();}catch(e){return fail(reply,e);}
  });
  app.post('/api/assistant/local-tools',{bodyLimit:32000},async(req,reply)=>{
    try{
      const actor=owner(req,true);
      reply.header('Cache-Control','private, no-store');
      return await runLocal(actor.ownerId,req.body);
    }catch(e){return fail(reply,e);}
  });
  app.post('/api/assistant/studio',{bodyLimit:125000},async(req,reply)=>{
    try {
      const actor=owner(req,true);
      reply.header('Cache-Control','private, no-store');
      const data:any=await runStudio(actor.ownerId,req.body);
      if(data.type==='speech'&&data.data){
        try{
          const mp4=await assembleFilm(undefined,undefined,Buffer.from(data.data,'base64'),AbortSignal.timeout(90000));
          if(mp4.length<=16*1024*1024)data.film=mp4.toString('base64');
        }catch{/* Preserve the paid MP3 even when a clip cannot be rendered. */}
      }
      if(data.type==='video'&&data.url){
        try{
          const signal=AbortSignal.timeout(90000);
          const clip=await awaitFilm(data,async()=>null,signal);
          if(clip.length<=24*1024*1024){
            await assembleFilm(clip,undefined,undefined,signal);
            return {type:'video',id:data.id,data:clip.toString('base64'),mime:'video/mp4'};
          }
        }catch{/* Offer the provider's original link. */}
      }
      return data;
    } catch (e) {return fail(reply,e);}
  });
  app.post('/api/assistant/compose-text', {bodyLimit: 100000}, async (req,reply) => {
    try {
      const actor = owner(req,true);
      reply.header('Cache-Control','no-store');
      return await composePostText(actor.ownerId,req.body);
    } catch (e) { return fail(reply,e); }
  });
  app.post('/api/assistant/discover-models',{bodyLimit:16384},async(req,reply)=>{try{const a=owner(req,true);return await discoverAiModels(a.ownerId,req.body);}catch(e){return fail(reply,e);}});
  app.post('/api/assistant/connections',{bodyLimit:16384},async(req,reply)=>{try{const a=owner(req,true);return (req.body as { verify?: boolean } | undefined)?.verify === true ? await saveVerifiedAiConnection(a.ownerId,req.body) : saveAiConnection(a.ownerId,req.body);}catch(e){return fail(reply,e);}});
  app.patch<{ Params: { id: string } }>('/api/assistant/connections/:id/access',{bodyLimit:4096},async(req,reply)=>{
    try {
      const actor = owner(req, true);
      return updateAiConnectionAccess(actor.ownerId, req.params.id, req.body);
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.post('/api/assistant/connections/:id/test',async(req,reply)=>{try{const a=owner(req,true);return await testAiConnection(a.ownerId,(req.params as any).id);}catch(e){return fail(reply,e);}});
  app.get('/api/assistant/connections/:id/models',async(req,reply)=>{try{const a=owner(req);return {models:await listAiModels(getAiConnection(a.ownerId,(req.params as any).id))};}catch(e){return fail(reply,e);}});
  app.delete('/api/assistant/connections/:id',async(req,reply)=>{try{const a=owner(req,true);const cid=(req.params as any).id;const running=db.prepare("SELECT id FROM owner_ai_runs WHERE connection_id=? AND owner_id=? AND status='RUNNING'").get(cid,a.ownerId);if(running)throw new OwnerAutomationError('CONNECTION_BUSY','Сначала остановите выполняющийся запрос.',409);const r=db.prepare('DELETE FROM owner_ai_connections WHERE id=? AND owner_id=?').run(cid,a.ownerId);if(!r.changes)throw new OwnerAutomationError('NOT_FOUND','Подключение не найдено.',404);return {ok:true};}catch(e){return fail(reply,e);}});
  app.get('/api/assistant/keys',async(req,reply)=>{try{const a=owner(req);return {keys:listOwnerAutomationKeys(a.ownerId).map(k=>({...k,aiCosts:ownerCosts(a.ownerId,k.id)}))};}catch(e){return fail(reply,e);}});
  app.post('/api/assistant/keys',{bodyLimit:4096},async(req,reply)=>{try{const a=owner(req,true);return reply.code(201).send(createOwnerAutomationKey(a.ownerId,req.body));}catch(e){return fail(reply,e);}});
  app.put<{Params:{id:string}}>('/api/assistant/keys/:id/ai-costs',{bodyLimit:1024},async(req,reply)=>{
    try{
      const actor=owner(req,true);
      const choice=schema.object({enabled:schema.boolean(),confirm:schema.literal(true)}).strict().safeParse(req.body);
      if(!choice.success)throw new OwnerAutomationError('CONFIRM_REQUIRED','Подтвердите изменение расходов.');
      return changeCosts(actor,req.params.id,choice.data.enabled);
    }catch(error){return fail(reply,error);}
  });
  app.post('/api/assistant/keys/:id/revoke',async(req,reply)=>{try{const a=owner(req,true);revokeOwnerAutomationKey(a.ownerId,(req.params as any).id);return {ok:true};}catch(e){return fail(reply,e);}});
  app.get('/api/assistant/threads',async(req,reply)=>{try{const a=owner(req);return {threads:listAiThreads(a.ownerId)};}catch(e){return fail(reply,e);}});
  app.post('/api/assistant/threads',async(req,reply)=>{try{const a=owner(req,true);const b=req.body?objectValue(req.body):{};return reply.code(201).send(createAiThread(a.ownerId,typeof b.title==='string'?b.title:'Новый диалог'));}catch(e){return fail(reply,e);}});
  app.get('/api/assistant/threads/:id',async(req,reply)=>{try{const a=owner(req);return getAiThread(a.ownerId,(req.params as any).id);}catch(e){return fail(reply,e);}});
  // Only the interactive owner session can submit the reviewed delivery plan.
  app.post('/api/assistant/delivery',async(req,reply)=>{
    try{
      const actor=owner(req,true);
      const b=schema.object({postId:schema.string().min(1),version:schema.number().int().positive(),
        accounts:schema.array(schema.string().min(1)).min(1).max(100),when:schema.union([schema.literal('now'),schema.string().datetime()]),
        requestId:schema.string().uuid(),confirmed:schema.literal(true)}).strict().parse(req.body);
      const current=()=>db.prepare('SELECT status,content_version,schedule_mode,scheduled_at_utc FROM posts WHERE id=?').get(b.postId) as any;
      const row=current();
      const stale=()=>new OwnerAutomationError('STALE','Версия изменилась. Проверьте состояние публикации перед продолжением.',409);
      if(row?.status!=='DRAFT'||row.content_version!==b.version)throw stale();
      if(b.when!=='now'&&Date.parse(b.when)<=Date.now())throw new OwnerAutomationError('TIME','Укажите будущее время.');
      if(new Set(b.accounts).size!==b.accounts.length)throw stale();
      let version=b.version;
      async function apply(name:string,params:any){
        const result=await registry.execute(actor,'publikator_'+name,{postId:b.postId,expectedContentVersion:version,
          ...params,idempotencyKey:'review:'+b.requestId+':'+name});
        if(result.status<200||result.status>=300)throw new OwnerAutomationError('DELIVERY',result.data?.error?.message||'Операция не подтверждена. Проверьте публикацию.',409);
        version=result.data?.contentVersion??version;
      }
      const selected=(db.prepare('SELECT account_id FROM post_targets WHERE post_id=? AND enabled=1 ORDER BY account_id').all(b.postId) as any[]).map(x=>x.account_id);
      if(JSON.stringify(selected)!==JSON.stringify([...b.accounts].sort()))await apply('set_targets',{accountIds:b.accounts});
      if(b.when!=='now')await apply('set_schedule',{scheduleMode:'AT',scheduledAt:b.when,scheduleTimezone:'Europe/Moscow'});
      else if(row.schedule_mode!=='MANUAL')await apply('set_schedule',{scheduleMode:'MANUAL'});
      const check=current();
      if(check?.status!=='DRAFT'||check.content_version!==version||
        (b.when==='now'?check.schedule_mode!=='MANUAL':check.schedule_mode!=='AT'||Date.parse(check.scheduled_at_utc)!==Date.parse(b.when)))throw stale();
      await apply('mark_ready',{targetAccountIds:b.accounts});
      if(b.when==='now')await apply('publish_now',{targetAccountIds:b.accounts});
      return {status:current()?.status};
    }catch(e){return fail(reply,e instanceof schema.ZodError?new OwnerAutomationError('INPUT','Проверьте время и получателей.'):e);}
  });
  app.post('/api/assistant/runs',{bodyLimit:32768},async(req,reply)=>{try{const a=owner(req,true);return reply.code(202).send(startAiRun(app,registry,a,req.body));}catch(e){return fail(reply,e);}});
  app.get('/api/assistant/runs/:id',async(req,reply)=>{try{const a=owner(req);return getAiRun(a.ownerId,(req.params as any).id);}catch(e){return fail(reply,e);}});
  app.post('/api/assistant/runs/:id/stop',async(req,reply)=>{try{const a=owner(req,true);return stopAiRun(a.ownerId,(req.params as any).id);}catch(e){return fail(reply,e);}});
  app.post('/api/assistant/uploads',{bodyLimit:520*1024*1024},async(req,reply)=>{try{const a=owner(req,true);await cleanupOwnerUploads();const part=await req.file({limits:{fileSize:512*1024*1024,files:1}});if(!part)throw new OwnerAutomationError('FILE_REQUIRED','Выберите файл.');const result=await stageOwnerUpload(a,part.filename,part.mimetype,part.file);if(part.file.truncated)throw new OwnerAutomationError('UPLOAD_TOO_LARGE','Файл превышает допустимый размер.',413);return reply.code(201).send(result);}catch(e){return fail(reply,e);}});
  app.get('/api/assistant/console/status', async(req,reply)=>{
    try {
      const actor = owner(req);
      return reply.header('cache-control','no-store').send(collectOwnerConsoleStatus(actor.ownerId));
    } catch (error) {
      return fail(reply,error);
    }
  });
  app.post('/api/assistant/console/change-draft',{bodyLimit:16384},async(req,reply)=>{
    try {
      owner(req,true);
      const input = changeDraftSchema.safeParse(req.body);
      if (!input.success) throw new OwnerAutomationError('INVALID_CHANGE_DRAFT','Заполните тему, описание и проверку изменения.');
      return prepareOwnerChangeDraft(input.data);
    } catch (error) {
      return fail(reply,error);
    }
  });
  app.get('/api/assistant/actions',async(req,reply)=>{try{const a=owner(req);return {events:db.prepare('SELECT id,actor_id,operation,status,receipt_id,created_at FROM owner_automation_events WHERE owner_id=? ORDER BY created_at DESC,id DESC LIMIT 100').all(a.ownerId)};}catch(e){return fail(reply,e);}});

  // Protected MCP is independent of the browser-cookie namespace and the legacy DRAFT API.
  app.route({method:['GET','POST','DELETE'],url:'/mcp',bodyLimit:10*1024*1024,handler:async(req,reply)=>{
    reply.header('cache-control','no-store');
    try{
      if(req.headers.cookie)throw new OwnerAutomationError('MIXED_AUTH','MCP принимает отдельный Bearer-ключ, а не cookie браузера.',401);
      const actor=authenticateOwnerKey(req.headers.authorization);
      const base=new URL(config.publicBaseUrl||'http://127.0.0.1:8080');
      const host=req.headers.host?.toLowerCase();
      if(host!==base.host.toLowerCase())throw new OwnerAutomationError('INVALID_HOST','Host не соответствует адресу Publikator.',403);
      if(req.headers.origin!==undefined&&req.headers.origin!==base.origin)throw new OwnerAutomationError('INVALID_ORIGIN','Запрос другого сайта отклонён.',403);
      const tick=Date.now();const count=keyRequests.get(actor.actorId);
      if(!count||tick-count.at>60000)keyRequests.set(actor.actorId,{at:tick,count:1});
      else if(++count.count>240)throw new OwnerAutomationError('RATE_LIMIT','Слишком много запросов MCP.',429);
      if(keyRequests.size>1000)for(const[k,v]of keyRequests)if(tick-v.at>60000)keyRequests.delete(k);
      const handler=createMcpHandler(()=>{
        const server=new McpServer({name:'publikator-owner',version:'0.1.0'});
        for(const tool of registry.tools){
          if(tool.name==='publikator_prepare_publication'&&!ownerCosts(actor.ownerId,actor.actorId))continue;
          server.registerTool(tool.name,{description:tool.description,inputSchema:tool.schema as any,annotations:{readOnlyHint:tool.readOnly,destructiveHint:!tool.readOnly,idempotentHint:tool.readOnly,openWorldHint:!tool.readOnly}},async(args:any)=>{
            try{const result=await registry.execute(actor,tool.name,args);const output=typeof result==='object'&&result!==null&&!Array.isArray(result)?result:{result};return {content:[{type:'text' as const,text:JSON.stringify(output)}],structuredContent:output,isError:Boolean(output.isError||output.status>=400)};}
            catch(e){const error={code:e instanceof OwnerAutomationError?e.code:'TOOL_FAILED',message:e instanceof OwnerAutomationError?e.message:'Операция не выполнена. Проверьте параметры и журнал.'};return {content:[{type:'text' as const,text:JSON.stringify({error})}],structuredContent:{error},isError:true};}
          });
        }
        return server;
      },{legacy:'stateless',maxRequestBodySize:10*1024*1024});
      const headers=new Headers();for(const key of ['content-type','accept','mcp-protocol-version','mcp-method','mcp-name','mcp-session-id','last-event-id']){const v=req.headers[key];if(typeof v==='string')headers.set(key,v);}
      const request=new Request(new URL('/mcp',base),{method:req.method,headers,...(req.method==='POST'?{body:JSON.stringify(req.body)}:{})});
      const response=await handler.fetch(request,{parsedBody:req.body});
      response.headers.forEach((value,key)=>{if(!['content-length','connection','transfer-encoding'].includes(key))reply.header(key,value);});
      reply.code(response.status);
      return reply.send(response.body?Readable.fromWeb(response.body as any):undefined);
    }catch(e){if(e instanceof OwnerAutomationError&&e.status===401)reply.header('www-authenticate','Bearer realm="Publikator Owner MCP"');return fail(reply,e);}
  }});
}
