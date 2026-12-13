import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {chromium} from 'playwright-core';

const dir = await fs.mkdtemp(path.join(os.tmpdir(),'publikator-ai-composer-'));
const base = 'http://127.0.0.1:18334';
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
  const {mediaCatalog}=await import('../dist/owner-ai-catalog.js');
  const {polzaImageBytes}=await import('../dist/owner-ai-web.js');
  const catalog=await mediaCatalog('owner',async()=>({data:[
    {id:'tongyi-mai/z-image',short_description:'Изображение заката',endpoints:['/api/v1/images/generations']},
    {id:'microsoft/mai-voice-2-flash',endpoints:['/api/v1/audio/speech']},
    {id:'wan/2.6',type:'video',endpoints:['/api/v1/media']},
    {id:'other',type:'mesh',endpoints:['/api/v1/media']}
  ]}));
  assert.equal(catalog.models.length,5);
  assert.ok(!JSON.stringify(catalog).includes('synthetic-never-send'));
  await assert.rejects(polzaImageBytes('https://s3.polza.ai.example.org/'));
  const opts={connectionId:c.id,expectedRevision:c.revision,action:'image',prompt:'Маяк',confirm:true,size:'1024x1024',model:'tongyi-mai/z-image'};
  const generated=await runStudio('owner',opts,async(row,path,b)=>{
    assert.equal(path,'/media');assert.equal(b.input.aspect_ratio,'1:1');
    return {data:[{url:'https://s3.polza.ai/fixture.png'}]};
  },async()=>png);
  assert.equal(generated.mime,'image/jpeg');
  const audio=await runStudio('owner',{...opts,action:'speech',mediaModel:'microsoft/mai-voice-2-flash'},async(row,path,b)=>{
    assert.equal(b.model,'microsoft/mai-voice-2-flash');return {audio:Buffer.from('ID3fixture').toString('base64')};
  });
  assert.equal(audio.mime,'audio/mpeg');
  await app.listen({host:'127.0.0.1',port:18334});
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(9000);
  assert.equal((await page.request.get(base+'/api/assistant/media-models')).status(),401);
  assert.equal((await page.request.post(base+'/api/auth/login',{headers:{origin:base},data:{username:'owner',password}})).status(),200);
  await page.goto(base+'/assistant.html');
  await page.locator('#settings-open').click();
  await page.locator('.media-jump').click();
  await page.locator('#media-image').selectOption({label:'polza · tongyi-mai/z-image'});
  assert.match(await page.locator('#media-choices').innerText(),/Изображение заката/);
  await page.locator('#settings-close').click();
  await page.reload();
  await page.locator('#studio-actions').getByText('Картинка',{exact:true}).click();
  await page.locator('#studio[open]').waitFor();
  assert.equal(await page.locator('[data-s=model]').inputValue(),'tongyi-mai/z-image');
  console.log('Media preferences PASS');
} finally {await browser?.close();await app.close();db.close();await fs.rm(dir,{recursive:true,force:true});}