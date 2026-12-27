import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';
import sharp from 'sharp';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

const data=await mkdtemp(join(tmpdir(),'max-draft-'));
Object.assign(process.env,{NODE_ENV:'test',DATA_DIR:data,ADMIN_PASSWORD:'legacy-test-only-password',
  APP_MASTER_KEY:'max-test-key-at-least-thirty-two-characters',PUBLIC_BASE_URL:'http://127.0.0.1:18383'});
const {db,migrate}=await import('../dist/db.js');
const {migrateLegacyAdmin}=await import('../dist/admin-auth.js');
const {buildApp}=await import('../dist/app.js');
const {registerPersonalLogin}=await import('../dist/http/max-personal-login.js');
const {publishPost}=await import('../dist/publisher.js');
migrate();
const token=migrateLegacyAdmin('operator','Only-test-pass-8162','Only-test-pass-8162');
const headers={cookie:'publikator_session='+token};
const url='/api/max-personal/login';
const profile={owner:'77',session:'secret-test-session'};
let checks=0,restores=0;
async function fixture(){
  const server=Fastify();
  await server.register(cookie);
  registerPersonalLogin(server,{
    async begin(){return {cancel(){},async check(){
      return checks++?{state:'confirmed',profile}:{state:'waiting',png:Buffer.from('fixture')};
    }};},
    async restore(p){assert.deepEqual(p,profile);restores++;return true;},disconnect(){}
  });
  return server;
}
let server=await fixture();
async function action(action){
  const res=await server.inject({method:'POST',url,headers,payload:{action}});
  assert.equal(res.statusCode,200,res.body);
  assert(!res.body.includes(profile.session));
  return res.json().state;
}
assert.equal((await server.inject({method:'POST',url,payload:{action:'start'}})).statusCode,403);
assert.equal(await action('start'),'waiting');
assert.equal(await action('poll'),'connected');
await server.close();
const vault=join(data,'.max-personal.v1');
assert(!(await readFile(vault,'utf8')).includes(profile.session));
assert.equal((await stat(vault)).mode & 0o777,0o600);
server=await fixture();
assert.equal(await action('status'),'connected');
assert.equal(restores,1);
await action('forget');
await assert.rejects(stat(vault),{code:'ENOENT'});
await server.close();

const app=await buildApp();
const origin='http://127.0.0.1:18383';
await app.listen({host:'127.0.0.1',port:18383});
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:390,height:844},timezoneId:'Europe/Moscow'});
  page.setDefaultTimeout(7500);
  page.on('pageerror',e=>console.error(e.message));
  await page.context().addCookies([{url:origin,name:'publikator_session',value:token}]);
  await page.goto(origin+'/socials');
  await page.locator('#max-profile-login').click();
  await page.getByText('Вход по QR-коду пока недоступен',{exact:false}).waitFor();
  assert.equal(await page.locator('dialog.max-personal img:visible').count(),0);
  await page.goto(origin+'/calendar');
  const jpg=join(data,'photo.jpg'),mp4=join(data,'clip.mp4');
  await sharp({create:{width:440,height:270,channels:3,background:'blue'}}).jpeg().toFile(jpg);
  execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','color=blue:s=360x640:r=25',
    '-t','2','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',mp4]);
  for(const [index,path] of [jpg,mp4].entries()){
    await page.locator('#max-story-new').click();
    const modal=page.locator('dialog.max-personal');
    await modal.locator('[name=title]').fill('Кадр '+index);
    await modal.locator('[name=local]').fill('2028-01-10T10:00');
    await modal.locator('[type=file]').setInputFiles(path);
    assert(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    const response=page.waitForResponse(r=>r.url().endsWith('/api/max-personal/stories'));
    await modal.locator('[type=submit]').click();
    const res=await response;
    assert.equal(res.status(),201,await res.text());
    const {id}=await res.json();
    await page.locator('[data-calendar-selected-post="'+id+'"]').waitFor();
    assert.equal(await page.locator('[data-calendar-post="'+id+'"]').count(),1);
    const post=db.prepare('select * from posts where id=?').get(id);
    assert.equal(post.scheduled_at_utc,'2028-01-10T07:00:00.000Z');
    assert.equal(post.status,'DRAFT');
    assert.equal(post.publication_kind,'STORY');
    assert.equal(post.content_format,index?'VERTICAL_VIDEO':'STORY_SEQUENCE');
    assert.equal(db.prepare('select count(*) n from post_targets where post_id=? and enabled=1').get(id).n,0);
    await assert.rejects(publishPost(id),/Отправка отключена/);
  }
  await page.reload();
  assert.equal(db.prepare("select count(*) n from posts where source_type='max-personal-story'").get().n,2);
  console.log('MAX-STORY-CALENDAR-002 passed');
}finally{
  await browser.close();await app.close();db.close();await rm(data,{recursive:true,force:true});
}
