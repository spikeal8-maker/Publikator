import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cloud-routing-'));
Object.assign(process.env,{NODE_ENV:'test',DATA_DIR:dir,APP_MASTER_KEY:'synthetic-cloud-routing-master-key-over-32-chars'});
process.env.PUBLIC_BASE_URL='http://127.0.0.1:18326';
delete process.env.ADMIN_PASSWORD;
const {db,migrate}=await import('../dist/db.js');
const {localOptions,runLocal,searchEvidence}=await import('../dist/owner-ai-local-tools.js');
const sharp=(await import('sharp')).default;
try{
  migrate();
  const {searchInternet,parseSearch,readPage,site}=await import('../dist/owner-ai-web.js');
  for(const bad of ['https://127.0.0.1/','http://example.org','https://foo.internal/','https://user@example.com','https://example.com:8081/'])assert.throws(()=>site(bad));
  const pageText='Содержание статьи для редакции о прогулках по городу в июне во время белых ночей.';
  const article=await searchInternet('https://example.com/news',async(url,article)=>{
    assert.equal(article,true);
    return readPage(url,'<title>Новости</title><article><script>hidden</script><p>'+pageText+'</p></article>');
  });
  assert.equal(article.results[0].content,pageText);
  assert.equal(parseSearch('www.bing.com','<rss><item><title>A</title><link>https://example.org</link></item></rss>')[0].title,'A');
  assert.equal(parseSearch('html.duckduckgo.com','<a class="result__a" href="https://example.com">Заголовок</a>')[0].title,'Заголовок');
  assert.equal(parseSearch('ru.wikipedia.org','{"query":{"search":[{"pageid":123,"title":"Wiki"}]}}')[0].url,'https://ru.wikipedia.org/?curid=123');
  process.env.PUBLIKATOR_COMFY_URL='http://10.12.13.15:8188';
  process.env.PUBLIKATOR_COMFY_CHECKPOINT='sdxl-base.safetensors';
  assert.equal(localOptions().search,true);assert.equal(localOptions().image,true);
  assert.throws(()=>searchEvidence({results:[]}),/не найдено/);
  assert.throws(()=>searchEvidence({results:[{url:'javascript:abc'}]}),/страниц/);
  assert.throws(()=>searchEvidence({}),/формат/);
  const a={action:'search',prompt:'белые ночи & #q',confirm:true};
  const r=await runLocal('owner',a,undefined,async q=>searchInternet(q,async url=>{
    if(url.hostname!=='www.bing.com')throw Error('offline');
    assert.equal(url.searchParams.get('q'),a.prompt);
    return [{url:'https://example.org/',title:'<b>Сайт</b>',content:'Факт про белые ночи'},{url:'https://example.org/#a'},{url:'https://127.0.0.1/'}];
  }));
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
  const {createAdminSetupGrant,createOrRecoverAdmin}=await import('../dist/admin-auth.js');
  const password='local-studio-fixture-for-chrome';
  createOrRecoverAdmin('INITIAL',createAdminSetupGrant('INITIAL'),'owner',password,password);
  const {buildApp}=await import('../dist/app.js');
  const {chromium}=await import('playwright-core');
  const app=await buildApp();
  const base='http://127.0.0.1:18326';
  let browser;
  try{
    await app.listen({host:'127.0.0.1',port:18326});
    browser=await chromium.launch({channel:'chrome',headless:true});
    const page=await browser.newPage({viewport:{width:320,height:780}});
    page.setDefaultTimeout(7500);
    const auth=await page.request.post(base+'/api/auth/login',{headers:{origin:base},data:{username:'owner',password}});
    assert.equal(auth.status(),200);
    let writes=0;
    page.on('request',req=>{if(req.method()==='POST')writes++;});
    await page.goto(base+'/assistant.html');
    const input=page.locator('#message-input');
    await input.fill('Найди в интернете белые ночи');
    await input.press('Enter');
    const field=key=>page.locator('[data-s="'+key+'"]');
    await field('go').waitFor();
    assert.equal(await field('connections').inputValue(),'local-search');
    assert.equal(await field('prompt').inputValue(),'белые ночи');
    await field('close').click();
    page.once('dialog',dlg=>dlg.accept());
    await input.fill('Нарисуй маяк');
    await input.press('Enter');
    await field('go').waitFor();
    assert.equal(await field('connections').inputValue(),'local-image');
    assert.equal(await field('prompt').inputValue(),'маяк');
    assert.equal(await field('sizes').isVisible(),false);
    assert.equal(writes,0);
  }finally{await browser?.close();await app.close();}
  console.log('Search evidence and private ComfyUI job matching PASS');
}finally{db.close();await fs.rm(dir,{recursive:true,force:true});}
