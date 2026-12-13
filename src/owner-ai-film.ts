import {Readable} from 'node:stream';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {config} from './config.js';
import {OwnerAutomationError} from './owner-automation.js';
import {prepareVideoUpload} from './video-media.js';
import {polzaVideoBytes} from './owner-ai-web.js';

const run=promisify(execFile);
const problem=(text:string):never=>{throw new OwnerAutomationError('FILM_FAILED',text,422);};
const maxBytes=()=>Math.min(config.maxVideoBytes,48*1024*1024);
export async function awaitFilm(initial:any,check:(job:string)=>Promise<any>,signal:AbortSignal,
  interval=4500,download=polzaVideoBytes){
  const job=initial?.id;
  if(!/^gen_[a-zA-Z0-9_-]{1,120}$/.test(job))return problem('Не удалось проверить номер заказа.');
  let current=initial;
  for(let i=0;i<100&&current.type==='pending';i++){
    await delay(interval,undefined,{signal});
    signal.throwIfAborted();
    current=await check(job);
    if(current?.id!==job)return problem('Номер ролика не совпал с заказом.');
  }
  signal.throwIfAborted();
  if(current.type!=='video')return problem('Заказ ещё выполняется. Проверьте его по номеру.');
  const bytes=current.data?Buffer.from(current.data,'base64'):await download(current.url,signal);
  if(!bytes.length||bytes.length>maxBytes()||bytes.toString('ascii',4,8)!=='ftyp')return problem('Ожидался файл MP4 до 48 МБ.');
  return bytes;
}

// Only the generated outputs enter this path. Existing uploads keep their original codec policy.
export async function assembleFilm(video:Buffer|undefined,cover:Buffer|undefined,voice:Buffer|undefined,signal:AbortSignal){
  signal.throwIfAborted();
  if(!video&&!voice)return problem('Запросите видео или озвучку.');
  const prepared=video?await prepareVideoUpload('source.mp4',Readable.from(video)):null;
  let dir='';
  try{
    if(!voice)return video!;
    if(voice.length>12*1024*1024||!(voice.toString('ascii',0,3)==='ID3'||voice[0]===255))return problem('Неподходящий MP3.');
    await fs.mkdir(config.mediaTempDir,{recursive:true});
    dir=await fs.mkdtemp(path.join(config.mediaTempDir,'narration-'));
    const audio=path.join(dir,'speech.mp3'),picture=path.join(dir,'still.jpg'),out=path.join(dir,'out.mp4');
    const opts={signal,windowsHide:true,timeout:config.mediaProcessingTimeoutMs,maxBuffer:16384,killSignal:'SIGKILL' as const};
    await fs.writeFile(audio,voice);
    const probe=await run(config.ffprobePath,['-v','error','-protocol_whitelist','file','-f','mp3','-show_entries','format=duration','-of','csv=p=0',audio],opts);
    const seconds=Number(String(probe.stdout).trim());
    if(!Number.isFinite(seconds)||seconds<=0||seconds>120)return problem('Озвучка должна быть не длиннее двух минут.');
    const length=Math.max(seconds,(prepared?.durationMs??0)/1000);
    if(length>120)return problem('Для озвучки доступно видео до двух минут.');
    const args=['-nostdin','-v','error','-y','-filter_threads','2','-filter_complex_threads','2'];
    if(prepared)args.push('-stream_loop','-1','-protocol_whitelist','file','-f','mov','-i',prepared.tempVideoPath);
    else if(cover){
      await fs.writeFile(picture,cover);
      args.push('-loop','1','-framerate','24','-f','image2','-vcodec','mjpeg','-i',picture);
    }
    args.push('-protocol_whitelist','file','-f','mp3','-i',audio);
    if(prepared||cover)args.push('-map','0:v:0','-map','1:a:0');
    else args.push('-filter_complex','[0:a]showwaves=s=1280x720:mode=cline:colors=0x75dccb:rate=24,format=yuv420p[v]','-map','[v]','-map','0:a:0');
    if(prepared)args.push('-c:v','copy');
    else args.push(...(cover?['-vf','scale=trunc(iw/2)*2:trunc(ih/2)*2']:[]),'-c:v','libx264','-preset','veryfast','-threads','2','-pix_fmt','yuv420p');
    args.push('-map_metadata','-1','-c:a','aac','-b:a','128k','-af','apad','-t',length.toFixed(3),
      '-movflags','+faststart','-fs',String(maxBytes()),out);
    await run(config.ffmpegPath,args,opts);
    // Release the input reservation before validating the final file under the same budget.
    await prepared?.cleanup();
    const output=await fs.readFile(out);
    if(output.length>=maxBytes())return problem('Готовый ролик превышает ограничение размера.');
    const verified=await prepareVideoUpload('narrated.mp4',Readable.from(output));
    try{
      if(verified.audioCodec!=='aac'||verified.durationMs<length*1000-250)return problem('Не удалось проверить длительность озвученного видео.');
    }finally{await verified.cleanup();}
    return output;
  }finally{
    await prepared?.cleanup();
    if(dir)await fs.rm(dir,{recursive:true,force:true});
  }
}
