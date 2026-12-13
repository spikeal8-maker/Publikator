import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {Readable} from 'node:stream';

const dir=await fs.mkdtemp(path.join(os.tmpdir(),'assistant-video-'));
Object.assign(process.env,{NODE_ENV:'test',DATA_DIR:dir,APP_MASTER_KEY:'synthetic-video-composition-fixture-20261213'});
const {db}=await import('../dist/db.js');
const {prepareVideoUpload}=await import('../dist/video-media.js');
const {assembleFilm,awaitFilm}=await import('../dist/owner-ai-film.js');
const {mediaIntent}=await import('../dist/owner-ai-editorial.js');
const {polzaVideoBytes}=await import('../dist/owner-ai-web.js');
const signal=AbortSignal.timeout(60000);
try{
  const pathVideo=path.join(dir,'source.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=blue:s=320x240:d=0.5','-vcodec','libx264',pathVideo]);
  const video=await fs.readFile(pathVideo);
  const mp3=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=1.5','-f','mp3','pipe:1']);
  const jpg=await sharp({create:{width:320,height:320,channels:3,background:'#557799'}}).jpeg().toBuffer();
  const job={id:'gen_123',type:'pending'};
  let count=0;
  const result=await awaitFilm(job,async id=>++count===2?{id,type:'video',data:video.toString('base64')}:job,signal,1);
  assert.deepEqual(result,video);assert.equal(count,2);
  await assert.rejects(awaitFilm(job,async()=>({...job,id:'gen_999'}),signal,1),/Номер/);
  await assert.rejects(awaitFilm(job,async()=>job,AbortSignal.abort(),1));
  await assert.rejects(polzaVideoBytes('https://s3.polza.ai.example.org/clip.mp4',signal));
  assert.equal(mediaIntent('пост без видео').video,false);
  assert.equal(mediaIntent('пост с роликом и озвучкой').video,true);
  for(const [clip,cover] of [[video,undefined],[undefined,jpg],[undefined,undefined]]){
    const movie=await assembleFilm(clip,cover,mp3,signal);
    const prepared=await prepareVideoUpload('result.mp4',Readable.from(movie));
    try{
      assert.equal(prepared.videoCodec,'h264');assert.equal(prepared.audioCodec,'aac');
      assert.ok(prepared.durationMs>=1400&&prepared.durationMs<2500,String(prepared.durationMs));
      assert.ok(prepared.posterData.length);
    }finally{await prepared.cleanup();}
  }
  console.log('Narrated film, still, waveform and polling PASS');
}finally{db.close();await fs.rm(dir,{recursive:true,force:true});}
