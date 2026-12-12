import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-layout-'));
const base = 'http://127.0.0.1:18316';
Object.assign(process.env, { NODE_ENV:'test', DATA_DIR:dir, 
  APP_MASTER_KEY:'layout-test-master-key-longer-than-thirty-two-characters', PUBLIC_BASE_URL:base });
const { db, migrate } = await import('../dist/db.js');
const {createAdminSetupGrant,createOrRecoverAdmin}=await import('../dist/admin-auth.js');
const { buildApp } = await import('../dist/app.js');
migrate();
const password='workspace-layout-password-2026';
createOrRecoverAdmin('INITIAL',createAdminSetupGrant('INITIAL'),'owner',password,password);
const app = await buildApp();
let browser;
try {
  await app.listen({host:'127.0.0.1', port:18316});
  browser = await chromium.launch({channel:'chrome',headless:true});
  const page = await browser.newPage({viewport:{width:1366,height:768}});
  page.setDefaultTimeout(9500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const login=await page.request.post(base+'/api/auth/login',{headers:{origin:base},data:{username:'owner',password}});
  assert.equal(login.status(),200);
  await page.goto(base + '/overview');
  await page.locator('#workspace-nav .workspace-collapse').click();
  assert.ok((await page.locator('#workspace-nav').boundingBox()).width < 80);
  await page.reload();
  await page.locator('html.workspace-compact #workspace-nav').waitFor();
  await page.locator('.workspace-collapse').click();
  assert.ok((await page.locator('#workspace-nav').boundingBox()).width >= 200);
  // A legacy account shows an additional action beside the title and date.
  await page.locator('#legacy-migration-note').evaluate(node=>node.classList.remove('hidden'));
  for(const width of [320,390]) {
    await page.setViewportSize({width,height:800});
    const copy=await page.locator('.ui-header-copy').boundingBox();
    const header=await page.locator('main > header').boundingBox();
    assert.ok(copy.y>=header.y && copy.y+copy.height<=header.y+header.height,JSON.stringify({width,copy,header}));
    await page.locator('.overview-chart .overview-help summary').click();
    await page.locator('.overview-chart .overview-help[open] summary').click();
  }
  await page.setViewportSize({width:1366,height:768});
  const routes = await page.locator('#workspace-nav [data-route]').evaluateAll(nodes => nodes.map(n => n.dataset.route));
  assert.ok(routes.length >= 12);
  for (const route of routes) {
    await page.goto(base + route);
    await page.locator('#workspace-nav [aria-current=page]').waitFor();
    assert.equal(await page.locator('#workspace-nav [aria-current=page]').getAttribute('data-route'),route);
    await page.waitForFunction(() => document.querySelector('#view')?.innerText.trim().length > 0);
    for (const width of [1366,390]) {
      await page.setViewportSize({width,height:800});
      const rect = await page.locator('#view').boundingBox();
      assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width + 1, route + ' at ' + width);
    }
  }
  await page.locator('.ui-mobile-menu').click();
  assert.equal(await page.locator('.ui-mobile-menu').getAttribute('aria-expanded'),'true');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.ui-mobile-menu').getAttribute('aria-expanded'),'false');
  await page.locator('.workspace-add').click();
  await page.locator('#qc-text').waitFor();
  await page.locator('#qc-close').click();
  await page.goto(base + '/assistant.html');
  await page.locator('#shell:not([hidden])').waitFor();
  assert.equal(await page.locator('#new-thread').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(49, 94, 232)');
  assert.deepEqual(errors,[]);
  console.log('Workspace layout and navigation PASS');
} finally {
  await browser?.close();
  await app.close();
  db.close();
  await fs.rm(dir,{recursive:true,force:true});
}
