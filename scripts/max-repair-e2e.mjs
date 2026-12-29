import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'max-repair-'));
Object.assign(process.env, { NODE_ENV: 'test', DATA_DIR: dir,
  APP_MASTER_KEY: 'offline-max-repair-test-encryption-fixture-only' });
const { db, migrate } = await import('../dist/db.js');
const { encryptJson } = await import('../dist/crypto.js');
const { createInitialContentRevision } = await import('../dist/content-versioning.js');
const { canonicalPlainRichJson } = await import('../dist/rich-text.js');
const { repair } = await import('../dist/cli/max-repair.js');
const originalFetch = globalThis.fetch;
const token = 'never-log-this-bot-credential';
const attachment = 'never-log-this-upload-token';
const png = await sharp({ create: { width: 1200, height: 630, channels: 3, background: '#456' } }).png().toBuffer();
const url = 'https://example.org/';
const text = 'Робот 🤖\n\n\n\n\nСклон.\n\n' + url;
const fixed = 'Робот 🤖\n\nСклон.\n\n' + url;
const now = Date.now() - 15000;
const time = new Date(now).toISOString();
const input = () => (async function* () { yield png; })();
const consent = '--allow-channel-notifications';
const calls = [];
let remote, submitted, fault, reads;
const tables = ['posts', 'post_targets', 'content_revisions', 'media', 'social_accounts'];
const snapshot = () => tables.map(t => db.prepare('SELECT * FROM ' + t).all());

function seed(id, kind = 'channel') {
  db.prepare(`INSERT INTO posts (id, project_id, title, body, body_rich_json, content_format, publication_kind,
    created_at, updated_at) VALUES (?,(SELECT id FROM projects LIMIT 1),'Robot',?,?,'IMAGE','FEED',?,?)`)
    .run(id, text, canonicalPlainRichJson(text), time, time);
  db.prepare(`INSERT INTO post_targets(id, post_id, account_id, state, published_at, external_id, updated_at)
    VALUES (?,?,'account','PUBLISHED',?,?,?)`).run('target_' + id, id, time, 'mid.' + id, time);
  db.prepare(`INSERT INTO media (id,post_id,original_name,relative_path,mime_type,size_bytes,width,height,sha256,created_at)
    VALUES (?,?,'old.jpg',?,'image/jpeg',700,1080,1350,?,?)`).run('m_' + id, id, id + '.jpg', 'a'.repeat(64), time);
  const rev = createInitialContentRevision(id, 'manual');
  db.prepare("UPDATE posts SET status='PUBLISHED',ready_revision_id=? WHERE id=?").run(rev.id, id);
  remote = { recipient: { chat_id: -1001, chat_type: kind }, timestamp: now,
    body: { mid: 'mid.' + id, seq: 33, text, attachments: [{ type: 'image', payload: { photo_id: 23 } }],
      markup: [{ type: 'link', from: text.indexOf(url), length: url.length, url }] } };
  calls.length = 0;
  reads = 0;
  fault = submitted = undefined;
  return [id, 'mid.' + id];
}

