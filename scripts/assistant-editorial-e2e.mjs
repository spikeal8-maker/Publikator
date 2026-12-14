import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const temp=await fs.mkdtemp(path.join(os.tmpdir(),'publikator-owner-mcp-'));
const reservation=net.createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));
const origin='http://127.0.0.1:'+port;
process.env.NODE_ENV='test';process.env.DATA_DIR=temp;delete process.env.ADMIN_PASSWORD;process.env.APP_MASTER_KEY='owner-mcp-chat-test-master-key-20261104-very-long';process.env.PUBLIC_BASE_URL=origin;
const {db,migrate,id,nowIso}=await import('../dist/db.js');
const {createAdminSetupGrant,createOrRecoverAdmin}=await import('../dist/admin-auth.js');
const {encryptJson}=await import('../dist/crypto.js');
const {buildApp}=await import('../dist/app.js');
const {safeOutput}=await import('../dist/owner-automation.js');
migrate();
const session=createOrRecoverAdmin('INITIAL',createAdminSetupGrant('INITIAL'),'owner','owner-chat-fixture-2026-safe','owner-chat-fixture-2026-safe');
const headers={host:new URL(origin).host,origin,cookie:'publikator_session='+session};
const projectId=db.prepare('SELECT id FROM projects LIMIT 1').get().id;
const accountIds=[id('acc'),id('acc')];
for(const accountId of accountIds)db.prepare("INSERT INTO social_accounts(id,platform,name,credentials_encrypted,enabled,created_at,updated_at) VALUES(?,'telegram',?, ?,1,?,?)").run(accountId,accountId,encryptJson({botToken:'synthetic-bot-secret-not-for-models',chatId:'@fixture'}),nowIso(),nowIso());
db.prepare('INSERT OR IGNORE INTO project_default_targets(project_id,account_id,created_at) VALUES(?,?,?)').run(projectId,accountIds[0],nowIso());
import {chromium} from 'playwright-core';
const {editorial,calendarTime,mediaIntent}=await import('../dist/owner-ai-editorial.js');
db.prepare("UPDATE social_accounts SET name='Техно' WHERE id=?").run(accountIds[0]);
let chrome;
function rawEdit(body){return body.messages.some(m=>m.content.includes('Переделай')&&m.content.includes('Тестовый текст для календаря'));}
const fake=http.createServer(async(req,res)=>{
  let input='';for await(const chunk of req)input+=chunk;
  const body=JSON.parse(input);assert.ok(!body.tools);
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify({message:{role:'assistant',content:JSON.stringify({title:'Полярное сияние',body:rawEdit(body)?'Новая версия из контекста':'Тестовый текст для календаря'})},done:true}));
});
await new Promise(r=>fake.listen(0,'127.0.0.1',r));const fakeUrl='http://127.0.0.1:'+fake.address().port;
const app=await buildApp();await app.listen({host:'127.0.0.1',port});
const client=new Client({name:'publikator-real-sdk-test',version:'1.0.0'});
let passed=0;
function check(name){passed++;console.log('PASS '+name);}
async function browser(method,url,body,overrides={}){return app.inject({method,url,headers:{...headers,...overrides},...(body===undefined?{}:{payload:body})});}
async function call(name,args){const r=await client.callTool({name,arguments:args});return r.structuredContent||JSON.parse(r.content[0].text);}
async function waitRun(runId){for(let i=0;i<160;i++){const r=(await browser('GET','/api/assistant/runs/'+runId)).json();if(r.status!=='RUNNING')return r;await new Promise(r=>setTimeout(r,50));}throw new Error('Run timeout');}
try{
  const created=(await browser('POST','/api/assistant/keys',{name:'AI',confirmOwnerAdmin:true,allowAiCosts:true,days:1})).json();
  await client.connect(new StreamableHTTPClientTransport(new URL(origin+'/mcp'),{requestInit:{headers:{authorization:'Bearer '+created.token}}}));
  const names=(await client.listTools()).tools.map(t=>t.name);
  for(const name of ['publikator_prepare_publication','publikator_ai_models','publikator_web_search'])assert.ok(names.includes(name),name);
  const connection=(await browser('POST','/api/assistant/connections',{provider:'ollama',name:'Synthetic local model',baseUrl:fakeUrl,model:'test-tool-model',apiKey:'model-key-canary-plain-must-not-leak'})).json();assert.ok(connection.id,JSON.stringify(connection));
  const input={connectionId:connection.id,message:'Создай пост для Техно завтра в 15:10',confirmCosts:true,idempotencyKey:'test-1'};
  const createdDraft=await call('publikator_prepare_publication',input);
  assert.ok(createdDraft.scheduled,JSON.stringify(createdDraft));
  assert.equal((await call('publikator_prepare_publication',input)).postId,createdDraft.postId);
  const old=(await browser('POST','/api/assistant/keys',{name:'ordinary',confirmOwnerAdmin:true})).json();
  const regular=new Client({name:'ordinary',version:'1'});
  await regular.connect(new StreamableHTTPClientTransport(new URL(origin+'/mcp'),{requestInit:{headers:{authorization:'Bearer '+old.token}}}));
  assert.ok(!(await regular.listTools()).tools.some(t=>t.name==='publikator_prepare_publication'));
  const costUrl='/api/assistant/keys/'+old.id+'/ai-costs';
  assert.equal((await browser('PUT',costUrl,{enabled:true})).statusCode,400);
  assert.equal((await browser('PUT',costUrl,{enabled:true,confirm:true},{origin:'https://elsewhere.invalid'})).statusCode,403);
  assert.equal((await browser('PUT',costUrl,{enabled:true,confirm:true})).json().enabled,true);
  assert.ok((await regular.listTools()).tools.some(t=>t.name==='publikator_prepare_publication'));
  const paidStatus=await regular.callTool({name:'publikator_system_status',arguments:{}});
  assert.equal(paidStatus.structuredContent.connection.aiCosts,'unlimited');
  assert.equal((await browser('PUT',costUrl,{enabled:false,confirm:true})).json().enabled,false);
  assert.ok(!(await regular.listTools()).tools.some(t=>t.name==='publikator_prepare_publication'));
  assert.ok((await client.listTools()).tools.some(t=>t.name==='publikator_prepare_publication'));
  await regular.close();
  assert.throws(()=>calendarTime('На 31.02.2099 в 10:00'));
  assert.throws(()=>calendarTime('Поставь в календарь в 12:00'));
  assert.equal(calendarTime('завтра в 07:30',Date.parse('2026-12-13T23:00:00Z')).iso,'2026-12-15T04:30:00.000Z');
  assert.equal(mediaIntent('пост без картинки').image,false);
  const jpg=await sharp({create:{width:720,height:720,channels:3,background:'#3455ef'}}).jpeg().toBuffer();
  const actor={kind:'session',ownerId:'owner',actorId:'owner:owner',session};
  const run=(a,name,args)=>call(name,args);
  const services={
    catalog:async()=>({models:[{connectionId:'test',revision:1,kind:'image',model:'tongyi-mai/z-image',description:'Эскиз'}]}),
    search:async()=>({results:[{url:'https://example.org/',title:'Сияние',content:'Факт'}],unresponsive_engines:[]}),
    complete:async(c,messages)=>({content:JSON.stringify(messages[0].content.includes('Извлеки')?{query:'полярное сияние'}:{title:'Сияние',body:'Тест',imagePrompt:'Aurora'})}),
    studio:async(owner,opts)=>{assert.equal(opts.model,'tongyi-mai/z-image');return {type:'image',data:jpg.toString('base64'),mime:'image/jpeg'};}
  };
  await assert.rejects(editorial(actor,{...input,idempotencyKey:'ambiguous',message:'Сделай пост для Telegram завтра в 10:00'},run,undefined,undefined,services),/Уточните канал/);
  const media=await editorial(actor,{...input,idempotencyKey:'test-2',message:'Найди в интернете полярное сияние, создай пост с картинкой для Техно завтра в 15:10'},run,undefined,undefined,services);
  assert.ok(media.scheduled&&media.attached,JSON.stringify(media));
  assert.equal((await browser('GET','/api/assistant/generated/'+media.media[0].id)).statusCode,200);
  assert.equal((await app.inject('/api/assistant/generated/'+media.media[0].id)).statusCode,401);
  assert.equal(db.prepare('SELECT count(*) n FROM media WHERE post_id=?').get(media.postId).n,1);
  assert.equal(db.prepare('SELECT account_id FROM post_targets WHERE post_id=? AND enabled=1').get(media.postId).account_id,accountIds[0]);
  const {execFileSync}=await import('node:child_process');
  const sound=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=300:duration=1','-f','mp3','pipe:1']);
  const quoted='Проверьте текст перед отправкой. Найди видео для Telegram завтра в 09:00.';
  assert.equal(calendarTime('Озвучь «'+quoted+'»'),null);
  assert.deepEqual(mediaIntent('Озвучь "'+quoted+'"'),{speech:true,image:false,video:false});
  let spoken='';
  const voice=await editorial(actor,{...input,idempotencyKey:'test-3',message:'Сделай пост для Техно завтра в 15:10. Озвучь только фразу «'+quoted+'»'},run,undefined,undefined,{
    ...services,catalog:async()=>({models:[{connectionId:'test',revision:1,kind:'speech',model:'microsoft/mai-voice-2-flash',description:'Голос'}]}),
    search:async()=>assert.fail('quoted narration triggered search'),
    studio:async(_,args)=>{spoken=args.prompt;return {type:'speech',mime:'audio/mpeg',data:sound.toString('base64')}}
  });
  assert.equal(spoken,quoted);
  assert.ok(voice.scheduled&&voice.attached,JSON.stringify(voice));
  assert.equal(db.prepare("SELECT count(*) n FROM media WHERE post_id=? AND mime_type='video/mp4' AND audio_codec='aac'").get(voice.postId).n,1);
  const thread=(await browser('POST','/api/assistant/threads',{})).json();
  assert.equal((await browser('POST','/api/assistant/runs',{threadId:thread.id,connectionId:connection.id,message:input.message,editorial:{confirmCosts:true},idempotencyKey:'deny',allowWrites:false})).statusCode,403);
  chrome=await chromium.launch({channel:'chrome',headless:true});
  const page=await chrome.newPage({viewport:{width:390,height:844}});
  await page.context().addCookies([{name:'publikator_session',value:session,url:origin}]);
  await page.goto(origin+'/assistant.html');
  await page.waitForFunction(()=>document.querySelector('#connection-select')?.value);
  await page.locator('#threads button.active').waitFor();
  let releaseUpload;
  const gate=new Promise(resolve=>{releaseUpload=resolve;});
  await page.route('**/api/assistant/uploads',async route=>{await gate;await route.continue();});
  const chooser=page.waitForEvent('filechooser');
  await page.locator('#pick-photo').click();
  await (await chooser).setFiles({name:'test.jpg',mimeType:'image/jpeg',buffer:jpg});
  await page.locator('#run-state').filter({hasText:'Загружаю 1 из 1'}).waitFor({timeout:5000});
  assert.equal(await page.locator('#attachments').getAttribute('aria-busy'),'true');
  assert.ok(await page.locator('#send-message').isDisabled());
  assert.ok(await page.locator('#new-thread').isDisabled());
  releaseUpload();
  await page.locator('.file-chip').waitFor({timeout:5000});
  await page.locator('.attachment-preview[alt="test.jpg"]').waitFor();
  await page.locator('#message-input').fill(input.message);
  await page.locator('#new-thread').click();
  await page.waitForFunction(()=>document.querySelectorAll('#threads button').length===2&&!document.querySelector('.file-chip'));
  assert.equal(await page.locator('#message-input').inputValue(),'');
  await page.locator('#threads button:not(.active)').click();
  await page.locator('.file-chip').waitFor({timeout:5000});
  assert.equal(await page.locator('#message-input').inputValue(),input.message);
  await page.waitForFunction(()=>document.querySelector('.attachment-preview')?.naturalWidth===720);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.locator('#editorial-info').waitFor();
  await page.locator('#message-input').press('Enter');
  await page.locator('#messages').getByText(/В календаре на/).waitFor({timeout:9000});
  assert.equal(db.prepare("SELECT count(*) n FROM posts WHERE status='DRAFT' AND schedule_mode='AT'").get().n,4);
  assert.equal(db.prepare("SELECT count(*) n FROM posts WHERE status!='DRAFT'").get().n,0);
  const ask=async text=>{await page.locator('#message-input').fill(text);await page.locator('#message-input').press('Enter');};
  const startCount=db.prepare('SELECT count(*) n FROM posts').get().n;
  await page.locator('#send-message:enabled').waitFor();
  await ask('Переделай, напиши короче');
  await page.locator('#messages').getByText(/Новая версия из контекста/).waitFor({timeout:9500});
  assert.equal(db.prepare('SELECT count(*) n FROM posts').get().n,startCount);
  const edited=db.prepare("SELECT * FROM posts WHERE body='Новая версия из контекста'").get();
  assert.equal(db.prepare("SELECT count(*) n FROM media WHERE post_id=? AND mime_type='image/jpeg'").get(edited.id).n,1);
  assert.equal(edited.status,'DRAFT');assert.equal(edited.schedule_mode,'AT');
  await page.locator('#send-message:enabled').waitFor();
  await ask('Да, публикуй');
  const review=page.getByRole('dialog',{name:'Проверка публикации'});
  await review.waitFor({timeout:5000});
  await review.getByText('Сейчас',{exact:true}).click();
  await review.getByText('Подтвердить и отправить сейчас').waitFor();
  await review.getByText('Отмена').click();
  assert.equal(db.prepare("SELECT count(*) n FROM posts WHERE status!='DRAFT'").get().n,0);
  const copy=await editorial(actor,{...input,message:'Переделай картинку',redraw:edited.id,version:edited.content_version,idempotencyKey:'new-cover'},run,undefined,undefined,services);
  assert.notEqual(copy.postId,edited.id);
  assert.ok(copy.attached);
  assert.equal(db.prepare('SELECT body FROM posts WHERE id=?').get(copy.postId).body,edited.body);
  assert.equal(db.prepare('SELECT count(*) n FROM post_targets WHERE post_id=? AND enabled=1').get(copy.postId).n,0);
  const confirm={postId:edited.id,version:edited.content_version,accounts:[accountIds[0]],when:'2098-04-01T10:00:00.000Z',confirmed:true,requestId:crypto.randomUUID()};
  const deliver=data=>browser('POST','/api/assistant/delivery',data);
  assert.equal((await deliver({...confirm,version:confirm.version+1})).statusCode,409);
  const ok=await deliver(confirm);assert.equal(ok.statusCode,200,ok.body);assert.equal(ok.json().status,'READY');
  assert.equal((await deliver(confirm)).statusCode,409);
  console.log('Editorial browser, SDK, media, calendar PASS');
}finally{
  await chrome?.close();
  await client.close().catch(()=>{});await app.close();fake.closeAllConnections();await new Promise(r=>fake.close(r));db.close();await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
