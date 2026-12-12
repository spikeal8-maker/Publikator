import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const ADMIN_PASSWORD = 'vk-oauth-complete-password';
const APP_MASTER_KEY = 'vk-oauth-complete-master-key-longer-than-thirty-two-characters';
const CLIENT_ID = '12345678';
const CLIENT_SECRET = 'vk-test-secret-never-expose';
const REDIRECT_URI = 'https://publisher.example.test/api/vk/oauth/callback';
const USER_TOKEN = 'vk-user-token-never-expose';
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'publikator-vk-oauth-complete-'));

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = dataDir;
process.env.ADMIN_PASSWORD = ADMIN_PASSWORD;
process.env.APP_MASTER_KEY = APP_MASTER_KEY;
process.env.PUBLIC_BASE_URL = 'https://publisher.example.test';
process.env.VK_OAUTH_CLIENT_ID = CLIENT_ID;
process.env.VK_OAUTH_CLIENT_SECRET = CLIENT_SECRET;
process.env.VK_OAUTH_REDIRECT_URI = REDIRECT_URI;

const { db, migrate } = await import('../dist/db.js');
const { encryptJson, decryptJson } = await import('../dist/crypto.js');
const { saveCapabilityProfile, readCapabilityProfile } = await import('../dist/social-credential-capability.js');
const { buildApp } = await import('../dist/app.js');
migrate();
const app = await buildApp();
await app.ready();

