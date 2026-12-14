import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const reservation = net.createServer().listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const origin = 'http://127.0.0.1:' + port;
const resource = origin + '/mcp/chatgpt';
// A separate origin catches Chrome blocking a real callback under form-action 'self'.
// Intercept both ends of the simulated client in Playwright. No external traffic.
const callback = 'https://chatgpt.com/connector_platform_oauth_redirect';
const clientId = 'test-static-client';
const clientSecret = randomBytes(32).toString('base64url');
const agentId = 'chatgpt-oauth-fixture';
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'publikator-chatgpt-issuer-'));
Object.assign(process.env, {
  NODE_ENV: 'test', DATA_DIR: directory, PUBLIC_BASE_URL: origin,
  APP_MASTER_KEY: 'chatgpt-issuer-acceptance-fixture-secret-key',
  PUBLIKATOR_CHATGPT_OAUTH_CLIENT_ID: clientId,
  PUBLIKATOR_CHATGPT_OAUTH_CLIENT_SECRET: clientSecret,
  PUBLIKATOR_CHATGPT_AGENT_ID: agentId,
  PUBLIKATOR_CHATGPT_OAUTH_REDIRECT_URI: callback,
});
delete process.env.ADMIN_PASSWORD;

const { db, migrate, nowIso } = await import('../dist/db.js');
const { createAdminSetupGrant, createOrRecoverAdmin, loginAdmin } = await import('../dist/admin-auth.js');
const { beginMaintenance } = await import('../dist/runtime-gate.js');
const { encryptJson } = await import('../dist/crypto.js');
const { buildApp } = await import('../dist/app.js');
const { clearRestoredOAuthSessions } = await import('../dist/http/agent-oauth.js');
// The issuer is deliberately closed and reopened on the same port. Prevent
// Undici from reusing a connection to the old server on the first request.
function fixtureFetch(input, init) {
  const headers = new Headers(init?.headers);
  headers.set('connection', 'close');
  return fetch(input, { ...init, headers });
}

