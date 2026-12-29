import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pub-mini-'));
const origin = 'http://127.0.0.1:18164';
const client = '21436587';
const manual = process.argv.includes('--owner');
Object.assign(process.env, { NODE_ENV:'test', PUBLIC_BASE_URL:origin, DATA_DIR:dir,
  VK_MINI_APP_ID:manual ? '' : client, VK_ID_CLIENT_ID:'88877766', ADMIN_PASSWORD:'some-admin-password-for-ci',
  APP_MASTER_KEY:'test-master-key-for-the-temporary-mini-app-environment' });
const { db, migrate } = await import('../dist/db.js');
const { decryptJson } = await import('../dist/crypto.js');
const { buildApp } = await import('../dist/app.js');
const { saveAndCheckSocialAccount, expiredMiniPhotos } = await import('../dist/social-account-credentials.js');
const { readCapabilityProfile } = await import('../dist/social-credential-capability.js');
const { checkVkPhotoUploadAccess } = await import('../dist/platforms/vk.js');
migrate();
const app = await buildApp();
const original = globalThis.fetch, clock = Date.now;
const primary = 'test-group-holder';
const upload = 'test-photo-holder';
const secret = 'test-mini-private';
const code = 'single-test-opaque-code';
let browser, fault, exchanges = 0, writes = 0, uploadChecks = 0, genericChecks = 0;
const blank = 'https://oauth.vk.com/blank.html';
const leaks = [primary, upload, secret, code, 'provider-reflection'];
const safe = value => {
  for (const marker of leaks) assert.equal(JSON.stringify(value).includes(marker), false, 'private field leaked');
};
const apiError = error_code => Response.json({error:{error_code, error_msg:'provider-reflection'}});
const ok = response => Response.json({response});
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  const body = new URLSearchParams(init.body);
  if (url.origin === 'https://oauth.vk.com') {
    exchanges++;
    assert.equal(url.href,'https://oauth.vk.com/access_token');
    assert.equal(init.redirect,'error');
    assert.equal(init.method,'POST');
    assert.equal(body.get('client_id'),client);
    assert.equal(body.get('client_secret'),secret);
    assert.equal(body.get('code'),code);
    assert.equal(body.get('redirect_uri'),blank);
    if (fault === 'invalid') return Response.json({error:'invalid_client',error_description:'provider-reflection '+secret},{status:401});
    if (fault === 'network') throw new Error('provider-reflection '+secret);
    return Response.json({access_token:upload, expires_in:fault === 'short' ? 1 : 86400, user_id:fault === 'wrong' ? 9 : 42});
  }
  const token = body.get('access_token');
  assert.equal(url.origin,'https://api.vk.com');
  switch (url.pathname.split('/').pop()) {
    case 'groups.getTokenPermissions': assert.equal(token,primary); return ok({permissions:[{name:'wall'}]});
    case 'groups.getById': assert.equal(token,primary); return ok({groups:[{id:12345, name:'Group'}]});
    case 'account.getAppPermissions': genericChecks++; return apiError(1051);
    case 'users.get': assert.equal(token,upload); return fault==='user' ? apiError(1051) : ok([{id:42}]);
    case 'photos.getWallUploadServer':
      uploadChecks++;
      assert.equal(body.get('group_id'),'12345');
      assert.equal(token,upload);
      return fault === 'denied' ? apiError(15) : ok({upload_url:fault==='host' ? 'https://pu.vk.com.invalid/test' : 'https://pu.vk.com/test'});
    default: writes++; throw new Error('unexpected VK operation');
  }
};
try {
  await app.ready();
  const { account } = await saveAndCheckSocialAccount({
    name:'Community',platform:'vk',credentials:{ accessToken:primary, groupId:'12345', destinationKind:'COMMUNITY' }
  });
  const read = () => db.prepare('SELECT * FROM social_accounts WHERE id=?').get(account.id);
  const first = read();
  const target = { ...(manual ? {clientId:client} : {}),accountId:account.id, groupId:'12345', expectedCredentialVersion:first.credential_version};
  const login = async () => String((await app.inject({method:'POST',url:'/api/auth/login',
    payload:{password:process.env.ADMIN_PASSWORD}})).headers['set-cookie']).split(';')[0];
  const headers = { cookie:await login(), origin };
  const req = (route, payload, auth=headers) => app.inject({
    url:'/api/vk/mini/'+route, method:'POST', headers:auth, payload
  });
  const start = async () => {
    const res = await req('start',target);
    assert.equal(res.statusCode,200,res.body);
    const link = new URL(res.json().authorizationUrl);
    assert.equal(link.origin+link.pathname,'https://oauth.vk.com/authorize');
    const p = link.searchParams;
    assert.equal(p.get('client_id'),client);
    assert.equal(p.get('scope'),'photos');
    assert.equal(p.get('response_type'),'code');
    assert.equal(p.get('redirect_uri'),blank);
    assert.equal(p.has('client_secret'),false);
    return p.get('state');
  };
  const reply = (state, host = blank) => host+'#code='+code+'&state='+state;
  const answer = authorizationResponse => ({accountId:account.id,authorizationResponse,clientSecret:secret});
  const finish = async (address, diagnostic, auth) => {
    const res = await req('finish',answer(address),auth);
    safe(res.body);
    assert.ok(res.statusCode >= 400);
    assert.equal(res.json().diagnosticCode,diagnostic,res.body);
  };
  assert.equal((await req('start',target,{})).statusCode,401);
  assert.equal((await req('finish',answer('bad'),{})).statusCode,401);
  assert.equal((await req('start',target,{...headers,origin:'https://other.test'})).statusCode,403);
  assert.ok((await req('start',{...target,groupId:'11111'})).statusCode >= 400);
  assert.ok((await req('start',{...target,expectedCredentialVersion:0})).statusCode >= 400);
  const config = await app.inject({method:'GET',url:'/api/vk/mini/config',headers});
  assert.deepEqual(config.json(), {clientId:manual ? null : client, allowSelection:manual});
  const badChoices = manual ? [null,undefined,1234,'0','-1',' 1234','1.2','1234567890123456','88877766'] : ['12345', null];
  for (const clientId of badChoices) {
    assert.equal((await req('start',{...target,clientId})).statusCode,400);
  }
  const bound = reply(await start());
  assert.equal((await req('finish',{...answer(bound),clientId:'999'})).statusCode,400);
  const oldPin = process.env.VK_MINI_APP_ID;
  process.env.VK_MINI_APP_ID = manual ? client : '';
  await finish(bound,'VK_MINI_STATE');
  process.env.VK_MINI_APP_ID = 'not-a-number';
  assert.equal((await req('start',{...target,clientId:client})).statusCode,403);
  process.env.VK_MINI_APP_ID = oldPin;
  assert.equal(exchanges,0);
  const stale = await start();
  const state = await start();
  await finish(reply(stale),'VK_MINI_STATE');
  await finish(reply(state),'VK_MINI_STATE',{origin,cookie:await login()});
  for (const invalid of [reply(state,blank+'.evil'),reply(state).replace('https:','http:'),
    reply(state, 'https://oauth.vk.com@evil.example/blank.html'), reply(state)+'&code=extra',
    reply(state)+'&access_token=unexpected', reply(state)+'?state=x', reply(state)+'&state='+state,
    reply(state).replace(code,'vk1.a.bearer'), 'https://example.test/#code='+code+'&state='+state]) {
    await finish(invalid,'VK_MINI_RESPONSE');
  }
  assert.equal(exchanges,0);
  Date.now = () => clock()+610000;
  await finish(reply(state),'VK_MINI_STATE');
  Date.now = clock;
  for (const [mode, diagnostic] of [
    ['invalid','VK_MINI_CLIENT'],['network','VK_MINI_NETWORK'],['short','VK_MINI_EXCHANGE'],
    ['user','VK_MINI_USER'],['host','VK_MINI_UPLOAD'],
    ['wrong','VK_MINI_OWNER'],['denied','VK_MINI_UPLOAD']
  ]) {
    fault = mode;
    const url = reply(await start()).replace('#','?');
    const before = exchanges;
    await finish(url, diagnostic);
    await finish(url, 'VK_MINI_STATE');
    assert.equal(exchanges,before+1);
    assert.deepEqual(read(),first);
  }
  fault = null;
  const old = reply(await start());
  db.prepare('UPDATE social_accounts SET credential_version=credential_version+1 WHERE id=?').run(account.id);
  const before = exchanges;
  await finish(old,'VK_MINI_CONFLICT');
  assert.equal(exchanges,before);
  db.prepare('UPDATE social_accounts SET credential_version=? WHERE id=?').run(first.credential_version, account.id);

  await app.listen({host:'127.0.0.1',port:18164});
  browser = await chromium.launch({channel:'chrome', headless:true});
  const page = await browser.newPage({viewport:{width:390,height:844}});
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.goto(origin+'/socials');
  await page.locator('#password').fill(process.env.ADMIN_PASSWORD);
  await page.locator('#login-form button[type=submit]').click();
  await page.locator('.operator-mini-open').click();
  if (manual) {
    const choice = page.locator('.operator-mini-choice');
    await choice.locator('.mini-client').fill(client);
    await choice.locator('button[type=submit]').click();
  }
  const form = page.locator('.operator-mini-photo');
  const link = new URL(await form.locator('.mini-authorize').getAttribute('href'));
  assert.equal(link.searchParams.get('client_id'),client);
  assert.equal(link.searchParams.get('scope'),'photos');
  assert.equal(await form.locator('.mini-secret').getAttribute('type'),'password');
  const address = reply(link.searchParams.get('state'),'https://oauth.vk.ru/blank.html');
  await form.locator('.mini-response').fill(address);
  await form.locator('.mini-secret').fill(secret);
  const result = page.waitForResponse(r => r.url() === origin+'/api/vk/mini/finish');
  await form.locator('button[type=submit]').click();
  const response = await result;
  assert.equal(response.status(),200,await response.text());
  safe(await response.text());
  await page.getByText('VK подтвердил подготовку фото',{exact:false}).waitFor();
  assert.equal(page.url(),origin+'/socials');
  safe(await page.evaluate(()=>[document.body.innerText,JSON.stringify(localStorage),JSON.stringify(sessionStorage)]));
  assert.deepEqual(errors,[]);
  const saved = read();
  const pair = decryptJson(saved.credentials_encrypted);
  assert.equal(pair.accessToken,primary);
  assert.equal(pair.uploadAccessToken,upload);
  assert.equal(pair.uploadUserId,'42');
  assert.equal(pair.photoPublishReady,true);
  assert.equal(pair.videoPublishReady,false);
  assert.equal(pair.vkMiniGrant.clientId,client);
  assert.equal(pair.vkMiniGrant.ownerSelected,manual ? true : undefined);
  await checkVkPhotoUploadAccess(pair);
  process.env.VK_MINI_APP_ID = manual ? '90000001' : '';
  await assert.rejects(checkVkPhotoUploadAccess(pair),/владельца ключа/);
  process.env.VK_MINI_APP_ID = oldPin;
  assert.equal(saved.enabled,first.enabled);
  assert.equal(saved.name,first.name);
  assert.equal(saved.credential_version,first.credential_version+1);
  assert.ok(!JSON.stringify(pair).includes(secret) && !JSON.stringify(pair).includes(code));
  const profile = readCapabilityProfile(account.id);
  assert.equal(profile.semantic.publicationReadiness.CAROUSEL.state,'READY');
  assert.equal(expiredMiniPhotos(profile),false);
  const accounts = () => app.inject({method:'GET',url:'/api/accounts',headers});
  safe((await accounts()).body);
  safe(db.prepare('SELECT * FROM publication_events').all());
  const count = uploadChecks;
  Date.now = () => pair.vkMiniGrant.expiresAt+1000;
  assert.equal(expiredMiniPhotos(profile),true);
  await assert.rejects(checkVkPhotoUploadAccess(pair),/истёк/);
  assert.equal(uploadChecks,count);
  Date.now = clock;
  assert.equal(genericChecks,0,'Mini App access is proved by the actual upload server and bound user');
  assert.equal(writes,0);
  console.log('VK-MINI-PHOTO-001 PASS. Photo-only OAuth, safety gates, browser attachment, expiry, zero writes.');
} finally {
  Date.now = clock;
  globalThis.fetch = original;
  await browser?.close();
  await app.close();
  db.close();
  await fs.rm(dir,{force:true,recursive:true});
}