const originalFetch = globalThis.fetch;
const calls = [];
const GROUP_TOKEN = 'fixture-group-secret-for-oauth';
let allowWall = true;
let allowVideo = false;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  if (url.origin === 'https://oauth.vk.com' && url.pathname === '/access_token') {
    calls.push('token');
    assert.equal(url.searchParams.get('client_id'), CLIENT_ID);
    assert.equal(url.searchParams.get('client_secret'), CLIENT_SECRET);
    assert.equal(url.searchParams.get('redirect_uri'), REDIRECT_URI);
    assert.equal(url.searchParams.get('code'), 'test-code');
    assert.equal(init.redirect, 'error');
    return new Response(JSON.stringify({ access_token: USER_TOKEN, user_id: 123, expires_in: 0 }), {
      status: 200, headers: { 'content-type': 'application/json' }
    });
  }
  const method = /\/method\/([^/?]+)/.exec(url.pathname)?.[1];
  assert.ok(method, `unexpected fetch ${url.origin}${url.pathname}`);
  calls.push(method);
  const body = new URLSearchParams(String(init.body || ''));
  if (body.get('access_token') === GROUP_TOKEN) {
    if (method === 'groups.getTokenPermissions') return Response.json({
      response: { permissions: allowWall ? [{name:'wall'}] : [] }
    });
    assert.equal(method, 'groups.getById');
    assert.equal(body.has('group_id'), false);
    return Response.json({response:{groups:[{id:234903751,name:'Test group'}]}});
  }
  assert.equal(body.get('access_token'), USER_TOKEN);
  if (method === 'groups.getTokenPermissions') return new Response(JSON.stringify({
    error: { error_code: 27, error_msg: 'This method is unavailable for USER token' }
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (method === 'account.getAppPermissions') return new Response(JSON.stringify({
    response: allowVideo ? 8208 : 8192
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (method === 'users.get') return new Response(JSON.stringify({
    response: [{ id: 123, first_name: 'Test', last_name: 'User', screen_name: 'testuser' }]
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (method === 'groups.getById') {
    assert.equal(body.get('group_id'), '234903751');
    return new Response(JSON.stringify({ response: { groups: [{ id: 234903751, name: 'Test group', screen_name: 'testgroup', is_admin: 1 }] } }), {
      status: 200, headers: { 'content-type': 'application/json' }
    });
  }
  if (method === 'photos.getWallUploadServer') {
    assert.equal(body.get('group_id'), '234903751');
    return new Response(JSON.stringify({ response: { upload_url: 'https://upload.vk.test/photo' } }), {
      status: 200, headers: { 'content-type': 'application/json' }
    });
  }
  throw new Error(`unexpected VK method ${method}`);
};

try {
  const unauthenticated = await app.inject({ method: 'GET', url: '/api/vk/oauth/start' });
  assert.equal(unauthenticated.statusCode, 401);

  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: ADMIN_PASSWORD } });
  assert.equal(login.statusCode, 200, login.body);
  const cookie = String(login.headers['set-cookie']).split(';')[0];

  const invalid = await app.inject({ method: 'GET', url: '/api/vk/oauth/callback?state=invalid&code=test-code' });
  assert.equal(invalid.statusCode, 400);
  assert.equal(calls.length, 0, 'invalid state must never exchange a code');

  const startUrl = '/api/vk/oauth/start?name=Test%20connection&destinationKind=COMMUNITY&groupId=-234903751';
  const start = await app.inject({ method: 'GET', url: startUrl, headers: { cookie } });
  assert.equal(start.statusCode, 200, start.body);
  const authorizationUrl = new URL(start.json().authorizationUrl);
  assert.equal(authorizationUrl.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(authorizationUrl.searchParams.get('redirect_uri'), REDIRECT_URI);
  assert.equal(authorizationUrl.searchParams.get('response_type'), 'code');
  assert.equal(authorizationUrl.searchParams.has('client_secret'), false);
  const state = authorizationUrl.searchParams.get('state');
  assert.ok(state);

  const callback = await app.inject({
    method: 'GET', url: `/api/vk/oauth/callback?state=${encodeURIComponent(state)}&code=test-code`
  });
  assert.equal(callback.statusCode, 302, callback.body);
  assert.match(String(callback.headers.location), /^\/socials\?vk_oauth_result=/);
  assert.deepEqual(calls.slice(0, 4), ['token', 'users.get', 'groups.getById', 'photos.getWallUploadServer']);
  assert.ok(calls.includes('groups.getTokenPermissions'));
  assert.ok(calls.includes('account.getAppPermissions'));
  assert.ok(calls.includes('photos.getWallUploadServer'));
  assert.equal(calls.includes('wall.post'), false, 'inspection cannot publish');
  assert.equal(JSON.stringify(callback.headers).includes(USER_TOKEN), false);
  assert.equal(JSON.stringify(callback.headers).includes(CLIENT_SECRET), false);

  const ticket = new URL(String(callback.headers.location), 'https://publisher.example.test').searchParams.get('vk_oauth_result');
  assert.ok(ticket);
  const resultUnauthenticated = await app.inject({ method: 'GET', url: `/api/vk/oauth/result?ticket=${ticket}` });
  assert.equal(resultUnauthenticated.statusCode, 401);
  const result = await app.inject({ method: 'GET', url: `/api/vk/oauth/result?ticket=${ticket}`, headers: { cookie } });
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().ok, true);
  assert.equal(result.body.includes(USER_TOKEN), false);
  const replayResult = await app.inject({ method: 'GET', url: `/api/vk/oauth/result?ticket=${ticket}`, headers: { cookie } });
  assert.equal(replayResult.statusCode, 404);

  const rows = db.prepare("SELECT * FROM social_accounts WHERE platform='vk'").all();
  assert.equal(rows.length, 1);
  const stored = decryptJson(rows[0].credentials_encrypted);
  assert.equal(stored.accessToken, USER_TOKEN);
  assert.equal(stored.destinationKind, 'COMMUNITY');
  assert.equal(stored.groupId, '234903751');
  assert.equal(stored.authKind, 'USER');
  assert.equal(rows[0].name, 'Test connection');
  const list = await app.inject({ method: 'GET', url: '/api/accounts', headers: { cookie } });
  assert.equal(list.statusCode, 200);
  assert.equal(list.body.includes(USER_TOKEN), false);

  const noReplayBefore = calls.length;
  const replay = await app.inject({
    method: 'GET', url: `/api/vk/oauth/callback?state=${encodeURIComponent(state)}&code=test-code`
  });
  assert.equal(replay.statusCode, 400);
  assert.equal(calls.length, noReplayBefore, 'replayed state must not call VK');

  const deniedStart = await app.inject({ method: 'GET', url: startUrl, headers: { cookie } });
  const deniedState = new URL(deniedStart.json().authorizationUrl).searchParams.get('state');
  const denied = await app.inject({ method: 'GET', url: `/api/vk/oauth/callback?state=${deniedState}&error=access_denied` });
  assert.equal(denied.statusCode, 302);
  assert.equal(calls.length, noReplayBefore, 'denied authorization must not exchange a code');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM social_accounts WHERE platform='vk'").get().count, 1);

  // Re-authorizing an existing VK destination is a credential mutation.
  saveCapabilityProfile(rows[0].id, {
    inspectionCompleted: true,
    providerType: 'USER',
    credential: {
      validity: 'CONFIRMED', identity: 'Test User', ownerId: '123',
      declaredPermissions: ['wall', 'photos'], permissionsSource: 'test'
    },
    destination: {
      resolutionState: 'CONFIRMED', kind: 'COMMUNITY', id: '234903751',
      name: 'Test group', role: 'publisher', ownershipConfirmed: true
    },
    methods: [],
    publicationEvidence: {
      TEXT: { state: 'CONFIRMED' },
      IMAGE: { state: 'CONFIRMED' },
      CAROUSEL: { state: 'CONFIRMED' }
    },
    runtimePrerequisites: [],
    remediation: [],
    warnings: [],
    adapterCapability: { TEXT: true, IMAGE: true, CAROUSEL: true, VIDEO: false, SHORT: false, STORY: false }
  });
  const beforeRenewalProfile = readCapabilityProfile(rows[0].id);
  assert.equal(beforeRenewalProfile.accessLevel, 'FULL');
  const again = await app.inject({ method: 'GET', url: startUrl, headers: { cookie } });
  const againState = new URL(again.json().authorizationUrl).searchParams.get('state');
  const updatedCallback = await app.inject({
    method: 'GET', url: `/api/vk/oauth/callback?state=${encodeURIComponent(againState)}&code=test-code`
  });
  assert.equal(updatedCallback.statusCode, 302, updatedCallback.body);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM social_accounts WHERE platform='vk'").get().count, 1);
  const updated = db.prepare('SELECT id,credential_version,enabled FROM social_accounts WHERE id=?').get(rows[0].id);
  assert.equal(updated.credential_version, 2);
  assert.equal(updated.enabled, 1, 'server-confirmed IMAGE may stay enabled');
  const afterRenewalProfile = readCapabilityProfile(rows[0].id);
  assert.equal(afterRenewalProfile.credentialVersion, 2);
  assert.equal(afterRenewalProfile.profileCurrent, true);
  assert.equal(afterRenewalProfile.accessLevel, 'PARTIAL',
    'renewal must not pretend public wall.post was proven during inspection');
  assert.equal(afterRenewalProfile.semantic.publicationReadiness.IMAGE.state, 'READY');
  assert.notEqual(afterRenewalProfile.semantic.publicationReadiness.TEXT.state, 'READY');
  assert.notEqual(afterRenewalProfile.profileFingerprint, beforeRenewalProfile.profileFingerprint,
    'new credential_version invalidates prior FULL fingerprint');
  assert.equal(calls.filter((item) => item === 'wall.post').length, 0);

  // VK-OAUTH-GROUP-001. A verified GROUP must remain the wall publisher.
  const { replaceSocialAccountCredentials } = await import('../dist/social-credential-capability.js');
  const accountId = rows[0].id;
  replaceSocialAccountCredentials(accountId, encryptJson({
    authKind:'COMMUNITY', destinationKind:'COMMUNITY', groupId:'234903751',
    accessToken:GROUP_TOKEN, apiVersion:'5.199'
  }));
  db.prepare("UPDATE social_accounts SET name='Original group',enabled=0 WHERE id=?").run(accountId);
  const readGroup = () => db.prepare('SELECT * FROM social_accounts WHERE id=?').get(accountId);
  const begin = async () => {
    const started = await app.inject({method:'GET',url:startUrl,headers:{cookie}});
    return new URL(started.json().authorizationUrl).searchParams.get('state');
  };
  const complete = async nonce => {
    const response = await app.inject({method:'GET',url:'/api/vk/oauth/callback?state='+nonce+'&code=test-code'});
    assert.equal(response.statusCode,302);
    const id = new URL(response.headers.location,'https://publisher.example.test').searchParams.get('vk_oauth_result');
    const result = await app.inject({method:'GET',url:'/api/vk/oauth/result?ticket='+id,headers:{cookie}});
    assert.equal(result.statusCode,200);
    for (const secret of [GROUP_TOKEN,USER_TOKEN,CLIENT_SECRET]) {
      assert.equal((JSON.stringify(response.headers)+result.body).includes(secret),false);
    }
    return result.json();
  };
  const original = readGroup();
  allowWall = false;
  assert.equal((await complete(await begin())).ok,false);
  assert.deepEqual(readGroup(),original);
  allowWall = true;
  allowVideo = true;
  const stale = await begin();
  const consent = await begin();
  const ok = await complete(consent);
  assert.equal(ok.ok,true,JSON.stringify(ok));
  assert.match(ok.message,/Основной ключ сообщества сохранён/);
  const attached = readGroup();
  const roles = decryptJson(attached.credentials_encrypted);
  assert.equal(roles.accessToken,GROUP_TOKEN);
  assert.equal(roles.uploadAccessToken,USER_TOKEN);
  assert.equal(roles.authKind,'COMMUNITY');
  assert.equal(roles.uploadUserId,'123');
  assert.equal(roles.groupId,'234903751');
  assert.equal(roles.videoPublishReady,true);
  assert.equal(roles.photoPublishReady,true);
  assert.equal(roles.textPublishReady,true);
  assert.equal(attached.name,original.name);
  assert.equal(attached.enabled,0);
  assert.equal(attached.credential_version,original.credential_version+1);
  assert.equal(readCapabilityProfile(accountId).profileCurrent,true);
  assert.equal((await complete(stale)).ok,false);
  const reused = await app.inject({method:'GET',url:'/api/vk/oauth/callback?state='+consent+'&code=test-code'});
  assert.equal(reused.statusCode,400);
  allowVideo = false;
  assert.equal((await complete(await begin())).ok,false,'never silently lose verified video');
  assert.deepEqual(readGroup(),attached);
  assert.equal(calls.includes('wall.post'),false);
  assert.equal(calls.includes('video.save'),false);

  const source = await fs.readFile(new URL('../public/operator-pages-v4.js', import.meta.url), 'utf8');
  assert.match(source, /operator-vk-oauth/);
  assert.match(source, /vk_oauth_result/);
  console.log(JSON.stringify({ ok: true, checkpoint: 'VK-OAUTH-COMPLETE', created: true,
    stateReplayBlocked: true, deniedNoSideEffect: true, tokenEncrypted: true,
    callbackWithoutSessionCookie: true, wallPostDuringCheck: false }, null, 2));
} finally {
  globalThis.fetch = originalFetch;
  await app.close().catch(() => undefined);
  db.close();
  await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
}
