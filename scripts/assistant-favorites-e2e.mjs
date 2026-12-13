import http from 'node:http';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {chromium} from 'playwright-core';

const dir = await fs.mkdtemp(path.join(os.tmpdir(),'publikator-ai-composer-'));
const base = 'http://127.0.0.1:18336';
Object.assign(process.env,{NODE_ENV:'test',DATA_DIR:dir,
  APP_MASTER_KEY:'synthetic-composer-fixture-longer-than-thirty-two-chars',PUBLIC_BASE_URL:base});
delete process.env.ADMIN_PASSWORD;
const {db,migrate} = await import('../dist/db.js');
const {createAdminSetupGrant,createOrRecoverAdmin} = await import('../dist/admin-auth.js');
const {encryptJson} = await import('../dist/crypto.js');
const {buildApp} = await import('../dist/app.js');
const {saveAiConnection,updateAiConnectionAccess} = await import('../dist/owner-ai-providers.js');
migrate();
const password = 'browser-owner-fixture-20261104';
createOrRecoverAdmin('INITIAL',createAdminSetupGrant('INITIAL'),'owner',password,password);
const app = await buildApp();
let browser,offline=false;
const chats=[];
const mock=http.createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(offline){res.statusCode=502;res.end('{}');return;}
  if(req.url==='/api/tags'){res.end(JSON.stringify({models:[{name:'first'},{name:'second'}]}));return;}
  if(req.url!=='/api/chat'){res.writeHead(404).end();return;}
  let raw='';for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw);chats.push(body.model);
  res.end(JSON.stringify({message:{role:'assistant',content:body.tools?'Работает '+body.model:JSON.stringify({title:'Тема',body:'Текст от '+body.model})},done:true}));
});
await new Promise(r=>mock.listen(0,'127.0.0.1',r));
try{
  const c=saveAiConnection('owner',{provider:'ollama',baseUrl:'http://127.0.0.1:'+mock.address().port,name:'Local',model:'first'});
  const p=saveAiConnection('owner',{provider:'polza',apiKey:'synthetic-never-send',name:'Polza AI',model:'test/chat'});
  await app.listen({host:'127.0.0.1',port:18336});
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(10500);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const l=s=>page.locator('#'+s);
  assert.equal((await page.request.post(base+'/api/auth/login',{headers:{origin:base},data:{username:'owner',password}})).status(),200);
  const media=[['image','tongyi-mai/z-image'],['speech','microsoft/mai-voice-2-flash'],['video','wan/2.6']];
  await page.route('**/api/assistant/media-models',route=>route.fulfill({json:{models:media.map(([kind,model])=>({kind,model,connectionId:p.id,description:'fixture'}))}}));
  await page.goto(base+'/assistant.html');
  await l('connection-select').selectOption(p.id);
  await page.reload();await l('shell').waitFor();
  await page.waitForFunction(id=>document.querySelector('#connection-select').value===id,p.id);
  await l('connection-select').selectOption(c.id);
  await l('favorites-open').click();
  await l('favorites-filter').fill('second');
  await l('favorites-list').getByRole('checkbox').check();
  await l('favorites-list').getByText('Выбрать',{exact:true}).click();
  await l('favorites-open').click();
  for(const [kind,model] of media){
    await l('favorites-kinds').locator('[data-kind="'+kind+'"]').click();
    await l('favorites-list').getByRole('checkbox',{name:new RegExp(model)}).check();

  }
  await l('favorites-done').click();
  for(const [kind,model] of media)await l('quick-'+kind).selectOption({label:'Polza AI · '+model});
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#connection-select').selectedOptions[0]?.dataset.model==='second');
  for(const [kind,model] of media)assert.match(await l('quick-'+kind).locator('option:checked').innerText(),new RegExp(model));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await l('dictate-message').click();await l('dictation-toggle').waitFor();await l('dictation-cancel').click();
  await l('message-input').fill('Ответь кратко');await l('message-input').press('Enter');
  await l('messages').getByText('Работает second',{exact:true}).waitFor();
  assert.deepEqual(chats,['second']);
  assert.equal(db.prepare('SELECT model FROM owner_ai_connections WHERE id=?').get(c.id).model,'first');
  const {chatConnection}=await import('../dist/owner-ai-providers.js');
  await assert.rejects(chatConnection('owner',c.id,'missing'),e=>e.code==='MODEL_MISSING');
  await l('message-input').fill('/авто Напиши короткий текст');await l('message-input').press('Enter');
  await l('messages').getByText(/Текст от second/).waitFor();
  assert.deepEqual(chats,['second','second']);
  offline=true;
  await l('connection-select').selectOption(c.id);
  await l('model-warning').waitFor();
  await l('message-input').fill('Второй вопрос');await l('message-input').press('Enter');
  await l('messages').getByText(/Ollama сейчас недоступна/).waitFor();
  assert.equal(await l('connection-select').inputValue(),c.id);
  await l('model-warning').getByRole('button').click();
  assert.equal(await l('connection-select').inputValue(),p.id);
  assert.deepEqual(chats,['second','second']);
  assert.deepEqual(errors,[]);
  console.log('CHAT-RELIABLE persisted favorites, actual selected model, local 502 and explicit switch PASS');
}finally{
  await browser?.close();await app.close();mock.closeAllConnections();await new Promise(r=>mock.close(r));db.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}