let app;
let browser;
try {
  migrate();
  const stamp = nowIso();
  const password = 'chatgpt-issuer-fixture-owner-password';
  createOrRecoverAdmin('INITIAL', createAdminSetupGrant('INITIAL'), 'owner', password, password);
  db.prepare("INSERT INTO agent_principals(id,name,client_kind,created_at,updated_at) VALUES(?,?,'chatgpt',?,?)")
    .run(agentId, 'Sample ChatGPT integration', stamp, stamp);
  const projectId = db.prepare('SELECT id FROM projects LIMIT 1').get().id;
  const accountId = 'acc_oauth_mcp_fixture';
  const deniedAccount = 'acc_oauth_mcp_hidden';
  const canary = 'mcp-fixture-credential-canary';
  const scopes = ['accounts:read', 'media:import', 'posts:read', 'posts:write', 'projects:read', 'sources:read'];
  const connectorId = 'mcp_fixture_media_drive';
  const rootFolderId = 'mcp_fixture_drive_root';
  const driveEmail = 'mcp-media@fixture.iam.gserviceaccount.com';
  const driveKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
    .export({ type: 'pkcs8', format: 'pem' });
  db.prepare(`INSERT INTO ingestion_connectors
    (id,type,name,config_json,credentials_encrypted,created_at,updated_at)
    VALUES (?,'google_drive','Editorial Media',?,?,?,?)`).run(
    connectorId, JSON.stringify({ rootFolderId, rootFolderName: 'Editorial Media', serviceAccountEmail: driveEmail }),
    encryptJson({ type: 'service_account', client_email: driveEmail, private_key: driveKey,
      token_uri: 'https://oauth2.googleapis.com/token' }), stamp, stamp);
  for (const id of [accountId, deniedAccount]) {
    db.prepare("INSERT INTO social_accounts(id,platform,name,credentials_encrypted,enabled,created_at,updated_at) VALUES (?,'telegram',?,?,1,?,?)")
      .run(id, id, encryptJson({ botToken: canary, chatId: '@fixture' }), stamp, stamp);
  }
  db.prepare('INSERT INTO agent_grants(agent_id,scope_ids_json,project_ids_json,account_ids_json,source_connector_ids_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run(agentId, JSON.stringify(scopes), JSON.stringify([projectId]), JSON.stringify([accountId]),
      JSON.stringify([connectorId]), stamp, stamp);
  const owner = loginAdmin('owner', password);
  assert.ok(owner);
  app = await buildApp();
  await app.listen({ host: '127.0.0.1', port });

  async function json(address) {
    const response = await fixtureFetch(origin + address);
    assert.equal(response.status, 200);
    return response.json();
  }

  const metadata = await json('/.well-known/oauth-authorization-server');
  assert.equal(metadata.issuer, origin);
  assert.equal(metadata.authorization_response_iss_parameter_supported, true);
  assert.deepEqual((await json('/.well-known/oauth-protected-resource/mcp/chatgpt')).authorization_servers, [origin]);
  const { keys } = await json('/oauth/jwks');
  assert.ok(keys.length && keys.every((key) => !key.d));

  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(16).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const query = new URLSearchParams({
    client_id: clientId, response_type: 'code', redirect_uri: callback, resource, state,
    scope: ['publish:request', ...scopes].join(' '), prompt: 'consent',
    code_challenge_method: 'S256', code_challenge: challenge,
  });
  let destination = new URL(metadata.authorization_endpoint + '?' + query);
  const cookies = new Map();
  let code;
  let approved = 0;
  let blocked = false;
  const cookiesAt = (url) => [...cookies.values()]
    .filter(({ path }) => url.pathname === path || url.pathname.startsWith(path.endsWith('/') ? path : path + '/'))
    .map(({ pair }) => pair).join('; ');
  function storeCookies(response) {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair, ...tail] = cookie.split('; ');
      const path = tail.find((part) => /^path=/i.test(part))?.slice(5) ?? '/';
      const eq = pair.indexOf('=');
      const key = pair.slice(0, eq) + ' ' + path;
      if (pair.slice(eq + 1)) cookies.set(key, { pair, path });
      else cookies.delete(key);
    }
  }

  for (let hop = 0; hop < 9; hop += 1) {
    const cookie = cookiesAt(destination);
    let result;
    if (destination.pathname.startsWith('/oauth/interaction/')) {
      if (!blocked) {
        const untrusted = await fixtureFetch(destination, { method: 'POST',
          headers: { Cookie: cookie, Origin: origin },
          body: new URLSearchParams({ grant: '1.1', decision: 'allow' }),
        });
        assert.equal(untrusted.status, 403);
        await untrusted.body?.cancel();
        blocked = true;
      }
      const ownerCookie = [cookie, 'publikator_session=' + owner].filter(Boolean).join('; ');
      const form = await fixtureFetch(destination, { headers: { Cookie: ownerCookie } });
      assert.equal(form.status, 200);
      assert.ok(form.headers.get('content-security-policy').includes("form-action 'self' " + callback + ";"));
      const html = await form.text();
      assert.ok(html.includes('projects:read'));
      assert.ok(!html.includes('publish:request'));
      const version = /name="grant" value="([0-9.]+)"/.exec(html)?.[1];
      assert.equal(version, '1.1');
      const stale = await fixtureFetch(destination, { method: 'POST', redirect: 'manual',
        headers: { Cookie: ownerCookie, Origin: origin },
        body: new URLSearchParams({ grant: '99.99', decision: 'allow' }),
      });
      assert.equal(stale.status, 409);
      await stale.body?.cancel();
      const crossOrigin = await fixtureFetch(destination, { method: 'POST', redirect: 'manual',
        headers: { Cookie: ownerCookie, Origin: 'https://untrusted.invalid' },
        body: new URLSearchParams({ grant: version, decision: 'allow' }),
      });
      assert.equal(crossOrigin.status, 403);
      await crossOrigin.body?.cancel();
      result = await fixtureFetch(destination, {
        method: 'POST', redirect: 'manual', headers: { Cookie: ownerCookie, Origin: origin },
        body: new URLSearchParams({ grant: version, decision: 'allow' }),
      });
      approved += 1;
    } else {
      result = await fixtureFetch(destination, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : undefined });
    }
    storeCookies(result);
    const next = result.headers.get('location');
    if (!next) {
      const detail = (await result.text()).replaceAll(/<[^>]+>/g, ' ').replaceAll(/\s+/g, ' ');
      assert.fail('Expected redirect from ' + destination.pathname + ', received ' + result.status + ' ' + detail.slice(-450));
    }
    await result.body?.cancel();
    destination = new URL(next, destination);
    if (destination.href.startsWith(callback + '?')) {
      assert.equal(destination.searchParams.get('state'), state);
      assert.equal(destination.searchParams.get('iss'), origin);
      code = destination.searchParams.get('code');
      break;
    }
    assert.equal(destination.origin, origin);
  }
  assert.ok(code);
  assert.equal(approved, 2);

  const grant = await fixtureFetch(metadata.token_endpoint, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId,
      client_secret: clientSecret, code, code_verifier: verifier, resource, redirect_uri: callback }),
  });
  let tokens = await grant.json();
  assert.equal(grant.status, 200, tokens.error_description);
  assert.ok(tokens.access_token);
  assert.ok(tokens.refresh_token);
  assert.deepEqual(tokens.scope.split(' ').sort(), scopes);

  // #287: distinguish legacy discovery from already-authorized modern SDK calls.
  // This is the first MCP traffic after a new fixture OAuth grant, before any refresh.
  assert.equal(tokens.expires_in, 300);
  const checkLifetime = () => {
    for (const [model, days] of [['Grant', 365], ['PublikatorOAuthBinding', 365], ['RefreshToken', 90]]) {
      const { ttl } = db.prepare('SELECT max(expires_at) - unixepoch() AS ttl FROM agent_oauth_artifacts WHERE model = ? AND consumed_at IS NULL').get(model);
      assert.ok(ttl > (days - 1) * 86400 && ttl <= days * 86400 + 5, model + ' lifetime');
    }
  };
  checkLifetime();
  const legacyVersion = '2025-06-18';
  const legacyHeaders = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const legacyPost = (accessToken, message, extraHeaders = {}) => fixtureFetch(resource, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { ...legacyHeaders, Authorization: 'Bearer ' + accessToken, ...extraHeaders },
    body: JSON.stringify(message),
  });
  async function legacyResult(response, id, stage) {
    assert.equal(response.status, 200, stage);
    const type = response.headers.get('content-type')?.split(';')[0].trim();
    const raw = await response.text();
    let message;
    if (type === 'application/json') message = JSON.parse(raw);
    else if (type === 'text/event-stream') {
      for (const event of raw.split(/\r?\n\r?\n/)) {
        const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        const candidate = JSON.parse(data);
        if (candidate.id === id) { message = candidate; break; }
      }
    } else assert.fail(stage + ': unexpected response media type');
    assert.equal(message?.jsonrpc, '2.0', stage);
    assert.equal(message?.id, id, stage);
    assert.ok(message?.result && !message.error, stage + ': missing result');
    return message.result;
  }
  const firstInitialize = await legacyResult(await legacyPost(tokens.access_token, {
    jsonrpc: '2.0', id: 101, method: 'initialize',
    params: { protocolVersion: legacyVersion, capabilities: {}, clientInfo: { name: 'legacy-fixture', version: '1' } },
  }), 101, 'fresh initialize');
  assert.equal(firstInitialize.protocolVersion, legacyVersion);
  const negotiated = { 'MCP-Protocol-Version': firstInitialize.protocolVersion };
  const notification = { jsonrpc: '2.0', method: 'notifications/initialized' };
  const initialized = await legacyPost(tokens.access_token, notification, negotiated);
  assert.equal(initialized.status, 202, 'initialized notification');
  assert.equal(await initialized.text(), '', 'notification must not produce a JSON-RPC response');
  const legacyTools = await legacyResult(await legacyPost(tokens.access_token, {
    jsonrpc: '2.0', id: 102, method: 'tools/list', params: {},
  }, negotiated), 102, 'fresh tools/list');
  for (const name of ['publikator_list_projects', 'publikator_list_accounts']) {
    assert.ok(legacyTools.tools.some((tool) => tool.name === name));
  }
  async function legacyRead(accessToken, name, id) {
    const result = await legacyResult(await legacyPost(accessToken, {
      jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} },
    }, negotiated), id, name);
    assert.ok(!result.isError, name + ': tool error');
    return JSON.parse(result.content.find((part) => part.type === 'text').text).items;
  }
  assert.deepEqual((await legacyRead(tokens.access_token, 'publikator_list_projects', 103)).map((item) => item.id), [projectId]);
  assert.deepEqual((await legacyRead(tokens.access_token, 'publikator_list_accounts', 104)).map((item) => item.id), [accountId]);
  console.log('#287 legacy fresh OAuth -> initialize 200 -> initialized 202 -> tools/list 200 -> tools/call 200 PASS');

  // Unsupported framing is a legitimate 415, not a reason to relax all content parsers.
  const octet = await legacyPost(tokens.access_token, notification, {
    ...negotiated, 'Content-Type': 'application/octet-stream',
  });
  assert.equal(octet.status, 415);
  await octet.body?.cancel();
  const absentType = await fixtureFetch(resource, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { Accept: legacyHeaders.Accept, Authorization: 'Bearer ' + tokens.access_token, ...negotiated },
    body: Buffer.from(JSON.stringify(notification)),
  });
  assert.equal(absentType.status, 415);
  await absentType.body?.cancel();
  const malformed = await fixtureFetch(resource, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { ...legacyHeaders, Authorization: 'Bearer ' + tokens.access_token, ...negotiated }, body: '{',
  });
  assert.equal(malformed.status, 400);
  await malformed.body?.cancel();
  console.log('#287 malformed JSON and unsupported Content-Type rejected PASS');
  const concurrentReads = await Promise.all(Array.from({ length: 12 }, (_, index) =>
    legacyRead(tokens.access_token, 'publikator_list_projects', 200 + index)));
  assert.ok(concurrentReads.every((items) => items.length === 1 && items[0].id === projectId));
  console.log('#287 parallel authorized HTTP reads 12/12 PASS');

  const saved = JSON.stringify(db.prepare('SELECT * FROM agent_oauth_artifacts').all());
  assert.ok(!saved.includes(tokens.access_token));
  assert.ok(!saved.includes(tokens.refresh_token));

  const rotate = (refreshToken, extra = {}) => fixtureFetch(metadata.token_endpoint, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId,
      client_secret: clientSecret, refresh_token: refreshToken, ...extra }),
  });
  const previous = tokens;
  db.prepare("UPDATE agent_oauth_artifacts SET expires_at=0 WHERE model IN ('AccessToken','Session')").run();
  await app.close();
  app = await buildApp();
  await app.listen({ host: '127.0.0.1', port });
  const expired = await fixtureFetch(resource, { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + previous.access_token }, body: '{}' });
  assert.equal(expired.status, 401);
  await expired.body?.cancel();
  const wrongResource = await rotate(previous.refresh_token, { resource: origin + '/unapproved' });
  assert.equal(wrongResource.status, 400);
  await wrongResource.body?.cancel();
  // Ordinary OAuth refresh clients need not repeat the original resource indicator.
  const refreshed = await rotate(previous.refresh_token);
  tokens = await refreshed.json();
  assert.equal(refreshed.status, 200, tokens.error_description);
  assert.ok(tokens.access_token && tokens.access_token !== previous.access_token);
  assert.ok(tokens.refresh_token && tokens.refresh_token !== previous.refresh_token);
  assert.deepEqual(tokens.scope.split(' ').sort(), scopes);
  const rotatedAgain = await rotate(tokens.refresh_token, { resource });
  const latest = await rotatedAgain.json();
  assert.equal(rotatedAgain.status, 200, latest.error_description);
  assert.ok(latest.refresh_token && latest.refresh_token !== tokens.refresh_token);
  tokens = latest;
  checkLifetime();

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext();
  const browserLogin = await context.request.post(origin + '/api/auth/login', {
    data: { username: 'owner', password }, headers: { Origin: origin },
  });
  assert.equal(browserLogin.status(), 200);
  const page = await context.newPage();
  const start = 'https://chatgpt.com/fixture-connect';
  await page.route('https://chatgpt.com/**', (route) => {
    const url = route.request().url();
    if (url === start) return route.fulfill({ contentType: 'text/html',
      body: '<a href="' + metadata.authorization_endpoint + '?' + query.toString().replaceAll('&', '&amp;') + '">Connect</a>' });
    if (url.startsWith(callback + '?')) return route.fulfill({ status: 200, body: 'Fixture callback' });
    return route.abort();
  });
  await page.goto(start);
  await page.getByRole('link', { name: 'Connect' }).click();
  const verifyLogin = page.getByRole('link', { name: 'Проверить вход' });
  await verifyLogin.waitFor();
  assert.equal(await page.locator('form').count(), 0);
  const interactionUrl = page.url();
  await verifyLogin.click();
  await page.getByRole('button', { name: 'Разрешить' }).waitFor();
  assert.equal(page.url(), interactionUrl);
  for (let step = 0; step < 2; step += 1) {
    const posted = page.waitForRequest((request) =>
      request.method() === 'POST' && request.url().includes('/oauth/interaction/'));
    await page.getByRole('button', { name: 'Разрешить' }).click();
    assert.equal((await (await posted).allHeaders()).origin, origin);
  }
  await page.waitForURL(callback + '?**');
  assert.ok(new URL(page.url()).searchParams.get('code'));
  assert.equal(new URL(page.url()).searchParams.get('state'), state);

  // The browser consent flow above issues a second, independent fixture grant.
  // Test parallel refresh on both grants, then replay only the second grant's
  // credential. Never weaken rotation or require a replayed token family to survive.
  const secondCode = new URL(page.url()).searchParams.get('code');
  const secondGrantResponse = await fixtureFetch(metadata.token_endpoint, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId,
      client_secret: clientSecret, code: secondCode, code_verifier: verifier, resource, redirect_uri: callback }),
  });
  assert.equal(secondGrantResponse.status, 200, 'second fixture grant');
  const secondGrant = await secondGrantResponse.json();
  assert.ok(secondGrant.refresh_token && secondGrant.refresh_token !== tokens.refresh_token);
  const parallelRotation = await Promise.all([
    rotate(tokens.refresh_token), rotate(secondGrant.refresh_token),
  ]);
  assert.deepEqual(parallelRotation.map((response) => response.status), [200, 200], 'independent refresh chains');
  const [primaryRotated, secondaryRotated] = await Promise.all(parallelRotation.map((response) => response.json()));
  assert.ok(primaryRotated.refresh_token && primaryRotated.refresh_token !== tokens.refresh_token);
  assert.ok(secondaryRotated.refresh_token && secondaryRotated.refresh_token !== secondGrant.refresh_token);
  assert.ok(primaryRotated.refresh_token !== secondaryRotated.refresh_token);
  tokens = primaryRotated;
  const twoGrants = await Promise.all([
    legacyRead(tokens.access_token, 'publikator_list_projects', 301),
    legacyRead(secondaryRotated.access_token, 'publikator_list_accounts', 302),
  ]);
  assert.equal(twoGrants[0][0].id, projectId);
  assert.equal(twoGrants[1][0].id, accountId);
  console.log('#287 independent parallel refresh chains 2/2 PASS');

  // All credentials and the replay are confined to the temporary fixture DB.
  const replayResponses = await Promise.all(Array.from({ length: 4 }, () =>
    rotate(secondaryRotated.refresh_token)));
  const replayOutcomes = await Promise.all(replayResponses.map(async (response) => {
    const body = await response.json().catch(() => ({}));
    return { status: response.status, error: typeof body.error === 'string' ? body.error : null };
  }));
  console.log('#287 concurrent same-token refresh statuses', JSON.stringify(replayOutcomes));
  assert.ok(replayOutcomes.filter((outcome) => outcome.status === 200).length <= 1, 'refresh replay issued multiple successes');
  assert.ok(replayOutcomes.some((outcome) => outcome.status === 400 && outcome.error === 'invalid_grant'), 'replay must be rejected');
  assert.ok(replayOutcomes.every((outcome) => outcome.status === 200
    || (outcome.status === 400 && outcome.error === 'invalid_grant')), 'refresh race must not yield server errors');
  assert.deepEqual((await legacyRead(tokens.access_token, 'publikator_list_projects', 303)).map((item) => item.id), [projectId]);
  console.log('#287 same-token replay rejected without affecting independent grant PASS');

  const initialize = {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } },
  };
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const missing = await fixtureFetch(resource, { method: 'POST', headers, body: JSON.stringify(initialize) });
  assert.equal(missing.status, 401);
  assert.match(missing.headers.get('www-authenticate'), /oauth-protected-resource\/mcp\/chatgpt/);
  await missing.body?.cancel();
  const bearer = 'Bearer ' + tokens.access_token;
  const client = new Client({ name: 'issuer-mcp-fixture', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { Authorization: bearer } },
  }));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'publikator_attach_cloud_media', 'publikator_create_text_draft', 'publikator_edit_text_draft',
      'publikator_get_publication', 'publikator_get_publication_analytics', 'publikator_get_task', 'publikator_get_text_draft',
      'publikator_list_accounts', 'publikator_list_media_sources', 'publikator_list_projects',
      'publikator_list_publications', 'publikator_list_text_drafts', 'publikator_prepare_publication',
    ]);
    const projects = await client.callTool({ name: 'publikator_list_projects', arguments: {} });
    assert.equal(JSON.parse(projects.content[0].text).items[0].id, projectId);
    const accounts = await client.callTool({ name: 'publikator_list_accounts', arguments: {} });
    assert.deepEqual(JSON.parse(accounts.content[0].text).items.map((account) => account.id), [accountId]);
    assert.ok(!JSON.stringify(accounts).includes(canary));
    const args = {
      projectId, internalTitle: 'MCP draft fixture', bodyPlain: 'Fixture text.',
      targetAccountIds: [accountId], idempotencyKey: 'test-mcp-draft',
    };
    const before = db.prepare('SELECT COUNT(*) AS n FROM posts').get().n;
    const denied = await client.callTool({ name: 'publikator_create_text_draft',
      arguments: { ...args, targetAccountIds: [deniedAccount] } });
    assert.equal(denied.isError, true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM posts').get().n, before);
    const release = beginMaintenance('MCP maintenance fixture');
    try {
      const blocked = await client.callTool({ name: 'publikator_create_text_draft', arguments: args });
      assert.equal(blocked.isError, true);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM posts').get().n, before);
    } finally {
      release();
    }
    const created = await client.callTool({ name: 'publikator_create_text_draft', arguments: args });
    assert.ok(!created.isError);
    const doc = JSON.parse(created.content[0].text);
    assert.equal(doc.status, 'DRAFT');
    const replay = await client.callTool({ name: 'publikator_create_text_draft', arguments: args });
    assert.equal(JSON.parse(replay.content[0].text).postId, doc.postId);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM posts').get().n, before + 1);
    assert.equal(db.prepare('SELECT origin FROM agent_activity_events WHERE post_id=?').get(doc.postId).origin, 'MCP');
    const listed = await client.callTool({ name: 'publikator_list_text_drafts', arguments: {} });
    assert.deepEqual(JSON.parse(listed.content[0].text).items.map((item) => item.postId), [doc.postId]);
    const invisible = await client.callTool({ name: 'publikator_get_text_draft', arguments: { postId: 'unrelated' } });
    assert.equal(invisible.isError, true);
    const read = await client.callTool({ name: 'publikator_get_text_draft', arguments: { postId: doc.postId } });
    assert.equal(JSON.parse(read.content[0].text).bodyPlain, args.bodyPlain);
    const revision = {
      postId: doc.postId, expectedContentVersion: doc.contentVersion,
      bodyPlain: 'Исправленный текст.', idempotencyKey: 'test-mcp-edit',
    };
    const edit = await client.callTool({ name: 'publikator_edit_text_draft', arguments: revision });
    const edited = JSON.parse(edit.content[0].text);
    assert.equal(edited.status, 'DRAFT');
    assert.equal(edited.bodyPlain, revision.bodyPlain);
    assert.equal(edited.contentVersion, doc.contentVersion + 1);
    const conflict = await client.callTool({ name: 'publikator_edit_text_draft',
      arguments: { ...revision, idempotencyKey: 'test-mcp-stale-edit' } });
    assert.equal(conflict.isError, true);
    const editReplay = await client.callTool({ name: 'publikator_edit_text_draft', arguments: revision });
    assert.equal(JSON.parse(editReplay.content[0].text).contentVersion, edited.contentVersion);
    const origins = db.prepare('SELECT DISTINCT origin FROM agent_activity_events WHERE post_id=?').all(doc.postId);
    assert.deepEqual(origins.map((event) => event.origin), ['MCP']);

    const otherDraft = await client.callTool({ name: 'publikator_create_text_draft',
      arguments: { ...args, idempotencyKey: 'test-mcp-publication-hidden' } });
    const hiddenPost = JSON.parse(otherDraft.content[0].text).postId;
    db.prepare('UPDATE post_targets SET account_id=?, enabled=0 WHERE post_id=?').run(deniedAccount, hiddenPost);

    const visiblePosts = await client.callTool({ name: 'publikator_list_publications', arguments: { projectId, limit: 1 } });
    const publicationPage = JSON.parse(visiblePosts.content[0].text);
    assert.deepEqual(publicationPage.items.map((item) => item.postId), [doc.postId]);
    assert.equal(publicationPage.pagination.nextCursor, null);
    const getPublication = (postId) =>
      client.callTool({ name: 'publikator_get_publication', arguments: { projectId, postId } });
    const publication = JSON.parse((await getPublication(doc.postId)).content[0].text);
    assert.equal(publication.bodyPlain, revision.bodyPlain);
    assert.equal(publication.contentVersion, edited.contentVersion);
    assert.deepEqual(publication.targets.map((item) => item.accountId), [accountId]);
    assert.deepEqual(publication.media, []);
    assert.equal((await getPublication(hiddenPost)).isError, true);
    const metrics = await client.callTool({ name: 'publikator_get_publication_analytics', arguments: { projectId } });
    const analytics = JSON.parse(metrics.content[0].text);
    assert.equal(analytics.totalPublications, 1);
    assert.equal(analytics.publications[0].status, 'DRAFT');
    assert.ok(!JSON.stringify([publication, analytics]).includes(canary));
    const forbiddenProject = await client.callTool({
      name: 'publikator_get_publication_analytics', arguments: { projectId: 'no-access' },
    });
    assert.equal(forbiddenProject.isError, true);

    const { saveImageVersioned } = await import('../dist/media.js');
    const { default: sharp } = await import('sharp');
    const image = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'orange' } }).png().toBuffer();
    const availableSources = await client.callTool({ name: 'publikator_list_media_sources', arguments: {} });
    assert.deepEqual(JSON.parse(availableSources.content[0].text).items.map((item) => item.id), [connectorId]);
    assert.ok(!availableSources.content[0].text.includes(rootFolderId));
    const importArgs = {
      postId: doc.postId, connectorId, relativePath: 'private-test.png',
      expectedContentVersion: edited.contentVersion, idempotencyKey: 'attach-test-image',
    };
    const attach = (args) => client.callTool({ name: 'publikator_attach_cloud_media', arguments: args });
    const deniedSource = await attach({ ...importArgs, connectorId: 'not-allowed' });
    assert.equal(deniedSource.isError, true);
    const escapedRoot = await attach({ ...importArgs, relativePath: '../private-test.png' });
    assert.equal(escapedRoot.isError, true);
    const nativeFetch = globalThis.fetch;
    let downloads = 0;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.href === 'https://oauth2.googleapis.com/token') {
        return Response.json({ access_token: 'fixture-drive-access-token', expires_in: 3600, token_type: 'Bearer' });
      }
      if (url.hostname !== 'www.googleapis.com') return nativeFetch(input, init);
      assert.match(new Headers(init?.headers).get('authorization'), /^Bearer fixture-drive-access-token$/);
      if (url.pathname === '/drive/v3/files') {
        assert.ok(url.searchParams.get('q').includes(rootFolderId));
        return Response.json({ files: [{
          id: 'file_fixture_chatgpt', name: 'private-test.png', mimeType: 'image/png',
          size: String(image.length), parents: [rootFolderId], capabilities: { canDownload: true },
          md5Checksum: createHash('md5').update(image).digest('hex'), version: '1',
        }] });
      }
      assert.equal(url.pathname, '/drive/v3/files/file_fixture_chatgpt');
      assert.equal(url.searchParams.get('alt'), 'media');
      downloads++;
      return new Response(image, { headers: { 'content-length': String(image.length), 'content-type': 'image/png' } });
    };
    try {
      const imported = await attach(importArgs);
      assert.equal(imported.isError, undefined, imported.content[0].text);
      const data = JSON.parse(imported.content[0].text);
      assert.deepEqual(data, { postId: doc.postId, contentVersion: edited.contentVersion + 1, status: 'DRAFT' });
      assert.deepEqual(JSON.parse((await attach(importArgs)).content[0].text), data);
      assert.equal(downloads, 1);
      assert.equal((await attach({ ...importArgs, relativePath: 'other.png' })).isError, true);
    } finally {
      globalThis.fetch = nativeFetch;
    }
    const attachment = db.prepare('SELECT relative_path FROM media WHERE post_id=?').all(doc.postId);
    assert.equal(attachment.length, 1);
    const importedPost=JSON.parse((await getPublication(doc.postId)).content[0].text);
    assert.equal((await client.callTool({name:'publikator_edit_text_draft',arguments:{
      ...revision,expectedContentVersion:importedPost.contentVersion,idempotencyKey:'reject-import'}})).isError,true);
    const mediaPath = '/public-media/' + attachment[0].relative_path;
    assert.equal((await app.inject({ method: 'GET', url: mediaPath })).statusCode, 404);
    assert.equal((await app.inject({ method: 'HEAD', url: mediaPath })).statusCode, 404);
    const bearerMedia = await app.inject({ method: 'GET', url: mediaPath, headers: { authorization: bearer } });
    assert.equal(bearerMedia.statusCode, 404);
    const ownerMedia = await app.inject({
      method: 'GET', url: mediaPath, headers: { cookie: 'publikator_session=' + owner },
    });
    assert.equal(ownerMedia.statusCode, 200);
    assert.equal(ownerMedia.headers['cache-control'], 'private, no-store');
    assert.equal(ownerMedia.headers['content-type'], 'image/jpeg');

    const manualPost = await app.inject({
      method: 'POST', url: '/api/posts',
      headers: { cookie: 'publikator_session=' + owner, origin },
      payload: { projectId, title: 'Existing owner media route', body: 'Public preview fixture', scheduleMode: 'MANUAL' },
    });
    assert.equal(manualPost.statusCode, 201);
    const manual = manualPost.json();
    const manualImage = await saveImageVersioned(manual.id, 'owner-test.png', image, manual.content_version);
    const existingMedia = await app.inject({ method: 'GET', url: '/public-media/' + manualImage.media.relative_path });
    assert.equal(existingMedia.statusCode, 200);
    const {queueTask,taskSettings}=await import('../dist/http/chatgpt-editorial.js');
    const {saveAiConnection}=await import('../dist/owner-ai-providers.js');
    const profile=saveAiConnection('owner',{provider:'polza',model:'test/chat',name:'Test',apiKey:'synthetic-fixture-key'});
    const url='/api/assistant/chatgpt-tasks';
    const settings={mode:'daily',limit:1,connectionId:profile.id,confirm:true};
    const ownerOptions={cookie:'publikator_session='+owner,origin};
    const set=(payload,headers=ownerOptions)=>app.inject({method:'PUT',url,headers,payload});
    const task={projectId,targetAccountIds:[accountId],idempotencyKey:'task-chatgpt-1',message:'Сделай пост с картинкой',media:'image',confirmCosts:true,scheduledAt:'2098-04-04T18:30:00+03:00'};
    const submit=args=>client.callTool({name:'publikator_prepare_publication',arguments:args});
    assert.equal((await submit(task)).isError,true);
    assert.equal((await set(settings,{...ownerOptions,origin:'https://example.org'})).statusCode,403);
    assert.equal((await set({...settings,confirm:false})).statusCode,400);
    assert.equal((await set(settings)).statusCode,200);
    assert.equal((await submit({...task,targetAccountIds:[deniedAccount]})).isError,true);
    const who={agentId,tokenScopes:scopes,...db.prepare('SELECT p.token_version AS tokenVersion,g.grant_version AS grantVersion FROM agent_principals p JOIN agent_grants g ON g.agent_id=p.id WHERE p.id=?').get(agentId)};
    let paid=0;
    const generate=async()=>{
      paid++;
      return {complete:true,title:'Synthetic post',body:'Generated',attachment:{data:image,kind:'image'}};
    };
    assert.equal(queueTask(who,task,generate).phase,'CLAIMED');
    assert.equal((await submit({...task,idempotencyKey:'over-limit'})).isError,true);
    let status;
    for(let i=0;i<60;i++){
      const read=await client.callTool({name:'publikator_get_task',arguments:{projectId,idempotencyKey:task.idempotencyKey}});
      status=JSON.parse(read.content[0].text);
      if(status.phase!=='CLAIMED')break;
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    assert.equal(status.phase,'COMPLETED',JSON.stringify(status));
    assert.equal(JSON.parse((await submit(task)).content[0].text).postId,status.postId);
    assert.equal(paid,1);
    const generated=JSON.parse((await getPublication(status.postId)).content[0].text);
    assert.equal(generated.status,'DRAFT');assert.equal(generated.media.length,1);
    assert.equal(generated.scheduleMode,'MANUAL');assert.equal(generated.scheduledAtUtc,null);
    assert.equal(status.proposedAtUtc,'2098-04-04T15:30:00.000Z');
    const calendar=await app.inject({method:'GET',url:'/api/calendar?from=2098-04-04&to=2098-04-05',headers:ownerOptions});
    assert.equal(calendar.statusCode,200);
    assert.equal(calendar.json().items.some(p=>p.id===status.postId),false);
    assert.equal(calendar.json().proposalItems.find(p=>p.id===status.postId)?.proposed_at_utc,status.proposedAtUtc);
    assert.throws(()=>db.prepare("UPDATE posts SET schedule_mode='AT' WHERE id=?").run(status.postId),/AGENT_OWNER_CONSENT_REQUIRED/);
    const caption={postId:status.postId,expectedContentVersion:generated.contentVersion,
      bodyPlain:'Новая подпись',idempotencyKey:'edit-generated-media'};
    const changeCaption=args=>client.callTool({name:'publikator_edit_text_draft',arguments:args});
    const changed=await changeCaption(caption);
    assert.ok(!changed.isError,changed.content[0].text);
    const savedCaption=JSON.parse(changed.content[0].text);
    assert.equal(savedCaption.contentVersion,generated.contentVersion+1);
    assert.equal(savedCaption.contentFormat,'IMAGE');
    assert.deepEqual(JSON.parse((await changeCaption(caption)).content[0].text),savedCaption);
    assert.equal((await changeCaption({...caption,idempotencyKey:'stale-caption'})).isError,true);
    const latest=JSON.parse((await getPublication(status.postId)).content[0].text);
    assert.equal(latest.bodyPlain,caption.bodyPlain);
    assert.equal(latest.status,'DRAFT');
    assert.equal(latest.scheduleMode,'MANUAL');
    assert.deepEqual(latest.targets,generated.targets);
    assert.deepEqual(latest.media,generated.media);
    assert.equal(paid,1);
    console.log('MCP-CAPTION generated media preserved PASS');
    assert.equal((await set({...settings,mode:'unlimited'})).statusCode,200);
    assert.equal(taskSettings().mode,'unlimited');
    const interrupted={...task,idempotencyKey:'test-interrupted'};
    let attempts=0;
    queueTask(who,interrupted,async(_owner,_input,_signal,step)=>{
      attempts++;step('Ожидаю видео · privateJob');throw Error('privateError');
    });
    await new Promise(resolve=>setImmediate(resolve));
    const failed=JSON.parse((await submit(interrupted)).content[0].text);
    assert.equal(failed.phase,'RECOVERY_NEEDED');
    assert.equal(failed.stage,'Ожидаю видео');
    assert.equal(failed.postId,null);
    assert.doesNotMatch(JSON.stringify(failed),/private/);
    assert.equal(attempts,1);
    assert.equal((await set({...settings,mode:'off'})).statusCode,200);
    assert.equal((await submit({...task,idempotencyKey:'off'})).isError,true);
    console.log('AI-MCP scoped task, payment gate, daily cap, replay and calendar PASS');
  } finally {
    await client.close();
  }
  await page.goto(origin + '/assistant.html');
  const overview=page.locator('#console-overview');
  await page.locator('#console-open').click();
  await overview.getByText('Запросы к ИИ за сутки').waitFor({timeout:6500});
  await page.locator('#console-permissions').click();
  await overview.getByText('Подготовка постов через MCP').waitFor({timeout:6500});
  const before=await overview.innerText();
  assert.ok(before.includes(accountId)&&!before.includes(deniedAccount));
  assert.ok(!before.includes(canary)&&before.includes('Генерация через ChatGPT выключена'));
  await page.getByRole('button',{name:'Закрыть консоль'}).click();
  await page.locator('#settings-open').click();
  await page.getByRole('tab', { name: 'MCP', exact: true }).click();
  await page.getByRole('button', { name: 'Проверить адрес', exact: true }).click();
  await page.getByText('Адрес доступен и запрашивает OAuth.', { exact: false }).waitFor();
  await page.getByRole('tab', { name: 'Доступы', exact: true }).click();
  const form = page.locator('#chatgpt-grant-form');
  await form.waitFor({ state: 'visible' });
  await form.getByText('Создавать и редактировать текстовые черновики', { exact: true }).click();
  await form.getByLabel('Подтверждаю выбранные права').check();
  const savedGrant = page.waitForResponse((response) =>
    response.request().method() === 'PUT' && response.url().endsWith('/grant'));
  await form.getByRole('button', { name: 'Сохранить права' }).click();
  assert.equal((await savedGrant).status(), 200);
  const nextScopes = db.prepare('SELECT scope_ids_json FROM agent_grants WHERE agent_id=?').get(agentId);
  assert.deepEqual(JSON.parse(nextScopes.scope_ids_json).sort(), ['accounts:read', 'media:import', 'posts:read', 'projects:read', 'sources:read']);
  await page.keyboard.press('Escape');
  await page.locator('#message-input').fill('/доступы');
  await page.locator('#message-input').press('Enter');
  await overview.getByText('Нет права создавать черновики.').waitFor({timeout:6500});
  await page.getByRole('button',{name:'Закрыть консоль'}).click();
  const revoked = await fixtureFetch(resource, { method: 'POST',
    headers: { ...headers, Authorization: bearer }, body: JSON.stringify(initialize) });
  assert.equal(revoked.status, 401);
  await revoked.body?.cancel();
  const revokedRefresh = await rotate(tokens.refresh_token);
  assert.equal(revokedRefresh.status, 400);
  assert.equal((await revokedRefresh.json()).error, 'invalid_grant');

  const relink = new URLSearchParams(query);
  relink.delete('prompt');
  relink.set('state', randomBytes(16).toString('base64url'));
  await page.goto(metadata.authorization_endpoint + '?' + relink);
  await page.getByRole('button', { name: 'Разрешить' }).waitFor();
  assert.ok(page.url().includes('/oauth/interaction/'));
  assert.ok(!(await page.locator('body').innerText()).includes('posts:write'));
  await context.close();

  clearRestoredOAuthSessions();
  const afterRestore = db.prepare('SELECT model FROM agent_oauth_artifacts').all().map((row) => row.model);
  assert.deepEqual(afterRestore, ['PublikatorOAuthSigningKey']);
  console.log('ChatGPT issuer, owner consent, scope intersection and restore invalidation PASS');
} finally {
  if (browser) await browser.close();
  if (app) await app.close();
  db.close();
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 });
}
