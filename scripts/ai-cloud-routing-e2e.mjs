import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cloud-routing-'));
Object.assign(process.env,{NODE_ENV:'test',DATA_DIR:dir,APP_MASTER_KEY:'synthetic-cloud-routing-master-key-over-32-chars'});
const {db,migrate}=await import('../dist/db.js');
const {cloudRoute,polzaChatModel,POLZA_URL,saveAiConnection,getAiConnection}=await import('../dist/owner-ai-providers.js');
try {
  migrate();
  const {createAdminSetupGrant,createOrRecoverAdmin}=await import('../dist/admin-auth.js');
  const password='test-account-fixture-20261213';
  createOrRecoverAdmin('INITIAL',createAdminSetupGrant('INITIAL'),'owner',password,password);
  const gateway='10.1.2.3';
  for(const url of [POLZA_URL,'https://api.openai.com/v1','https://api.deepseek.com'])
    assert.equal(cloudRoute(url,gateway),gateway);
  for(const url of [POLZA_URL+'foo','https://polza.ai.example/api/v1','https://localhost','https://api.openai.com:444/v1'])
    assert.equal(cloudRoute(url,gateway),null);
  for(const addr of ['127.0.0.1','169.254.169.254','1.1.1.1','::1',''])assert.equal(cloudRoute(POLZA_URL,addr),null);
  const model={type:'chat',architecture:{input_modalities:['text'],output_modalities:['text']},endpoints:['/api/v1/chat/completions']};
  assert.ok(polzaChatModel(model));
  for(const delta of [{type:'image'},{endpoints:[]},{architecture:{output_modalities:['text']}}])assert.equal(polzaChatModel({...model,...delta}),false);
  const input={name:'Polza AI',provider:'polza',apiKey:'synthetic-cloud-key-01',model:'test/chat'};
  assert.throws(()=>saveAiConnection('owner',{...input,baseUrl:'https://example.com/v1'}));
  const saved=saveAiConnection('owner',input);
  assert.ok(saved.hasKey);
  assert.ok(!JSON.stringify(saved).includes(input.apiKey));
  const c=getAiConnection('owner',saved.id);
  assert.equal(c.base_url,POLZA_URL);assert.equal(c.provider,'compatible');
  assert.ok(!c.credentials_encrypted.includes(input.apiKey));
  assert.equal(saveAiConnection('owner',{...input,id:c.id,expectedRevision:c.revision,apiKey:''}).revision,2);
  assert.throws(()=>getAiConnection('other',saved.id));
  console.log('Polza cloud settings and gateway isolation PASS');
} finally {db.close();await fs.rm(dir,{recursive:true,force:true});}
