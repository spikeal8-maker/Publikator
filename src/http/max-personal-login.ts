import type { FastifyInstance } from 'fastify';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.js';
import { decryptJson, encryptJson } from '../crypto.js';
import { sessionAdmin } from '../admin-auth.js';

type Profile = { owner: string; session: string };
type Result = { state:'waiting'; png:Buffer } | { state:'expired' } | { state:'confirmed'; profile:Profile };
export type PersonalLoginDriver = {
  begin(): Promise<{ check(): Promise<Result>; cancel(): void }>;
  restore(profile:Profile): Promise<boolean>;
  disconnect(): void;
};

// Separate from bot credentials. No browser endpoint accepts a session or an owner ID.
const vault = join(config.dataDir, '.max-personal.v1');
function save(profile:Profile) {
  if (!/^[1-9]\d{0,19}$/.test(profile.owner) || typeof profile.session !== 'string' ||
      !profile.session || profile.session.length > 1024*1024) throw Error('Invalid profile');
  const tmp = vault + '.' + randomUUID();
  try {
    writeFileSync(tmp, encryptJson({purpose:'max-personal-v1',profile}), {mode:0o600,flag:'wx'});
    renameSync(tmp, vault);
  } finally { rmSync(tmp,{force:true}); }
}
function read() {
  try {
    const data = decryptJson<{purpose:string;profile:Profile}>(readFileSync(vault,'utf8'));
    if (data.purpose !== 'max-personal-v1') throw Error('Unexpected credential');
    return data.profile;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

export function registerPersonalLogin(app: FastifyInstance, driver?: PersonalLoginDriver) {
  type Attempt = { key:string; end:number; login:Awaited<ReturnType<PersonalLoginDriver['begin']>> };
  let pending:Attempt|undefined;
  let timer:NodeJS.Timeout|undefined;
  let active = false;
  let busy = false;
  function clear(cancel=true) {
    const attempt=pending;
    pending=undefined;
    clearTimeout(timer);
    if(cancel) attempt?.login.cancel();
  }
  app.addHook('onClose',async()=>{ clear(); driver?.disconnect(); });
  app.post('/api/max-personal/login',{logLevel:'silent'},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const cookie=request.cookies.publikator_session;
    if(!cookie || !sessionAdmin(cookie)) return reply.code(403).send({error:'Войдите как владелец Публикатора.'});
    const action=(request.body as {action?:string})?.action;
    const key=createHash('sha256').update(cookie).digest('hex');
    if(busy) return reply.code(409).send({error:'Дождитесь завершения предыдущего действия.'});
    busy=true;
    try {
      if(action==='forget'){
        clear(); active=false; driver?.disconnect(); rmSync(vault,{force:true});
        return {state:driver?'available':'unavailable'};
      }
      if(action==='cancel') {
        if(pending?.key===key) clear();
        return {state:'cancelled'};
      }
      const saved=read();
      if(!driver) return {state:'unavailable',saved:Boolean(saved)};
      if(action==='status'){
        if(saved && !active) active=await driver.restore(saved);
        return {state:active?'connected':'available',saved:Boolean(saved)};
      }
      if(action!=='start' && action!=='poll') return reply.code(400).send({error:'Неизвестное действие'});
      if(action==='start'){
        if(active || saved) return reply.code(409).send({error:'Сначала удалите прежнюю сессию.'});
        clear();
        pending={key,login:await driver.begin(),end:Date.now()+120000};
        timer=setTimeout(()=>clear(),120000);
        timer.unref();
      }
      const attempt=pending;
      if(!attempt || key!==attempt.key) return {state:'expired'};
      const result=await attempt.login.check();
      if(pending!==attempt || Date.now()>=attempt.end || result.state==='expired' || !sessionAdmin(cookie)){
        clear(); return {state:'expired'};
      }
      if(result.state==='waiting'){
        return {state:'waiting',image:result.png.toString('base64'),expires:attempt.end};
      }
      save(result.profile);
      active=true;
      clear(false);
      return {state:'connected',saved:true};
    } catch {
      clear(); active=false; driver?.disconnect();
      return reply.code(503).send({error:'Не удалось подтвердить сессию MAX. Попробуйте позже.'});
    } finally {busy=false;}
  });
}
