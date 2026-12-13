import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {request} from 'undici';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'assistant-web-'));
Object.assign(process.env,{NODE_ENV:'test',DATA_DIR:dir,APP_MASTER_KEY:'synthetic-web-stream-master-key-more-than-32-characters'});
const {discardWebBody,searchInternet}=await import('../dist/owner-ai-web.js');
const server=http.createServer((req,res)=>{
  res.writeHead(Number(req.url.slice(1)),{'content-type':'text/html',location:'https://example.org/'});
  res.write('not search results');
  setTimeout(()=>res.end('partial response'),40);
});
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  for (const code of [202,301,302,307,403,502]){
    const outcome=await searchInternet('проверка',async url=>{
      if(url.hostname!=='html.duckduckgo.com')return [{title:'OK',content:'Проверка ответа',url:url.href}];
      const r=await request('http://127.0.0.1:'+server.address().port+'/'+code);
      assert.equal(r.statusCode,code);
      const closed=new Promise(resolve=>r.body.once('close',resolve));
      discardWebBody(r.body);
      await closed;
      throw new Error('Rejected');
    });
    assert.equal(outcome.results.length,2);
    assert.deepEqual(outcome.unresponsive_engines,[1]);
  }
  console.log('Undici body and partial web results PASS');
} finally {server.closeAllConnections();server.close();await fs.rm(dir,{recursive:true,force:true});}
