import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'publikator-vk-story-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = dataDir;
process.env.ADMIN_PASSWORD = 'cx3-010c-password';
process.env.APP_MASTER_KEY = 'cx3-010c-master-key-value-longer-than-thirty-two-characters';
process.env.PUBLIC_BASE_URL = 'http://127.0.0.1:18109';

const { db, migrate, id, nowIso } = await import('../dist/db.js');
const { encryptJson } = await import('../dist/crypto.js');
const { buildApp } = await import('../dist/app.js');
const { saveImageVersioned } = await import('../dist/media.js');
const delivery = await import('../dist/delivery-foundation.js');
const versioning = await import('../dist/content-versioning.js');
const publisher = await import('../dist/publisher.js');
const { PLATFORM_CAPABILITIES } = await import('../dist/platforms/capabilities.js');
const sharp = (await import('sharp')).default;

migrate();
const projectId = db.prepare('SELECT id FROM projects ORDER BY created_at LIMIT 1').get().id;
const { saveAndCheckSocialAccount } = await import('../dist/social-account-credentials.js');
const { vkPublisher } = await import('../dist/platforms/vk.js');
const { platformPreviews } = await import('../dist/platform-preview.js');
const original = globalThis.fetch;
const calls = [];
let mode = 'ok';
let saves = 0;
let uploads = 0;
const answer = response => new Response(JSON.stringify({ response }), {status:200});
globalThis.fetch = async (url, options) => {
  const parsed = new URL(url);
  const body = options.body;
  if (parsed.host === 'pu.vk.com') {
    assert.equal(options.redirect, 'error');
    assert.equal(body.get('file').type, 'image/jpeg');
    assert.equal(body.has('access_token'), false);
    uploads++;
    return answer({upload_result:'ticket-' + uploads});
  }
  assert.equal(parsed.host, 'api.vk.com');
  const method = parsed.pathname.split('/').at(-1);
  calls.push(method);
  assert.equal(body.get('access_token'), 'test-story-community-access-token');
  if (method === 'groups.getTokenPermissions') return answer({ permissions: (mode === 'denied' ? ['wall'] : ['wall','stories']).map(name=>({name})) });
  if (method === 'groups.getById') {
    assert.equal(body.has('group_id'),false);
    return answer({groups:[{id:mode === 'mismatch' ? 77 : 321,name:'Test group'}]});
  }
  if (method === 'stories.getPhotoUploadServer') {
    assert.equal(body.get('group_id'),'321');
    assert.equal(body.get('add_to_news'),'1');
    return answer({upload_url:mode === 'badhost' ? 'https://pu.vk.com.example.org/upload.php?secret' : 'https://pu.vk.com/x/upload.php?secret'});
  }
  if (method === 'stories.save') {
    assert.equal(body.get('upload_results'),'ticket-' + uploads);
    saves++;
    if(saves === 2) throw new TypeError('simulated lost reply ticket-secret');
    return answer({items:[{id:100+saves,owner_id:mode === 'badReceipt' ? -99 : -321,type:'photo'}]});
  }
  throw new Error('unexpected method ' + method);
};
try {
  assert.equal(PLATFORM_CAPABILITIES.vk.supportsStories,true);
  const { account, capabilityProfile } = await saveAndCheckSocialAccount({platform:'vk',name:'Test VK',
    credentials:{accessToken:'test-story-community-access-token',destinationKind:'COMMUNITY',groupId:'321'}});
  assert.equal(capabilityProfile.semantic.publicationReadiness.STORY.state,'READY', JSON.stringify(capabilityProfile.semantic));
  assert.notEqual(capabilityProfile.semantic.publicationReadiness.IMAGE.state,'READY');
  assert.equal(uploads,0);
  const accountId=account.id;
  const app = await buildApp();
  await app.ready();
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: process.env.ADMIN_PASSWORD } });
  assert.equal(login.statusCode, 200, login.body);
  const cookie = String(login.headers['set-cookie']).split(';')[0];
  const payload = {projectId, title:'Фотоистория',body:'',contentFormat:'VK_STORY',scheduleMode:'MANUAL',targetAccountIds:[accountId]};
  const create = body=>app.inject({ method:'POST',url:'/api/posts',headers:{cookie},payload:body });
  assert.equal((await create({...payload, body:'discarded?'})).statusCode,400);
  assert.equal((await create({...payload,targetAccountIds:[]})).statusCode,400);
  const created=await create(payload);
  assert.equal(created.statusCode, 201, created.body);
  let post = created.json();
  const target = db.prepare('SELECT id FROM post_targets WHERE post_id=? AND account_id=?').get(post.id, accountId);
  assert.ok(target?.id);
  assert.equal(post.publication_kind,'STORY');
  assert.equal(post.content_format,'STORY_SEQUENCE');
  for (let index = 0; index < 3; index += 1) {
  const bytes = await sharp({ create: { width: 420, height: 440, channels: 3, background: { r: 20 + index * 20, g: 40, b: 60 } } }).jpeg({ quality: 70 }).toBuffer();
  const saved = await saveImageVersioned(post.id, `story-${index + 1}.jpg`, bytes, post.content_version);
  post.content_version = saved.contentVersion;
  }
  const preview = platformPreviews(post.id).find(row=>row.targetId===target.id);
  assert.equal(preview.media.length,3);
  assert.ok(preview.media.every(m=>m.width===1080 && m.height===1920 && m.role==='story_item'));
  assert.equal(preview.issues.some(i=>i.severity==='error'),false,JSON.stringify(preview.issues));
  const revision = versioning.snapshotContentRevision(post.id, post.content_version, 'vk-story-test');
  const preflight = publisher.preflightRevision(revision.id);
  assert.equal(preflight.ok, true, JSON.stringify(preflight.issues));
  versioning.markReadyRevision(post.id, post.content_version, revision.id);
  const {decryptJson}=await import('../dist/crypto.js');
  const creds=decryptJson(db.prepare('SELECT credentials_encrypted FROM social_accounts WHERE id=?').get(accountId).credentials_encrypted);
  const input={postId:post.id,title:'',text:'',publicMediaUrls:[],publicationKind:'STORY',contentFormat:'STORY_SEQUENCE',
    credentials:creds,media:versioning.revisionMedia(revision)};
  await assert.rejects(()=>vkPublisher.publish(input),/кадров/);
  for (mode of ['badhost','mismatch','denied']) {
    await assert.rejects(()=>vkPublisher.publishUnit(input,0),err=>err.outcomeUnknown===false && !err.message.includes('secret'));
  }
  assert.equal(uploads,0);
  mode='ok';
  await publisher.publishPost(post.id);
  let units=delivery.listPublicationUnits(target.id);
  assert.deepEqual(units.map(u=>u.state),['PUBLISHED','RECOVERY_NEEDED','PENDING']);
  assert.equal(units[0].external_id,'-321_101');
  assert.equal(units[0].external_url,'https://vk.com/story-321_101');
  assert.ok(!JSON.stringify(units).includes('ticket'));
  assert.equal(saves,2);
  assert.equal(db.prepare('SELECT status FROM posts WHERE id=?').get(post.id).status, 'PARTIAL');

  const genericRetry = await app.inject({ method: 'POST', url: `/api/targets/${target.id}/retry`, headers: { cookie } });
  assert.equal(genericRetry.statusCode, 409, genericRetry.body);
  assert.match(genericRetry.json().error, /multi-unit|PublicationUnit/i);
  const confirmAbsent = await app.inject({ method: 'POST', url: `/api/publication-units/${units[1].id}/recovery/confirm-not-published`, headers: { cookie } });
  assert.equal(confirmAbsent.statusCode, 200, confirmAbsent.body);
  units = delivery.listPublicationUnits(target.id);
  assert.deepEqual(units.map((unit) => unit.state), ['PUBLISHED', 'RETRY', 'PENDING']);

  const continued = await app.inject({ method: 'POST', url: `/api/targets/${target.id}/sequence/continue`, headers: { cookie } });
  assert.equal(continued.statusCode, 200, continued.body);
  units = delivery.listPublicationUnits(target.id);
  assert.deepEqual(units.map((unit) => unit.state), ['PUBLISHED', 'PUBLISHED', 'PUBLISHED']);
  assert.deepEqual(units.map((unit) => unit.attempts), [1, 2, 1]);
  assert.deepEqual(units.map(u=>u.external_id),['-321_101','-321_103','-321_104']);
  assert.equal(saves,4);
  mode='badReceipt';
  await assert.rejects(()=>vkPublisher.publishUnit(input,0),e=>e.outcomeUnknown===true);
  assert.equal(calls.includes('wall.post'),false);
  assert.equal(calls.some(c=>c.startsWith('photos.')),false);
  assert.equal(db.prepare('SELECT state FROM post_targets WHERE id=?').get(target.id).state, 'PUBLISHED');
  assert.equal(db.prepare('SELECT status FROM posts WHERE id=?').get(post.id).status, 'PUBLISHED');
  mode='ok';
  await app.listen({host:'127.0.0.1',port:18109});
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    page.setDefaultTimeout(9000);
    const errors=[];
    page.on('pageerror', e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:'+app.server.address().port+'/calendar');
    await page.locator('#password').fill(process.env.ADMIN_PASSWORD);
    await page.locator('#login-form button[type="submit"]').click();
    await page.locator('#calendar-create-day').click();
    assert.equal(await page.locator('#qc-mode').inputValue(),'AT');
    assert.ok(await page.locator('#qc-datetime').inputValue());
    await page.locator('#qc-story').click();
    assert.equal(await page.locator('#qc-video-file').isDisabled(),true);
    assert.equal(await page.locator('#qc-text').isVisible(),false);
    await page.locator('input[name="qc-account"]').check();
    const frame=await sharp({create:{width:360,height:640,channels:3,background:'#174c65'}}).jpeg().toBuffer();
    await page.locator('#qc-files').setInputFiles({name:'test.jpg',mimeType:'image/jpeg',buffer:frame});
    await page.locator('#qc-datetime').fill('2034-06-20T12:00');
    await page.locator('#qc-save').click();
    await page.waitForFunction(()=>document.querySelector('#qc-status')?.textContent.includes('Черновик сохранён'),null,{timeout:9000})
      .catch(async()=>assert.fail(await page.locator('#qc-status').innerText()));
    assert.equal(await page.locator('#qc-feed').isDisabled(),true);
    assert.equal(db.prepare("SELECT count(*) AS n FROM posts WHERE status='DRAFT' AND publication_kind='STORY'").get().n,1);
    assert.deepEqual(errors,[]);
    assert.equal(saves,5);
  } finally { await browser.close(); }
  mode = 'denied';
  const { recheckSocialAccount } = await import('../dist/social-account-credentials.js');
  const denied = await recheckSocialAccount(accountId);
  assert.notEqual(denied.capabilityProfile.semantic.publicationReadiness.STORY.state, 'READY');
  const afterRevoke = decryptJson(db.prepare('SELECT credentials_encrypted FROM social_accounts WHERE id=?')
    .get(accountId).credentials_encrypted);
  assert.equal(Object.hasOwn(afterRevoke, 'storyPublishReady'), false);
  assert.equal(afterRevoke.accessToken === creds.accessToken, true);
  assert.equal(afterRevoke.textPublishReady, true);
  assert.equal((await create(payload)).statusCode, 400);
  await app.close();
  console.log('VK-STORY-COMMUNITY-001 passed');
} finally {
  globalThis.fetch=original;
  db.close();
  await fs.rm(dataDir,{recursive:true,force:true});
}