try {
  migrate();
  db.prepare(`INSERT INTO social_accounts(id, platform, name, credentials_encrypted, created_at, updated_at)
    VALUES ('account','max','MAX',?,?,?)`)
    .run(encryptJson({ accessToken: token, chatId: '-1001' }), time, time);

  globalThis.fetch = async (target, init) => {
    const path = target.pathname + target.search;
    calls.push(init.method + ' ' + path);
    assert.ok(init.dispatcher);
    assert.equal(init.redirect, 'error');
    if (target.hostname === 'iu.oneme.ru') {
      assert.equal(init.headers?.Authorization, undefined);
      assert.equal(init.body.get('data').type, 'image/png');
      return Response.json({ photos: { x: { token: attachment } } });
    }
    assert.equal(target.hostname, 'platform-api2.max.ru');
    assert.equal(init.headers.Authorization, token);
    if (init.method === 'GET') {
      if (++reads === 3 && fault === 'concurrent') remote.body.attachments[0].payload.photo_id++;
      return Response.json(remote);
    }
    if (init.method === 'POST' && path === '/uploads?type=image') {
      return Response.json({ url: 'https://iu.oneme.ru/uploadImage' });
    }
    assert.equal(init.method, 'PUT');
    assert.equal(path, '/messages?message_id=' + remote.body.mid);
    submitted = JSON.parse(init.body);
    if (fault === 'timeout') throw new Error(token);
    remote.body.text = submitted.text;
    remote.body.markup[0].from = submitted.text.indexOf(url);
    if (fault !== 'unchanged') remote.body.attachments[0].payload.photo_id++;
    return Response.json({ success: true });
  };

  const ids = seed('example');
  const before = snapshot();
  const preview = await repair(['--preview', ...ids], input());
  assert.equal(preview.status, 'PREVIEW');
  assert.equal(preview.removedLineBreaks, 3);
  assert.deepEqual(calls, ['GET /messages/mid.example']);
  assert.equal(db.prepare("SELECT count(*) n FROM publication_events WHERE event_type LIKE 'max_repair_%'").get().n, 0);
  await assert.rejects(repair(['--apply', ...ids, preview.fingerprint], input()), /NOTIFICATIONS_REQUIRE_CONSENT/);
  await assert.rejects(repair(['--apply', ...ids, '0'.repeat(64), consent], input()), /STALE_CONFIRMATION/);
  await assert.rejects(repair(['--preview', ids[0], 'mid.wrong'], input()), /NOT_SINGLE/);
  remote.body.text = 'manual edit';
  await assert.rejects(repair(['--preview', ...ids], input()), /TEXT_CONFLICT/);
  remote.body.text = text;
  remote.recipient.chat_id = 100;
  await assert.rejects(repair(['--preview', ...ids], input()), /WRONG_MESSAGE/);
  remote.recipient.chat_id = -1001;
  assert.ok(calls.every(c => c.startsWith('GET ')));
  calls.length = 0;
  const apply = ['--apply', ...ids, preview.fingerprint, consent];
  const result = await repair(apply, input());
  assert.equal(result.status, 'VERIFIED');
  assert.deepEqual(submitted, { text: fixed, attachments: [{ type: 'image', payload: { token: attachment } }] });
  await assert.rejects(repair(apply, input()), /ALREADY_ATTEMPTED/);
  assert.deepEqual(calls, ['GET /messages/mid.example', 'POST /uploads?type=image', 'POST /uploadImage',
    'GET /messages/mid.example', 'PUT /messages?message_id=mid.example', 'GET /messages/mid.example']);
  assert.deepEqual(snapshot(), before);

  for (const problem of ['concurrent', 'timeout', 'unchanged']) {
    const args = seed(problem, 'chat');
    const p = await repair(['--preview', ...args], input());
    fault = problem;
    const run = () => repair(['--apply', ...args, p.fingerprint], input());
    if (problem === 'concurrent') {
      await assert.rejects(run(), /REMOTE_CONFLICT/);
      assert.equal(submitted, undefined);
    } else {
      await assert.rejects(run(), /UNVERIFIED_DO_NOT_REPEAT/);
      await assert.rejects(run(), /ALREADY_ATTEMPTED/);
      assert.equal(submitted.notify, false);
      assert.equal(calls.filter(c => c.startsWith('PUT ')).length, 1);
    }
    assert.ok(!calls.some(c => c.startsWith('POST /messages')));
  }
  const events = db.prepare("SELECT * FROM publication_events WHERE event_type LIKE 'max_repair_%'").all();
  assert.equal(events.filter(e => e.event_type === 'max_repair_verified').length, 1);
  assert.equal(events.filter(e => e.event_type === 'max_repair_unverified').length, 2);
  assert.doesNotMatch(JSON.stringify({ preview, result, events }), /never-log|example\.org/);
  console.log('MAX-REPAIR-001 passed');
} finally {
  globalThis.fetch = originalFetch;
  db.close();
  await fs.rm(dir, { recursive: true, force: true });
}
