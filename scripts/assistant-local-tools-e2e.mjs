import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cloud-routing-'));
Object.assign(process.env,{NODE_ENV:'test',DATA_DIR:dir,APP_MASTER_KEY:'synthetic-cloud-routing-master-key-over-32-chars'});
const {db,migrate}=await import('../dist/db.js');
const {localOptions,runLocal,searchEvidence}=await import('../dist/owner-ai-local-tools.js');
const sharp=(await import('sharp')).default;
try{
  migrate();
  process.env.PUBLIKATOR_SEARCH_URL='http://169.254.169.254/';
  assert.equal(localOptions().search,false);
  process.env.PUBLIKATOR_SEARCH_URL='http://10.12.13.14:8080';
  process.env.PUBLIKATOR_COMFY_URL='http://10.12.13.15:8188';
  process.env.PUBLIKATOR_COMFY_CHECKPOINT='sdxl-base.safetensors';
  assert.equal(localOptions().search,true);assert.equal(localOptions().image,true);
  assert.throws(()=>searchEvidence({results:[]}),/не найдено/);
  assert.throws(()=>searchEvidence({results:[{url:'javascript:abc'}]}),/страниц/);
  assert.throws(()=>searchEvidence({}),/формат/);
  const a={action:'search',prompt:'белые ночи & #q',confirm:true};
  const r=await runLocal('owner',a,async(origin,path,body)=>{
    assert.equal(origin,'http://10.12.13.14:8080');
    assert.equal(new URL(path,origin).searchParams.get('q'),a.prompt);
    assert.equal(body,undefined);
    return {results:[{url:'https://example.org/',title:'<b>Сайт</b>',content:'Факт'},{url:'https://example.org/#a'},{url:'https://127.0.0.1/'}],unresponsive_engines:[['engine']]};
  });
  assert.equal(r.sources.length,1);assert.equal(r.sources[0].title,'Сайт');assert.ok(r.partial);
  await assert.rejects(runLocal('owner',{...a,confirm:false}));
  let graph,job,calls=0;
  const png=await sharp({create:{width:1024,height:1024,channels:3,background:'#123456'}}).png().toBuffer();
  const provider=async(origin,path,body)=>{
    assert.equal(origin,'http://10.12.13.15:8188');
    if(path==='/object_info/CheckpointLoaderSimple')return {CheckpointLoaderSimple:{input:{required:{ckpt_name:[['sdxl-base.safetensors']]}}}};
    if(path==='/prompt'){
      calls++;graph=body.prompt;job=body.prompt_id;
      assert.equal(graph['4'].inputs.ckpt_name,'sdxl-base.safetensors');
      assert.equal(graph['6'].inputs.text,a.prompt);
      assert.equal(graph['5'].inputs.batch_size,1);
      return {prompt_id:job};
    }
    const filename=graph['9'].inputs.filename_prefix+'_00001_.png';
    if(path==='/history/'+job)return {[job]:{prompt:[1,job,graph],status:{completed:true,status_str:'success'},outputs:{'9':{images:[{filename,type:'output',subfolder:''}]}}}};
    assert.equal(path,'/view?filename='+filename+'&subfolder=&type=output');
    return png;
  };
  const pending=await runLocal('owner',{...a,action:'image',graph:{},url:'http://example.org'},provider);
  const status={confirm:true,action:'status',job:pending.id};
  await assert.rejects(runLocal('not-owner',status,provider));
  await assert.rejects(runLocal('owner',status,async()=>({[job]:{status:{completed:true,status_str:'success'}}})),/неподтверждённое/);
  const image=await runLocal('owner',status,provider);
  assert.equal(calls,1);assert.equal(image.mime,'image/jpeg');
  await assert.rejects(runLocal('owner',status,provider));
  console.log('Search evidence and private ComfyUI job matching PASS');
}finally{db.close();await fs.rm(dir,{recursive:true,force:true});}
