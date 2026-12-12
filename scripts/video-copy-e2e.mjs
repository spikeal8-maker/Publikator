import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';

const dir = await fs.mkdtemp(path.join(os.tmpdir(),'publikator-video-copy-'));
const base = 'http://127.0.0.1:18320';
Object.assign(process.env,{NODE_ENV:'test',DATA_DIR:dir,
  APP_MASTER_KEY:'synthetic-composer-fixture-longer-than-thirty-two-chars',PUBLIC_BASE_URL:base});
delete process.env.ADMIN_PASSWORD;
const {db,migrate} = await import('../dist/db.js');
const {createAdminSetupGrant,createOrRecoverAdmin} = await import('../dist/admin-auth.js');
const {buildApp} = await import('../dist/app.js');
const {execFileSync} = await import('node:child_process');
const {config} = await import('../dist/config.js');
migrate();
const password='browser-video-fixture-20261213';
createOrRecoverAdmin('INITIAL',createAdminSetupGrant('INITIAL'),'owner',password,password);
const app = await buildApp();
let browser;
try {
  const clip = path.join(dir,'source.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=red:s=320x240:r=24:d=1',
    '-f','lavfi','-i','sine=frequency=440:duration=1','-c:v','libx264','-c:a','aac','-pix_fmt','yuv420p',clip]);
  const original=await fs.readFile(clip);
  const silent=path.join(dir,'silent.mp4');
  execFileSync('ffmpeg',['-v','error','-i',clip,'-an','-c:v','copy',silent]);
  await app.listen({host:'127.0.0.1',port:18320});
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const endpoint=base+'/api/video/copy';
  const headers={origin:base};
  const upload=(preset,fit,buffer=original)=>page.request.post(endpoint+'?preset='+preset+'&fit='+fit,{
    headers,multipart:{file:{name:'source.mp4',mimeType:'video/mp4',buffer}}
  });
  assert.ok([401,403].includes((await upload('wide','crop')).status()));
  assert.equal((await page.request.post(base+'/api/auth/login',{headers,data:{username:'owner',password}})).status(),200);
  assert.equal((await upload('bad','contain')).status(),400);
  assert.equal((await upload('square','bad')).status(),400);
  assert.equal((await upload('square','crop',Buffer.from('bad'))).status(),400);
  const info=await (await page.request.get(endpoint)).json();
  assert.equal(info.frames.length,4);
  for(const [index,{key,width,height}] of info.frames.entries()){
    const response=await upload(key,index%2?'crop':'contain',index ? original : await fs.readFile(silent));
    if(!response.ok())assert.fail(await response.text());
    assert.match(response.headers()['content-type'],/^video\/mp4/);
    const output=path.join(dir,'result.mp4');
    await fs.writeFile(output,await response.body());
    const metadata=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',output],{encoding:'utf8'}));
    const stream=metadata.streams.find(s=>s.codec_type==='video');
    assert.deepEqual([stream.width,stream.height,stream.codec_name],[width,height,'h264']);
    assert.equal(metadata.streams.find(s=>s.codec_type==='audio')?.codec_name,index?'aac':undefined);
    assert.deepEqual(await fs.readdir(config.mediaTempDir),[]);
  }
  const pageResponse=await page.goto(base+'/content');
  const policy=pageResponse.headers()['content-security-policy'].split(';').map(rule=>rule.trim());
  for(const rule of ["media-src 'self' blob:","script-src 'self'","connect-src 'self'","object-src 'none'"]) assert.ok(policy.includes(rule));
  await page.locator('#quick-new-post').click();
  await page.locator('.video-copy summary').click();
  await page.locator('[data-clip=source]').setInputFiles(clip);
  await page.locator('[data-clip=preset]').selectOption('vertical');
  const copyResponse=page.waitForResponse(r=>r.request().method()==='POST' && r.url().startsWith(endpoint+'?'));
  await page.locator('[data-clip=run]').click();
  const encoded=await (await copyResponse).body();
  const attached=path.join(dir,'attached.mp4');
  await fs.writeFile(attached,encoded);
  const clipInfo=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',attached],{encoding:'utf8'}));
  const track=clipInfo.streams.find(s=>s.codec_type==='video');
  assert.deepEqual([track.width,track.height],[1080,1920]);
  assert.equal(clipInfo.streams.find(s=>s.codec_type==='audio')?.codec_name,'aac');
  await page.locator('[data-clip=result]:visible').waitFor();
  assert.equal(await page.locator('#qc-video-preview video').count(),0);
  const preview=page.locator('[data-clip=result] video');
  await page.waitForFunction(()=>document.querySelector('[data-clip=result] video')?.videoHeight===1920);
  assert.equal(await preview.evaluate(v=>v.videoWidth),1080);
  assert.equal(await preview.getAttribute('src'),await page.locator('[data-clip=download]').getAttribute('href'));
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('[data-clip=download]').click()]);
  assert.deepEqual(await fs.readFile(await download.path()),encoded);
  // Capture the file before the existing composer clears the picker in its change handler.
  await page.locator('#qc-video-file').evaluate(node=>{
    node.addEventListener('change',()=>{window.attachmentBytes=node.files[0].arrayBuffer().then(b=>[...new Uint8Array(b)]);},{once:true,capture:true});
  });
  await page.locator('[data-clip=attach]').click();
  assert.deepEqual(Buffer.from(await page.evaluate(()=>window.attachmentBytes)),encoded);
  await page.waitForFunction(()=>document.querySelector('#qc-video-preview video')?.videoHeight===1920);
  assert.match(await page.locator('#qc-video-preview').innerText(),/clip-vertical\.mp4/);
  assert.equal(db.prepare('SELECT count(*) n FROM posts').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM media').get().n,0);
  assert.deepEqual(await fs.readFile(clip),original);
  assert.deepEqual(await fs.readdir(config.mediaTempDir),[]);
  assert.deepEqual(errors,[]);
  console.log('Explicit video copies, audio, cleanup and mobile attachment PASS');
} finally {
  await browser?.close();
  await app.close();
  db.close();
  await fs.rm(dir,{recursive:true,force:true});
}
