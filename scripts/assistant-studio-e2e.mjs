import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {chromium} from 'playwright-core';

const dir = await fs.mkdtemp(path.join(os.tmpdir(),'publikator-ai-composer-'));
const base = 'http://127.0.0.1:18324';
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
let browser;
const {runStudio}=await import('../dist/owner-ai-studio.js');
try {
  const png=await sharp({create:{width:160,height:128,channels:3,background:'#4682dd'}}).png().toBuffer();
  const api=base+'/api/assistant/studio';
  const save=(provider,model)=>saveAiConnection('owner',{name:provider,provider,model,apiKey:'synthetic-never-send'});
  const c=save('polza','test/chat'),o=save('openai','test/openai'),d=save('deepseek','test/deepseek');
  const input={connectionId:c.id,expectedRevision:c.revision,action:'image',prompt:'Тестовый маяк',confirm:true,size:'1024x1024',model:'openai/gpt-image-1.5'};
  let calls=0;
  const image=await runStudio('owner',input,async(row,path,body)=>{
    calls++;
    assert.equal(row.base_url,'https://polza.ai/api/v1');
    assert.equal(path,'/images/generations');
    assert.deepEqual(body,{prompt:input.prompt,model:input.model,n:1,size:input.size,response_format:'b64_json'});
    return {data:[{b64_json:png.toString('base64')}]};
  });
  assert.equal(image.mime,'image/jpeg');
  assert.equal((await sharp(Buffer.from(image.data,'base64')).metadata()).width,160);
  assert.equal(JSON.stringify(image).includes('synthetic-never-send'),false);
  await runStudio('owner',{...input,connectionId:o.id,model:'gpt-image-2.5-flare'},async(row,path,b)=>{
    assert.equal(row.provider,'openai');assert.equal(b.response_format,undefined);
    return {data:[{b64_json:png.toString('base64')}]};
  });
  for (const delta of [{confirm:false},{expectedRevision:33},{connectionId:d.id},{action:'status',job:'../keys'}])
    await assert.rejects(runStudio('owner',{...input,...delta},async()=>{calls++;}));
  assert.equal(calls,1);
  const search=await runStudio('owner',{...input,action:'search'},async(row,path,body)=>{
    assert.equal(path,'/chat/completions');assert.equal(body.plugins[0].id,'web');assert.equal(body.tools,undefined);
    return {choices:[{message:{content:'Ответ',annotations:['javascript:alert(1)','https://example.org','https://example.org'].map(url=>({type:'url_citation',url_citation:{url}}))}}]};
  });
  assert.equal(search.sources.length,1);
  await assert.rejects(runStudio('owner',{...input,action:'search'},async()=>({choices:[{message:{content:'Нет ссылок'}}]})),/источник/);
  const speech=await runStudio('owner',{...input,action:'speech'},async(row,path,b)=>{assert.equal(path,'/audio/speech');assert.equal(b.model,'google/gemini-3.8-flash-tts');return {audio:Buffer.from('ID3-MOCK').toString('base64')};});
  assert.equal(speech.mime,'audio/mpeg');
  const pending=await runStudio('owner',{...input,action:'video'},async(r,path,b)=>{assert.equal(b.async,true);return {id:'gen_123',status:'pending'};});
  assert.equal(pending.type,'pending');
  const ready=await runStudio('owner',{...input,action:'status',job:pending.id},async(r,path,b)=>{
    assert.equal(path,'/media/gen_123');assert.equal(b,undefined);
    return {id:pending.id,status:'completed',data:{url:'https://example.org/movie.mp4'}};
  });
  assert.equal(ready.url,'https://example.org/movie.mp4');
  await app.listen({host:'127.0.0.1',port:18324});
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(11000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  assert.equal((await page.request.post(api,{headers:{origin:base},data:input})).status(),401);
  assert.equal((await page.request.post(base+'/api/auth/login',{headers:{origin:base},data:{username:'owner',password}})).status(),200);
  assert.equal((await page.request.post(api,{headers:{origin:'https://example.org'},data:input})).status(),403);
  assert.equal((await page.request.post(api,{headers:{origin:base},data:{...input,confirm:false}})).status(),400);
  let generated=0;
  await page.route(api,async route=>{
    const data=route.request().postDataJSON();generated++;
    assert.equal(data.prompt,input.prompt);
    assert.equal(data.connectionId,c.id);assert.equal(data.confirm,true);
    await route.fulfill({json:image});
  });
  // This scenario covers the local download and handoff, not live catalog latency.
  await page.route(base+'/api/assistant/media-models',route=>route.fulfill({json:{models:[]}}));
  await page.goto(base+'/assistant.html');
  await page.waitForFunction(()=>document.querySelector('#connection-select')?.options.length===3);
  await page.locator('#message-input').fill(input.prompt);
  const tool=name=>page.locator('#studio-actions').getByText(name,{exact:true});
  const field=s=>page.locator('[data-s="'+s+'"]');
  await tool('Файл').click();
  const [file]=await Promise.all([page.waitForEvent('download'),field('go').click()]);
  assert.equal(await fs.readFile(await file.path(),'utf8'),input.prompt);
  await field('tabs').getByText('Картинка',{exact:true}).click();
  await field('connections').selectOption(c.id);
  assert.equal(generated,0);
  page.once('dialog',dlg=>dlg.accept());
  await field('go').click();
  await page.waitForFunction(()=>document.querySelector('#studio img')?.naturalWidth===160);
  assert.equal(generated,1);
  assert.ok(await page.locator('#studio').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  await page.getByLabel('Текст для публикации').fill('Новый пост');
  const [editor]=await Promise.all([page.context().waitForEvent('page',{timeout:14000}),page.getByText('Картинку в публикацию',{exact:true}).click()]);
  try{await editor.locator('#qc-images img').waitFor({timeout:16000});}
  catch(error){
    console.log('Handoff state',await field('state').innerText(),await editor.evaluate(()=>[location.pathname,Boolean(location.hash),document.querySelector('#qc-status')?.textContent,document.querySelector('.qc-loading')?.textContent]));
    throw error;
  }
  assert.equal(await editor.locator('#qc-text').innerText(),'Новый пост');
  assert.equal(await editor.locator('[name=qc-account]:checked').count(),0);
  assert.equal(db.prepare('SELECT count(*) n FROM posts').get().n,0);
  assert.deepEqual(errors,[]);
  console.log('Studio and unsent publication PASS');
} finally {await browser?.close();await app.close();db.close();await fs.rm(dir,{recursive:true,force:true});}
