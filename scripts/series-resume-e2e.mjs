import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import sharp from 'sharp';
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'publikator-series-'));
process.env.NODE_ENV='test';process.env.DATA_DIR=temp;delete process.env.ADMIN_PASSWORD;process.env.APP_MASTER_KEY='schema19-backup-fixture-master-key-long-enough';process.env.PUBLIC_BASE_URL='http://127.0.0.1:8080';
const {db,migrate,id,nowIso}=await import('../dist/db.js');
const {config}=await import('../dist/config.js');
const {DATABASE_SCHEMA_VERSION}=await import('../dist/schema.js');
const {createAdminSetupGrant,createOrRecoverAdmin}=await import('../dist/admin-auth.js');
const {createOwnerAutomationKey}=await import('../dist/owner-automation.js');
const {saveAiConnection}=await import('../dist/owner-ai-providers.js');
const {encryptJson,decryptJson}=await import('../dist/crypto.js');
const {createBackupBundle,resolveBackupBundle,stageRestoreBundle}=await import('../dist/backups.js');
const {applyPendingRestore}=await import('../dist/restore-bootstrap.js');
const {createDraftPost}=await import('../dist/post-creation.js');
const {plainTextToRichText,serializeRichText}=await import('../dist/rich-text.js');
const {requestedSeries}=await import('../public/assistant-series.js');
const {buildSeries}=await import('../dist/owner-series.js');
const {withOwnerReceipt}=await import('../dist/owner-automation.js');
let restored;
try{
  assert.equal(requestedSeries('Сделай 3 карточки для Техно').count,3);
  assert.equal(requestedSeries('Сделай пост без карточек'),undefined);
  migrate();
  const session=createOrRecoverAdmin('INITIAL',createAdminSetupGrant('INITIAL'),'owner','series-owner-password','series-owner-password');
  const actor={kind:'session',ownerId:'owner',actorId:'owner:owner',session};
  const projectId=db.prepare('SELECT id FROM projects LIMIT 1').get().id;
  const ids=['telegram','max','vk'].map(platform=>{
    const account=id('acc');
    db.prepare('INSERT INTO social_accounts(id,platform,name,credentials_encrypted,enabled,created_at,updated_at) VALUES(?,?,?,?,1,?,?)')
      .run(account,platform,'Тест '+platform,encryptJson({token:'synthetic'}),nowIso(),nowIso());
    return account;
  });
  const image=await sharp({create:{width:720,height:540,channels:3,background:'#115577'}}).jpeg().toBuffer();
  let paid=0,plans=0;
  const services={
    request:{connectionId:'test',revision:1,chatModel:null,message:'Сделай 3 карточки',image:null},
    sources:async()=>({sources:[],material:'',searchNote:''}),
    images:async()=>[{connectionId:'test',revision:1,model:'fixture'}],
    ask:async()=>{plans++;return {title:'Серия',captions:{telegram:'Коротко',max:'Вопрос?',vk:'Подробный материал'},
      slides:[1,2,3].map(i=>({headline:'Тест < & > '+i,caption:'Эксперимент с малиной',scene:'Сцена '+i}))};},
    studio:async()=>{paid++;return {type:'image',data:image.toString('base64')};}
  };
  const exec=async(actor,op,args)=>withOwnerReceipt(actor,op,args,args.idempotencyKey,async()=>{
    assert.equal(op,'publikator_create_post');
    const data=createDraftPost({...args,scheduleMode:'MANUAL',bodyRichJson:serializeRichText(plainTextToRichText(args.body)),contentFormat:'IMAGE'});
    return {status:201,data};
  });
  const opts={projectId,targetAccountIds:ids,count:3};
  const run=(o,k='series-test')=>buildSeries(actor,o,k,exec,()=>{},services);
  const partial=await run({...opts,through:1});
  assert.equal(partial.completed,1);assert.equal(paid,1);
  const bundle=await createBackupBundle('series-resume');
  const complete=await run({resume:'series-test',count:3},'next-run');
  assert.equal(complete.posts.length,3);assert.equal(complete.complete,true);
  for(const [i,p] of complete.posts.entries()){
    assert.equal(p.media.length,3);
    assert.ok(p.media.every(m=>m.width===1200&&m.height===(i===2?1500:1200)));
    assert.equal(p.id,partial.posts[i].id);
  }
  await run(opts);
  assert.equal(plans,1);assert.equal(paid,3);
  await assert.rejects(run({...opts,count:4}),/другими параметрами/);
  db.prepare('UPDATE posts SET content_version=content_version+1 WHERE id=?').run(complete.posts[0].id);
  await assert.rejects(run(opts),/изменился/);
  assert.equal(paid,3);
  services.studio=async()=>{paid++;throw Error('uncertain');};
  await assert.rejects(run(opts,'uncertain'),/uncertain/);
  await assert.rejects(run(opts,'uncertain'),/повтор запрещён/);
  assert.equal(paid,4);
  await stageRestoreBundle(resolveBackupBundle(bundle.name));
  db.close();
  assert.equal((await applyPendingRestore()).applied,true);
  restored=new Database(config.dbPath,{fileMustExist:true});
  assert.equal(restored.prepare("SELECT count(*) n FROM posts WHERE status='DRAFT' AND schedule_mode='MANUAL'").get().n,3);
  assert.equal(restored.prepare("SELECT count(*) n FROM owner_automation_receipts WHERE operation='series.slide' AND status='COMPLETED'").get().n,1);
  const plan=restored.prepare("SELECT result_encrypted FROM owner_automation_receipts WHERE operation='series.plan'").get();
  assert.equal(decryptJson(plan.result_encrypted).slides.length,3);
  const photos=restored.prepare('SELECT relative_path,sha256 FROM media').all();
  assert.equal(photos.length,3);
  for(const photo of photos)assert.equal(crypto.createHash('sha256').update(await fs.readFile(path.join(config.mediaDir,photo.relative_path))).digest('hex'),photo.sha256);
  console.log('PASS series resume, variant rendering, stale edit, billing ambiguity and canonical restore');
}finally{
  restored?.close();if(db.open)db.close();
  await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
