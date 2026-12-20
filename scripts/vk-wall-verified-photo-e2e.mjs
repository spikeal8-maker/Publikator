import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const dir = await fs.mkdtemp(path.join(os.tmpdir(),'vk-receipt-'));
Object.assign(process.env, { NODE_ENV:'test', PUBLIC_BASE_URL:'http://127.0.0.1:18163', DATA_DIR:dir,
  PUBLIKATOR_SEARCH_GATEWAY:'172.20.0.1', VK_MINI_APP_ID:'21436588', VK_ID_CLIENT_ID:'88877766', ADMIN_PASSWORD:'temporary-admin-password',
  APP_MASTER_KEY:'temporary-app-master-key-testing-wall-attachments' });
const { db, migrate } = await import('../dist/db.js');
const { buildApp } = await import('../dist/app.js');
const { saveImageVersioned } = await import('../dist/media.js');
const { saveAndCheckSocialAccount, attachVkOauthUploader } = await import('../dist/social-account-credentials.js');
const { verifyVkWallPhotos } = await import('../dist/platforms/vk-wall-receipt.js');
const versioning = await import('../dist/content-versioning.js');
const publisher = await import('../dist/publisher.js');
migrate();
const app = await buildApp();
const original = globalThis.fetch;
const group = 'group-fixture-private', user = 'photo-fixture-private';
let writes=0, reads=0, probes=0, uploads=0, masks=0;
const ok = response => Response.json({response});
globalThis.fetch = async (input, init={}) => {
  const u = new URL(input);
  if(u.origin === 'https://pu.vk.com') {
    assert.equal(typeof init.dispatcher?.dispatch,'function');
    assert.equal(init.redirect,'error');
    assert.equal(init.body.get('photo').type,'image/jpeg');
    uploads++;
    return Response.json({server:1,photo:'uploaded',hash:'fixture'});
  }
  assert.equal(u.origin, 'https://api.vk.com');
  const body=Object.fromEntries(init.body);
  switch(u.pathname.split('/').pop()){
    case 'groups.getTokenPermissions':
      assert.equal(body.access_token,group);
      return ok({permissions:[{name:'wall'}]});
    case 'groups.getById':
      assert.equal(body.access_token,group);
      return ok({groups:[{id:321,name:'Fixture'}]});
    case 'account.getAppPermissions':
      masks++;
      return Response.json({error:{error_code:1051}});
    case 'users.get': assert.equal(body.access_token,user); return ok([{id:42}]);
    case 'photos.getWallUploadServer':
      assert.equal(body.access_token,user);
      assert.equal(body.group_id,'321'); probes++;
      return ok({upload_url:'https://pu.vk.com/upload.php'});
    case 'photos.saveWallPhoto':
      assert.equal(body.access_token,user);
      return ok([{owner_id:42,id:777}]);
    case 'wall.post':
      assert.equal(body.access_token,group);
      assert.equal(body.owner_id,'-321');
      assert.equal(body.from_group,'1');
      assert.equal(body.attachments,'photo42_777');
      writes++;
      return ok({post_id:9001});
    case 'wall.getById':
      assert.equal(body.access_token,user);
      assert.equal(body.posts,'-321_9001'); reads++;
      return Response.json({error:{error_code:15,error_msg:user}});
    default: throw Error('unexpected VK call');
  }
};
try {
  await app.ready();
  const { vkPhotoDispatcher }=await import('../dist/platforms/vk-photo-gateway.js');
  const gateway=process.env.PUBLIKATOR_SEARCH_GATEWAY;
  process.env.PUBLIKATOR_SEARCH_GATEWAY='203.0.113.11';
  assert.throws(vkPhotoDispatcher,/адрес внутреннего шлюза/);
  delete process.env.PUBLIKATOR_SEARCH_GATEWAY;
  assert.equal(vkPhotoDispatcher(),undefined);
  process.env.PUBLIKATOR_SEARCH_GATEWAY=gateway;
  const {account,capabilityProfile}=await saveAndCheckSocialAccount({platform:'vk', name:'Test VK',
    credentials:{accessToken:group,destinationKind:'COMMUNITY',groupId:'321'}});
  await attachVkOauthUploader({accountId:account.id, groupId:'321', userId:'42', uploadAccessToken:user,
    expectedCredentialVersion:capabilityProfile.credentialVersion,
    miniGrant:{clientId:process.env.VK_MINI_APP_ID,userId:'42',expiresAt:Date.now()+3600000}});
  assert.equal(masks,0);
  assert.ok(probes>0);
  assert.equal(uploads+writes,0);
  const projectId=db.prepare('SELECT id FROM projects ORDER BY created_at LIMIT 1').get().id;
  const login=await app.inject({method:'POST',url:'/api/auth/login',payload:{password:process.env.ADMIN_PASSWORD}});
  const cookie=String(login.headers['set-cookie']).split(';')[0];
  const res=await app.inject({method:'POST',url:'/api/posts',headers:{cookie},payload:{
    projectId,title:'Photo receipt',body:'Caption',contentFormat:'MEDIA',scheduleMode:'MANUAL'}});
  assert.equal(res.statusCode,201,res.body);
  const post=res.json();
  const bytes=await sharp({create:{width:480,height:540,channels:3,background:'#123456'}}).jpeg().toBuffer();
  const saved=await saveImageVersioned(post.id,'vk.jpg',bytes,post.content_version);
  const target=()=>db.prepare('SELECT * FROM post_targets WHERE post_id=? AND account_id=?').get(post.id,account.id);
  assert.ok(target()?.enabled);
  const rev=versioning.snapshotContentRevision(post.id,saved.contentVersion,'wall-receipt');
  const preflight=publisher.preflightRevision(rev.id);
  assert.equal(preflight.ok,true,JSON.stringify(preflight.issues));
  versioning.markReadyRevision(post.id,saved.contentVersion,rev.id);
  await publisher.publishPost(post.id);
  const failed=target();
  assert.equal(failed.state,'RECOVERY_NEEDED',failed.last_error);
  assert.equal(failed.external_id,'9001');
  assert.equal(failed.external_url,'https://vk.com/wall-321_9001');
  assert.equal(failed.next_attempt_at,null);
  assert.match(failed.last_error,/wall.getById.*15/);
  assert.ok(!failed.last_error.includes(user));
  await assert.rejects(publisher.retryFailedTarget(failed.id),/RECOVERY_NEEDED/);
  publisher.confirmRecoveryPublished(failed.id);
  assert.equal(target().external_url,failed.external_url);
  assert.equal(target().external_id,failed.external_id);
  assert.deepEqual([masks,uploads,writes,reads],[0,1,1,1]);
  const a={type:'photo',photo:{owner_id:42,id:77}}, b={type:'photo',photo:{owner_id:-321,id:78}};
  const check=read=>verifyVkWallPhotos('-321',9002,['photo42_77','photo-321_78'],read);
  const row=attachments=>({owner_id:-321,id:9002,attachments});
  let count=0;
  await check(async key=>{
    assert.equal(key,'-321_9002');
    return {items:++count===1?[]:[row([a,b])]};
  });
  assert.equal(count,2);
  await Promise.all([row([]),row([a]),row([b,a]),row([a,a]),{...row([a,b]),owner_id:-320},
    {...row([a,b]),id:9003},{...row([a,b]),is_deleted:1}].map(bad=>
    assert.rejects(check(async()=>({items:[bad]})),e=>e.outcomeUnknown&&!e.retryable&&e.externalId==='9002')));
  console.log('VK-WALL-VERIFIED-254 PASS');
} finally {
  globalThis.fetch=original;
  await app.close();
  db.close();
  await fs.rm(dir,{recursive:true,force:true});
}
