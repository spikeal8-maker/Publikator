import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db, nowIso, id } from './db.js';
import { decryptJson, encryptJson } from './crypto.js';
import { digest, OwnerAutomationError, recordOwnerEvent, assertOwnerActor, type OwnerActor } from './owner-automation.js';

// Existing keys issued with paid access keep their contract. Extra opt-ins for ordinary
// keys are local to this installation, outside the portable database and backup.
function binding(owner:string,key:string){
  const row=db.prepare(`SELECT key_hash,expires_at FROM owner_automation_keys
    WHERE id=? AND owner_id=? AND role='OWNER_ADMIN' AND revoked_at IS NULL AND expires_at>?`)
    .get(key,owner,nowIso());
  return row?digest(JSON.stringify([owner,key,row])):null;
}
const file=(key:string)=>path.join(config.dataDir,'.mcp-costs-'+digest(key)+'.enc');

export function ownerCosts(owner:string,key:string){
  if(key.startsWith('omk_ai_'))return !!binding(owner,key);
  try{
    const consent=decryptJson<{binding:string}>(fs.readFileSync(file(key),'utf8'));
    return !!consent.binding && consent.binding===binding(owner,key);
  }catch{return false;}
}

export function changeCosts(actor:OwnerActor,key:string,enabled:boolean){
  if(actor.kind!=='session'||actor.ownerId!=='owner')
    throw new OwnerAutomationError('SESSION_ONLY','Требуется вход владельца.',403);
  assertOwnerActor(actor);
  const current=binding(actor.ownerId,key);
  if(!current||key.startsWith('omk_ai_'))throw new OwnerAutomationError('KEY_UNAVAILABLE','Выберите активный обычный ключ.',409);
  const destination=file(key);
  if(!enabled)fs.rmSync(destination,{force:true});
  else {
    const temp=destination+'.'+id('choice');
    try{
      fs.writeFileSync(temp,encryptJson({binding:current}),{flag:'wx',mode:0o600});
      fs.renameSync(temp,destination);
    }finally{fs.rmSync(temp,{force:true});}
  }
  recordOwnerEvent(actor,'mcp_costs:'+key,enabled?'ENABLED':'DISABLED');
  return {enabled:ownerCosts(actor.ownerId,key)};
}
