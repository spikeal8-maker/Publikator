import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const browser=await chromium.launch({channel:'chrome', headless:true});
try {
  const page=await browser.newPage({viewport:{width:1080,height:840}});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const assets=['social-post-preview-v1.js','rich-text-editor-v1.js','social-post-preview-v1.css'];
  await page.route('**/*',route=>{
    const file=new URL(route.request().url()).pathname.slice(1);
    if(!file)return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/social-post-preview-v1.css"><main></main>'});
    if(!assets.includes(file))return route.abort();
    return readFile('public/'+file).then(body=>route.fulfill({body,contentType:file.endsWith('.js')?'text/javascript':'text/css'}));
  });
  await page.goto('https://preview.example.test/');
  await page.evaluate(async()=>{
    const { mountSocialPreview }=await import('/social-post-preview-v1.js');
    const blob=async(w,h)=>{
      const canvas=document.createElement('canvas');
      canvas.width=w;canvas.height=h;
      return URL.createObjectURL(await new Promise(done=>canvas.toBlob(done)));
    };
    const portrait={mimeType:'image/png',url:await blob(1080,1350)};
    const wide={mimeType:'image/png',url:await blob(1200,630)};
    const one={accountId:'mx',platform:'max',publicationKind:'FEED',text:'Заголовок\n\nТекст',media:[portrait]};
    const rows=[one,{...one,platform:'vk',accountId:'vk'}];
    const preview=mountSocialPreview(document.querySelector('main'),rows);
    window.testCase=kind=>preview.update([{...one,publicationKind:kind==='story'?'STORY':'FEED',
      media:kind==='wide'?[wide]:kind==='album'?[portrait,wide]:[{...portrait,width:1080,height:1350}]}]);
  });
  const note=page.locator('.sp-max-caption-tip');
  const post=page.locator('.sp-post');
  const photo=page.locator('.sp-photo img');
  await note.waitFor();
  assert.ok((await post.boundingBox()).width<=300);
  assert.ok((await photo.boundingBox()).height<=350);
  assert.equal(await photo.evaluate(e=>getComputedStyle(e).objectFit),'cover');
  assert.equal(await page.locator('.sp-text').textContent(),'Заголовок\n\nТекст');
  await page.locator('.sp-photo').click();
  assert.deepEqual(await page.locator('.sp-lightbox img').evaluate(async img=>{
    await img.decode();return [img.naturalWidth,img.naturalHeight];
  }),[1080,1350]);
  await page.locator('.sp-lightbox-close').click();
  await page.locator('[data-account="vk"]').click();
  assert.equal(await note.count(),0);
  assert.ok((await post.boundingBox()).width>300);
  for(const kind of ['story','album','wide']){
    await page.evaluate(kind=>window.testCase(kind),kind);
    await page.locator('.sp-photo img').first().evaluate(img=>img.decode());
    assert.equal(await note.count(),0,kind);
  }
  await page.setViewportSize({width:320,height:680});
  await page.evaluate(()=>window.testCase('metadata'));
  await note.waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  assert.deepEqual(errors,[]);
  console.log('MAX-PREVIEW-001 PASS');
} finally { await browser.close(); }
