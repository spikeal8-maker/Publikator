import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'publikator-vk-id-'));
const origin = 'https://pub.example.test';
Object.assign(process.env, { NODE_ENV:'test', DATA_DIR:dataDir, PUBLIC_BASE_URL:origin,
  ADMIN_PASSWORD:'private-fixture-password', APP_MASTER_KEY:'vk-id-test-master-key-much-longer-than-thirty-two-characters' });
delete process.env.PUBLIKATOR_SEARCH_GATEWAY;
const { db, migrate } = await import('../dist/db.js');
const { decryptJson } = await import('../dist/crypto.js');
const { buildApp } = await import('../dist/app.js');
const { refreshVkIdAccount, saveAndCheckSocialAccount } = await import('../dist/social-account-credentials.js');
const { readCapabilityProfile } = await import('../dist/social-credential-capability.js');
migrate();
const app = await buildApp();
const originalFetch = globalThis.fetch;
const groupToken = 'test-123-group-secret';
const device = 'test-456-device-id';
const code = 'fixture-authorization-code';
const clientId = '87654321';
const names = new Set([groupToken, code, device, 'test-refresh-', 'test-user-', 'untrusted-upstream']);
function noSecrets(value) {
  for (const secret of names) assert.ok(!JSON.stringify(value).includes(secret), 'secret in public response or diagnostic');
}
let fault, exchanges = 0, refreshes = 0, writeCalls = 0, maskProbes = 0, uploadProbes = 0;
const identityOnly = () => ['scope','profile','unavailable','badMask','maskConfirmed','maskDenied','notAdmin','groupForbidden'].includes(fault);
const challenges = new Map();
const error = error_code => Response.json({error:{error_code, error_msg:'untrusted-upstream'}});
globalThis.fetch = async (input, init) => {
  const url = new URL(input), p = url.searchParams, body = new URLSearchParams(init.body);
  if (url.origin === 'https://id.vk.ru') {
    assert.equal(url.pathname, '/oauth2/auth');
    assert.equal(init.method,'POST');
    assert.equal(init.redirect,'error');
    assert.equal(p.get('redirect_uri'),origin + '/api/vk/oauth/callback');
    assert.equal(p.get('device_id'),device);
    assert.equal(p.get('client_id'),clientId);
    assert.ok(!url.href.includes(code) && !url.href.includes('test-refresh-'));
    assert.ok(!p.has('client_secret') && !body.has('client_secret'));
    const state = p.get('state');
    const renew = p.get('grant_type') === 'refresh_token';
    if (renew) {
      refreshes++;
      assert.ok(body.get('refresh_token').startsWith('test-refresh-'));
      assert.ok(!p.has('code_verifier'));
    } else {
      exchanges++;
      assert.equal(body.get('code'),code);
      assert.equal(p.get('grant_type'),'authorization_code');
      assert.equal(createHash('sha256').update(p.get('code_verifier')).digest('base64url'),challenges.get(state));
    }
    if (fault === 'upstream') return Response.json({error:'untrusted-upstream',access_token:groupToken},{status:400});
    return Response.json({
      state: fault === 'state' ? 'wrong' : state, user_id: fault === 'owner' ? 999 : 123,
      refresh_token: 'test-refresh-' + (exchanges + refreshes), access_token: 'test-user-' + (exchanges + refreshes),
      expires_in: renew ? 3600 : 60, scope: identityOnly() ? 'vkid.personal_info' : 'photos wall groups'
    });
  }
  assert.equal(url.origin, 'https://api.vk.com');
  const token = body.get('access_token');
  const group = token === groupToken;
  assert.ok(group || token.startsWith('test-user-'));
  const method = url.pathname.split('/').pop();
  switch (method) {
    case 'groups.getTokenPermissions': return group ? Response.json({response:{permissions:[{name:'wall'}]}}) : error(27);
    case 'account.getAppPermissions':
      assert.equal(group,false);
      maskProbes++;
      if (fault === 'profile') return error(1051);
      if (fault === 'unavailable') throw new Error('untrusted-upstream');
      if (fault === 'badMask') return Response.json({response:'4'});
      return Response.json({response:fault === 'scope' ? 8192 : 8196});
    case 'users.get': return Response.json({response:[{id:123,first_name:'Fixture'}]});
    case 'groups.getById':
      if (fault === 'groupForbidden' && !group) return error(15);
      assert.equal(body.get('group_id'),group ? null : '12345');
      return Response.json({response:{groups:[{id:12345,name:'Group',is_admin:1,admin_level:['role','notAdmin'].includes(fault) ? 1 : 3}]}});
    case 'photos.getWallUploadServer':
      assert.equal(group,false);
      uploadProbes++;
      return ['photo','maskDenied'].includes(fault) ? error(15) : Response.json({response:{upload_url:'https://pu.vk.com/test'}});
    default: writeCalls++; throw new Error('Unexpected VK operation');
  }
};

