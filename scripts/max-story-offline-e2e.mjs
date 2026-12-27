import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { resolveScheduleInput } from '../dist/schedule-time.js';
import { maxPersonalStoryFrame } from '../dist/platforms/max-personal-story.js';
import { PLATFORM_CAPABILITIES } from '../dist/platforms/capabilities.js';

assert.equal(PLATFORM_CAPABILITIES.max.supportsStories, false);
const dir = mkdtempSync(join(tmpdir(), 'max-story-offline-'));
const db = new Database(':memory:');
try {
  db.exec(`CREATE TABLE posts(id TEXT PRIMARY KEY, status TEXT, schedule_mode TEXT,
    scheduled_at_utc TEXT, schedule_timezone TEXT, updated_at TEXT);
    CREATE TABLE schedule_slots(enabled INTEGER,time_hhmm TEXT);
    CREATE TABLE social_accounts(id TEXT,enabled INTEGER);
    CREATE TABLE post_targets(id TEXT,account_id TEXT,post_id TEXT,enabled INTEGER,state TEXT,next_attempt_at TEXT);`);
  const tz = 'Europe/Moscow';
  function at(local, zone = tz) {
    return resolveScheduleInput({ scheduledAtLocal: local, scheduleTimezone: zone });
  }
  assert.throws(() => at('2026-03-29T02:30', 'Europe/Berlin'));
  assert.throws(() => at('2026-10-25T02:30', 'Europe/Berlin'));
  const jobs = new Map(), calls = [];
  for (const [id, minute] of [['photo','00'],['video','01'],['cancel','02']]) {
    const time = at('2027-01-15T12:' + minute);
    db.prepare("INSERT INTO posts VALUES (?, 'READY','AT',?,?,NULL)").run(id, time.scheduledAtUtc, time.scheduleTimezone);
    if (id === 'cancel') continue;
    const video = id === 'video';
    const file = join(dir, video ? 'test.mp4' : 'test.jpg');
    if (video) {
      execFileSync('ffmpeg', ['-loglevel','error','-f','lavfi','-i','color=blue:s=1080x1920:r=25',
        '-f','lavfi','-i','sine=frequency=500','-t','1','-c:v','libx264','-threads','2','-preset','ultrafast','-c:a','aac',file]);
    } else {
      await sharp({create:{width:1080,height:1920,channels:3,background:'blue'}}).jpeg().toFile(file);
    }
    const media = { post_id:id, width:1080, height:1920, mime_type:video?'video/mp4':'image/jpeg',
      sha256:createHash('sha256').update(readFileSync(file)).digest('hex'),
      ...(video ? {duration_ms:1000,video_codec:'h264',audio_codec:'aac'} : {}) };
    const input = {postId:id,publicationKind:'STORY',media:[media],text:'',credentials:{token:'never-forward'}};
    assert.throws(() => maxPersonalStoryFrame(input,77,'CHANNEL'));
    assert.throws(() => maxPersonalStoryFrame({...input,media:[media,media]},77,'PERSONAL'));
    if (video) assert.throws(() => maxPersonalStoryFrame({...input,media:[{...media,video_codec:'hevc'}]},77,'PERSONAL'));
    const plan = maxPersonalStoryFrame(input,77,'PERSONAL');
    assert.ok(!JSON.stringify(plan).includes('never-forward'));
    jobs.set(id,{plan,file});
  }
  const unexpected = () => assert.fail('Unexpected scheduler error or retry');
  const replace = (module, namedExports) => mock.module(new URL('../dist/'+module+'.js',import.meta.url), {namedExports});
  replace('config',{config:{}});
  replace('db',{db,event:unexpected,nowIso:()=>new Date().toISOString()});
  replace('runtime-gate',{maintenanceState:()=>({active:false})});
  replace('retention',{runRetentionIfDue:async()=>{}});
  replace('publisher',{publishTarget:unexpected,refreshPostStatus:unexpected,publishPost:async id=>{
    const {plan,file} = jobs.get(id);
    const output = execFileSync('/usr/bin/python3',['-B','scripts/max-story-contract.py',file],
      {input:JSON.stringify(plan),encoding:'utf8',timeout:15000});
    assert.equal(output.trim(),'verified '+plan.mime);
    calls.push(id);
    db.prepare("UPDATE posts SET status='SIMULATED' WHERE id=?").run(id);
  }});
  const {schedulerTick} = await import('../dist/scheduler.js');
  const tick = time => schedulerTick(new Date('2027-01-15T'+time+'Z'));
  await tick('08:59:59');
  assert.deepEqual(calls,[]);
  await tick('09:00:00');
  assert.deepEqual(calls,['photo']);
  db.prepare("UPDATE posts SET status='DRAFT' WHERE id='cancel'").run();
  db.prepare("UPDATE posts SET scheduled_at_utc=? WHERE id='video'").run(at('2027-01-15T12:05').scheduledAtUtc);
  await tick('09:04:59');
  assert.deepEqual(calls,['photo']);
  await tick('09:05:00');
  await tick('09:06:00');
  assert.deepEqual(calls,['photo','video']);
  console.log('MAX-STORY-DIRECT-001 offline passed');
} finally {
  mock.restoreAll();
  db.close();
  rmSync(dir,{recursive:true,force:true});
}