try {
  await app.ready();
  const inject = options => app.inject(options);
  const url = '/api/vk/id/start';
  const personal = { name:'Me', destinationKind:'PERSONAL', clientId };
  assert.equal((await inject({method:'POST',url,payload:personal})).statusCode,401);
  const login = await inject({method:'POST',url:'/api/auth/login',payload:{password:process.env.ADMIN_PASSWORD}});
  const cookie = String(login.headers['set-cookie']).split(';')[0];
  const headers = {cookie,origin};
  const begin = async (payload = personal) => {
    const r = await inject({method:'POST',url,headers,payload});
    assert.equal(r.statusCode,200,r.body);
    const auth = new URL(r.json().authorizationUrl);
    assert.equal(auth.origin,'https://id.vk.ru');
    assert.equal(auth.pathname,'/authorize');
    const p = auth.searchParams;
    assert.equal(p.get('redirect_uri'),origin+'/api/vk/oauth/callback');
    assert.equal(p.get('code_challenge_method'),'S256');
    assert.ok(!p.has('code_verifier') && !p.has('client_secret'));
    const state = p.get('state');
    assert.match(state,/^[a-zA-Z0-9_-]{43}$/);
    assert.ok(!challenges.has(state));
    challenges.set(state,p.get('code_challenge'));
    const binding = String(r.headers['set-cookie']);
    assert.match(binding,/HttpOnly/i);
    assert.match(binding,/SameSite=Lax/i);
    assert.match(binding,/Secure/i);
    noSecrets(r.body);
    return {state,scope:p.get('scope'),cookie:binding.split(';')[0]};
  };
  const callback = (start,query = 'code='+code+'&device_id='+device) => inject({
    method:'GET',url:'/api/vk/oauth/callback?state='+start.state+'&'+query, headers:{cookie:start.cookie}
  });
  const result = async response => {
    assert.equal(response.statusCode,302,response.body);
    const redirect = new URL(response.headers.location,origin);
    const res = await inject({method:'GET',url:'/api/vk/oauth/result?ticket='+redirect.searchParams.get('vk_oauth_result'),headers:{cookie}});
    assert.equal(res.statusCode,200);
    noSecrets([response.headers,res.body]);
    return res.json();
  };
  assert.equal((await inject({method:'POST',url,headers:{cookie,origin:'https://other.test'},payload:personal})).statusCode,403);
  assert.equal((await inject({method:'POST',url,headers,payload:{...personal,clientId:'not-a-number'}})).statusCode,400);
  process.env.VK_ID_CLIENT_ID = clientId;
  const settings = '/api/vk/id/config';
  assert.equal((await inject({method:'GET',url:settings})).statusCode,401);
  assert.deepEqual((await inject({method:'GET',url:settings,headers})).json(),{clientId});
  assert.equal((await inject({method:'POST',url,headers,payload:{...personal,clientId:'999'}})).statusCode,409);
  const missing = await begin();
  assert.equal(missing.scope,'photos wall');
  assert.equal((await callback({...missing,cookie:'other=browser'})).statusCode,400);
  assert.equal((await result(await callback(await begin(),'code=x'))).ok,false);
  assert.equal((await result(await callback(await begin(),'error=access_denied'))).ok,false);
  assert.equal(exchanges,0);
  for (fault of ['state','scope','owner','upstream','photo']) {
    const failed = await result(await callback(await begin()));
    assert.equal(failed.ok,false,fault);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM social_accounts').get().n,0);
  }
  fault = null;
  const personalStart = await begin();
  const done = await result(await callback(personalStart));
  assert.equal(done.ok,true,JSON.stringify(done));
  assert.equal((await callback(personalStart)).statusCode,400);
  const me = db.prepare('SELECT * FROM social_accounts').get();
  assert.equal(decryptJson(me.credentials_encrypted).userId,'123');
  const group = await saveAndCheckSocialAccount({
    platform:'vk',name:'Group',credentials:{accessToken:groupToken,groupId:'12345',destinationKind:'COMMUNITY'}
  });
  const accountId = group.account.id;
  const read = () => db.prepare('SELECT * FROM social_accounts WHERE id=?').get(accountId);
  const initial = read();
  const target = { ...personal, name:'Other name', destinationKind:'COMMUNITY', groupId:'12345', uploaderId:accountId, video:true };
  // An incomplete VK ID scope must never activate a wall based on login alone.
  for (const [mode, diagnostic, uploads] of [
    ['scope', 'VK_ID_PHOTOS_SCOPE', 0],
    ['badMask', 'VK_ID_PERMISSIONS', 0],
    ['profile', 'VK_ID_API_PROFILE', 0],
    ['unavailable', 'VK_ID_API_NETWORK', 0],
    ['groupForbidden', 'VK_ID_GROUP_ACCESS', 0],
    ['notAdmin', 'VK_ID_OWNER', 0],
    ['maskDenied', 'VK_ID_UPLOAD_DENIED', 1],
    ['photo', 'VK_ID_UPLOAD_DENIED', 1]
  ]) {
    fault = mode;
    const before = uploadProbes;
    const checked = await result(await callback(await begin(target)));
    assert.equal(checked.ok,false);
    assert.equal(checked.diagnosticCode,diagnostic,mode + ' ' + JSON.stringify(checked));
    if (uploads === 0) assert.doesNotMatch(checked.message,/photos\.getWallUploadServer/);
    assert.equal(uploadProbes-before,uploads,mode);
    assert.deepEqual(read(),initial);
  }
  fault = null;
  const stale = await begin(target);
  assert.equal(stale.scope,'photos groups video');
  for (fault of ['role','photo','owner']) {
    assert.equal((await result(await callback(await begin(target)))).ok,false);
    assert.deepEqual(read(),initial);
  }
  // Even when VK ID returns identity scopes only, the exact USER token
  // can prove an application grant, ownership, group role and upload readiness.
  fault = 'maskConfirmed';
  const masksBefore = maskProbes, uploadsBefore = uploadProbes;
  const linked = await result(await callback(await begin(target)));
  assert.ok(maskProbes > masksBefore);
  assert.equal(uploadProbes,uploadsBefore+1);
  fault = null;
  assert.equal(linked.ok,true,JSON.stringify(linked));
  assert.equal((await result(await callback(stale))).ok,false);
  const first = read();
  assert.equal(first.name,initial.name);
  assert.equal(first.enabled,initial.enabled);
  const pair = decryptJson(first.credentials_encrypted);
  assert.equal(pair.accessToken,groupToken);
  assert.equal(pair.uploadUserId,'123');
  assert.equal(pair.vkIdGrant.deviceId,device);
  assert.equal(pair.photoPublishReady,true);
  const renew = () => refreshVkIdAccount(accountId,first.credentials_encrypted);
  fault='owner';
  await assert.rejects(renew);
  assert.deepEqual(read(),first);
  fault=null;
  await Promise.all([renew(),renew()]);
  assert.equal(refreshes,2);
  const after = read();
  const rotated = decryptJson(after.credentials_encrypted);
  assert.equal(after.credential_version,first.credential_version+1);
  assert.equal(rotated.accessToken,groupToken);
  assert.notEqual(rotated.uploadAccessToken,pair.uploadAccessToken);
  assert.notEqual(rotated.vkIdGrant.refreshToken,pair.vkIdGrant.refreshToken);
  assert.equal(readCapabilityProfile(accountId).semantic.publicationReadiness.IMAGE.state,'READY');
  await assert.rejects(renew);
  assert.equal((await inject({method:'POST',url:'/api/accounts/'+me.id+'/recheck',headers:{cookie}})).statusCode,200);
  assert.equal(refreshes,3);
  noSecrets([(await inject({method:'GET',url:'/api/accounts',headers:{cookie}})).body,readCapabilityProfile(accountId),db.prepare('SELECT * FROM publication_events').all()]);
  assert.equal(writeCalls,0);
  console.log('VK-ID-DIRECT-001 personal and group PKCE, state, owner, refusal, rotation and redaction PASS');
} finally {
  globalThis.fetch=originalFetch;
  await app.close();
  db.close();
  await fs.rm(dataDir,{recursive:true,force:true});
}
