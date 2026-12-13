import dns from 'node:dns/promises';
import net from 'node:net';
import { Agent, request } from 'undici';
import { db, id, nowIso } from './db.js';
import { encryptJson, decryptJson } from './crypto.js';
import { OwnerAutomationError, boundedString, objectValue } from './owner-automation.js';
import { completeOpenAi, OpenAiProtocolError } from './owner-ai-responses.js';

export type AiAccessMode = 'READ_ONLY' | 'OWNER_TOOLS';

const AI_PROVIDERS = ['openai','deepseek','compatible','ollama','llamacpp'] as const;
type AiProvider = typeof AI_PROVIDERS[number];
function localProvider(provider: AiProvider): boolean {
  return provider === 'ollama' || provider === 'llamacpp';
}

export type AiConnection = { id: string; owner_id: string; name: string; provider: AiProvider; base_url: string; model: string; credentials_encrypted: string; revision: number; enabled: number; tool_verified: number; access_mode: AiAccessMode };
const DEFAULT_URLS: Record<string,string> = { openai: 'https://api.openai.com/v1', deepseek: 'https://api.deepseek.com', ollama: 'http://host.docker.internal:11434' };
function addressForbidden(address: string, localAllowed: boolean): boolean {
  const a = address.toLowerCase().replace(/^::ffff:/, '');
  if (a === '0.0.0.0' || a === '::' || /^169\.254\./.test(a) || /^fe[89ab]/.test(a)) return true;
  if (localAllowed) return false;
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.|224\.|255\.)/.test(a)
    || a === '::1' || /^f[cd]/.test(a) || !net.isIP(a);
}
function localModelAddress(address: string): boolean {
  const value = address.toLowerCase().replace(/^::ffff:/, '');
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(value)
    || value === '::1' || /^f[cd]/.test(value);
}

export const POLZA_URL = 'https://polza.ai/api/v1';

// The preset reuses the existing encrypted compatible row and restore format.
function providerInput(value: unknown) {
  const b = objectValue(value);
  if (b.provider !== 'polza') return b;
  if (b.baseUrl && b.baseUrl !== POLZA_URL) throw new OwnerAutomationError('INVALID_ENDPOINT','Для Polza AI используется фиксированный адрес.');
  return {...b, provider:'compatible',baseUrl:POLZA_URL};
}

// A dedicated TLS pass-through can be pinned by the operator. Do not waive
// DNS checks for arbitrary compatible endpoints or endpoints supplied by tools.
export function cloudRoute(base: string, gateway = process.env.PUBLIKATOR_AI_GATEWAY): string | null {
  if (!gateway || net.isIP(gateway)!==4 || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(gateway)) return null;
  return [POLZA_URL, 'https://polza.ai/api/v2', DEFAULT_URLS.openai, DEFAULT_URLS.deepseek, 'https://api.deepseek.com/v1'].includes(base) ? gateway : null;
}

export function polzaChatModel(m:any): boolean {
  return m?.type==='chat' && Array.isArray(m?.architecture?.input_modalities)
    && m.architecture.input_modalities.includes('text') && Array.isArray(m.architecture.output_modalities)
    && m.architecture.output_modalities.includes('text') && Array.isArray(m.endpoints)
    && m.endpoints.includes('/api/v1/chat/completions');
}

function normalizedEndpoint(provider: AiProvider, input: unknown): string {
  const value = typeof input === 'string' && input.trim() ? input.trim() : DEFAULT_URLS[provider];
  if (!value) throw new OwnerAutomationError('INVALID_ENDPOINT', 'Укажите адрес API.');
  let url: URL;
  try { url = new URL(value); } catch { throw new OwnerAutomationError('INVALID_ENDPOINT', 'Некорректный адрес API.'); }
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new OwnerAutomationError('INVALID_ENDPOINT', 'Адрес API не должен содержать пароль или параметры.');
  if (provider === 'openai' && (url.origin !== 'https://api.openai.com' || !['/v1','/v1/'].includes(url.pathname))) throw new OwnerAutomationError('INVALID_ENDPOINT', 'OpenAI использует https://api.openai.com/v1.');
  if (provider === 'deepseek' && (url.origin !== 'https://api.deepseek.com' || !['/','/v1','/v1/'].includes(url.pathname))) throw new OwnerAutomationError('INVALID_ENDPOINT', 'DeepSeek использует https://api.deepseek.com.');
  if (!localProvider(provider) && url.protocol !== 'https:') throw new OwnerAutomationError('INVALID_ENDPOINT', 'Для облачного провайдера требуется HTTPS.');
  if (provider === 'ollama' && !['/','/api','/api/'].includes(url.pathname)) throw new OwnerAutomationError('INVALID_ENDPOINT', 'Для Ollama укажите адрес сервера без /v1.');
  if (provider === 'llamacpp') {
    if (!['/','/v1','/v1/'].includes(url.pathname)) throw new OwnerAutomationError('INVALID_ENDPOINT','Для llama.cpp укажите адрес сервера или адрес с /v1.');
    return url.origin + '/v1';
  }
  return provider === 'ollama' ? url.origin : url.toString().replace(/\/$/, '');
}
export function connectionView(c: AiConnection): any {
  let hasKey = false;
  try { hasKey = Boolean(decryptJson<any>(c.credentials_encrypted).apiKey); } catch { /* invalid key stays unavailable */ }
  return { id:c.id, name:c.name, provider:c.provider, baseUrl:c.base_url, model:c.model, revision:c.revision, enabled:Boolean(c.enabled), toolVerified:Boolean(c.tool_verified), accessMode:c.access_mode, hasKey };
}
export function listAiConnections(ownerId: string): any[] {
  return (db.prepare('SELECT * FROM owner_ai_connections WHERE owner_id=? ORDER BY name,id').all(ownerId) as AiConnection[]).map(connectionView);
}
export function getAiConnection(ownerId: string, connectionId: string): AiConnection {
  const c = db.prepare('SELECT * FROM owner_ai_connections WHERE owner_id=? AND id=? AND enabled=1').get(ownerId, connectionId) as AiConnection|undefined;
  if (!c) throw new OwnerAutomationError('CONNECTION_NOT_FOUND', 'Подключение модели не найдено или выключено.', 404);
  return c;
}
function prepareAiConnection(ownerId: string, value: unknown) {
  const b = providerInput(value);
  if (!AI_PROVIDERS.includes(b.provider)) throw new OwnerAutomationError('INVALID_PROVIDER', 'Выберите провайдера модели.');
  const name = boundedString(b.name, 'name', 120), model = boundedString(b.model, 'model', 160);
  const baseUrl = normalizedEndpoint(b.provider, b.baseUrl);
  const old = typeof b.id === 'string' ? db.prepare('SELECT * FROM owner_ai_connections WHERE id=? AND owner_id=?').get(b.id, ownerId) as AiConnection|undefined : undefined;
  if (b.id && !old) throw new OwnerAutomationError('NOT_FOUND', 'Подключение не найдено.', 404);
  if (old && b.expectedRevision !== old.revision) throw new OwnerAutomationError('VERSION_CONFLICT', 'Настройки изменены. Обновите страницу.', 409);
  let apiKey = typeof b.apiKey === 'string' ? b.apiKey.trim() : '';
  if (!apiKey && old && old.provider === b.provider && old.base_url === baseUrl) apiKey = decryptJson<any>(old.credentials_encrypted).apiKey || '';
  if (b.clearKey === true) apiKey = '';
  if (!localProvider(b.provider) && !apiKey) throw new OwnerAutomationError('KEY_REQUIRED', 'Введите API-ключ. При изменении адреса старый ключ не переносится.');
  if (apiKey.length > 8192 || /[\r\n\u0000]/.test(apiKey)) throw new OwnerAutomationError('INVALID_KEY', 'Некорректный API-ключ.');
  const connection: AiConnection = {
    id: old?.id || id('aic'), owner_id: ownerId, name, provider: b.provider, base_url: baseUrl, model,
    credentials_encrypted: encryptJson({ apiKey }), revision: (old?.revision ?? 0) + 1,
    enabled: b.enabled === false ? 0 : 1, tool_verified: 0, access_mode: old?.access_mode ?? 'OWNER_TOOLS',
  };
  return { connection, old };
}

function persistAiConnection({connection: c, old}: ReturnType<typeof prepareAiConnection>) {
  const now = nowIso();
  if (old) {
    const r = db.prepare(`UPDATE owner_ai_connections SET name=?,provider=?,base_url=?,model=?,credentials_encrypted=?,
      revision=revision+1,tool_verified=?,enabled=?,updated_at=? WHERE id=? AND owner_id=? AND revision=?`)
      .run(c.name,c.provider,c.base_url,c.model,c.credentials_encrypted,c.tool_verified,c.enabled,now,c.id,c.owner_id,old.revision);
    if (!r.changes) throw new OwnerAutomationError('VERSION_CONFLICT', 'Настройки изменены.', 409);
  } else db.prepare(`INSERT INTO owner_ai_connections(id,owner_id,name,provider,base_url,model,credentials_encrypted,enabled,tool_verified,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(c.id,c.owner_id,c.name,c.provider,c.base_url,c.model,c.credentials_encrypted,c.enabled,c.tool_verified,now,now);
  return connectionView(db.prepare('SELECT * FROM owner_ai_connections WHERE id=?').get(c.id) as AiConnection);
}

export function saveAiConnection(ownerId: string, value: unknown) {
  return persistAiConnection(prepareAiConnection(ownerId,value));
}

export async function saveVerifiedAiConnection(ownerId: string, value: unknown) {
  const request = prepareAiConnection(ownerId,value);
  const verification = await probeAiConnection(request.connection);
  request.connection.tool_verified = Number(verification.toolCalling);
  return { ...persistAiConnection(request), verification };
}

export async function probeAiConnection(connection: AiConnection) {
  const probe = {type:'function',function:{
    name:'publikator_connection_probe',description:'Return the marker unchanged.',
    parameters:{type:'object',properties:{marker:{type:'string',enum:['publikator-ready']}},required:['marker'],additionalProperties:false},
  }};
  const result = await modelCompletion(connection,[
    {role:'system',content:'Call publikator_connection_probe exactly once with marker publikator-ready.'},
    {role:'user',content:'Call the probe now.'},
  ],[probe]);
  const call = result.tool_calls?.find((item: {function: {name: string}}) => item.function.name === probe.function.name);
  let toolCalling = false;
  try { toolCalling = Boolean(call && JSON.parse(call.function.arguments).marker === 'publikator-ready'); }
  catch { /* No tool was verified. */ }
  return {
    connected:true, toolCalling, model:connection.model,
    message:toolCalling ? 'Модель отвечает и умеет вызывать инструменты.' : 'Модель отвечает. Вызов инструментов не подтверждён.',
  };
}

export function updateAiConnectionAccess(ownerId: string, connectionId: string, value: unknown): ReturnType<typeof connectionView> {
  const input = objectValue(value);
  if (input.accessMode !== 'READ_ONLY' && input.accessMode !== 'OWNER_TOOLS') {
    throw new OwnerAutomationError('INVALID_ACCESS_MODE', 'Выберите режим доступа модели.');
  }
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM owner_ai_connections WHERE owner_id=? AND id=?')
      .get(ownerId, connectionId) as AiConnection | undefined;
    if (!row) throw new OwnerAutomationError('CONNECTION_NOT_FOUND', 'Подключение модели не найдено.', 404);
    if (row.revision !== input.expectedRevision) {
      throw new OwnerAutomationError('VERSION_CONFLICT', 'Настройки изменились. Обновите страницу.', 409);
    }
    if (row.access_mode === input.accessMode) return connectionView(row);
    if (input.accessMode === 'OWNER_TOOLS' && input.confirmElevation !== true) {
      throw new OwnerAutomationError('CONFIRM_MODEL_ACCESS', 'Подтвердите разрешение выполнять действия.', 400);
    }
    db.prepare(`UPDATE owner_ai_connections SET access_mode=?,revision=revision+1,updated_at=?
      WHERE id=? AND owner_id=? AND revision=?`)
      .run(input.accessMode, nowIso(), connectionId, ownerId, row.revision);
    return connectionView({ ...row, access_mode: input.accessMode, revision: row.revision + 1 });
  }).immediate();
}

export async function aiRequest(connection: AiConnection, suffix: string, body?: unknown, signal?: AbortSignal): Promise<any> {
  const url = new URL(connection.base_url + suffix);
  const local = localProvider(connection.provider);
  const host = url.hostname.replace(/^\[|\]$/g,'');
  const gateway = !local && url.origin === new URL(connection.base_url).origin && !url.username && !url.password
    ? cloudRoute(connection.base_url) : null;
  const addresses = gateway ? [{address:gateway,family:4}] : await (net.isIP(host)
    ? Promise.resolve([{ address:host, family:net.isIP(host) }])
    : dns.lookup(host,{all:true}).catch(() => {
        const hint = local
          ? 'Publikator не находит сервер по этому имени. Укажите адрес локальной модели, доступный из сети Publikator.'
          : 'Publikator не находит адрес облачного провайдера.';
        throw new OwnerAutomationError('MODEL_HOST_NOT_FOUND',hint,502);
      }));
  if (!addresses.length || (!gateway && addresses.some(a => addressForbidden(a.address, local)))) throw new OwnerAutomationError('ENDPOINT_BLOCKED', 'Адрес провайдера недопустим. Метаданные облака и непредусмотренные внутренние адреса запрещены.');
  if (connection.provider === 'llamacpp' && addresses.some(({address}) => !localModelAddress(address))) {
    throw new OwnerAutomationError('ENDPOINT_BLOCKED', 'Для llama.cpp укажите адрес в локальной сети или Tailscale.');
  }
  const pinned = addresses[0]!;
  const dispatcher = new Agent({ connect: { lookup: ((_hostname: string, options: any, callback: any) => options?.all ? callback(null, [{address:pinned.address,family:pinned.family}]) : callback(null, pinned.address, pinned.family)) as any } });
  const key = decryptJson<any>(connection.credentials_encrypted).apiKey;
  const media = ['/images/generations','/audio/speech','/media'].includes(suffix) || suffix.startsWith('/media/');
  const ms = media ? 180000 : 90000;
  const abort = signal ? AbortSignal.any([signal,AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
  try {
    const response = await request(url, { dispatcher, method: body === undefined ? 'GET' : 'POST', maxRedirections:0,
      headers: { accept:'application/json', ...(body === undefined ? {} : {'content-type':'application/json'}), ...(key ? { authorization:'Bearer '+key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: abort, headersTimeout:ms, bodyTimeout:ms });
    if (response.statusCode < 200 || response.statusCode >= 300) {
      await response.body.dump();
      if(local&&(response.statusCode===502||response.statusCode===503||response.statusCode===504)){
        const label=connection.provider==='ollama'?'Ollama':'llama.cpp';
        throw new OwnerAutomationError('LOCAL_OFFLINE',label+' сейчас недоступна (HTTP '+response.statusCode+'). Проверьте связь с сервером модели или выберите другое подключение сверху. Запрос не повторялся.',502);
      }
      throw new OwnerAutomationError('MODEL_HTTP_ERROR', `Провайдер вернул HTTP ${response.statusCode}. Проверьте ключ, модель, баланс и поддержку инструментов.`, 502);
    }
    const chunks: Buffer[] = []; let bytes = 0;
    for await (const chunk of response.body) {
      const b = Buffer.from(chunk); bytes += b.length;
      const catalog = connection.base_url===POLZA_URL && suffix==='/models';
      if (bytes > (media?24:catalog?12:2)*1024*1024) { response.body.destroy(); throw new OwnerAutomationError('MODEL_RESPONSE_TOO_LARGE','Ответ модели слишком большой.',502); }
      chunks.push(b);
    }
    if (suffix === '/audio/speech' && /^audio\/mpeg\b/i.test(String(response.headers['content-type']))) {
      return {audio:Buffer.concat(chunks).toString('base64')};
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new OwnerAutomationError('MODEL_INVALID_JSON','Провайдер вернул не JSON.',502); }
  } catch (error) {
    if (error instanceof OwnerAutomationError) throw error;
    if (signal?.aborted) throw new OwnerAutomationError('CANCELLED','Запрос остановлен.',409);
    throw new OwnerAutomationError('MODEL_UNAVAILABLE','Модель не ответила. Проверьте адрес и доступность сервера.',502);
  } finally { await dispatcher.close(); }
}
type DiscoveredModel = {
  id: string; label: string; parameterSize?: string; sizeBytes?: number;
  contextWindow?: number; inputModalities?: string[]; cloud: boolean;
};
async function queryAvailableModels(connection: AiConnection): Promise<DiscoveredModel[]> {
  const result = await aiRequest(connection, connection.provider === 'ollama' ? '/api/tags' : '/models');
  const rows = connection.provider === 'ollama' ? result.models : result.data;
  if (!Array.isArray(rows)) throw new OwnerAutomationError('MODEL_INVALID_RESPONSE','Провайдер не вернул список моделей.',502);
  const items: DiscoveredModel[] = []; const seen = new Set<string>();
  const polza = connection.base_url === POLZA_URL;
  for (const row of rows.slice(0,polza?1200:300)) {
    if (polza && !polzaChatModel(row)) continue;
    if (!row || typeof row !== 'object') continue;
    const id = String(row.id || row.name || row.model || '');
    if (!id || id.length > 160 || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const label = typeof row.name === 'string' && row.name.length <= 160
      && connection.provider !== 'ollama' ? row.name : id;
    items.push({
      id, label,
      ...(typeof row.details?.parameter_size === 'string' ? {parameterSize:row.details.parameter_size.slice(0,40)} : {}),
      ...(Number.isSafeInteger(row.size) && row.size > 0 ? {sizeBytes:row.size} : {}),
      ...(Number.isSafeInteger(row.context_window) && row.context_window > 0 ? {contextWindow:row.context_window} : {}),
      ...(Array.isArray(row.input_modalities) ? {inputModalities:row.input_modalities.filter((v:unknown)=>typeof v==='string').slice(0,8)} : {}),
      cloud: connection.provider === 'ollama' && /-cloud(?::|$)/i.test(id)
    });
    if (items.length >= (polza?1200:200)) break;
  }
  return items;
}
const catalog=new Map<string,{until:number,models:string[]}>();
const cacheId=(c:AiConnection)=>JSON.stringify([c.owner_id,c.id,c.revision]);
export async function listAiModels(connection: AiConnection): Promise<string[]> {
  const models=(await queryAvailableModels(connection)).map(m=>m.id);
  if(catalog.size>=50)catalog.clear();
  catalog.set(cacheId(connection),{until:Date.now()+180000,models});
  return models;
}

// Chat selections belong to a single run. Never reconfigure the shared connection or its MCP grant.
export async function chatConnection(owner:string,id:string,model?:string):Promise<AiConnection>{
  const c=getAiConnection(owner,id);
  if(!model||model===c.model)return c;
  const entry=catalog.get(cacheId(c));
  const models=entry&&entry.until>Date.now()?entry.models:await listAiModels(c);
  if(!models.includes(model))throw new OwnerAutomationError('MODEL_MISSING','Этой модели больше нет в каталоге. Выберите другую в «Моделях».',409);
  const current=getAiConnection(owner,id);
  if(current.revision!==c.revision)throw new OwnerAutomationError('CONNECTION_CHANGED','Подключение изменилось. Выберите модель заново.',409);
  return {...current,model,tool_verified:0};
}
export async function modelCompletion(connection: AiConnection, messages: any[], tools: any[], signal?: AbortSignal): Promise<any> {
  if (connection.provider === 'openai') {
    try {
      return await completeOpenAi({connectionId:connection.id,revision:connection.revision,model:connection.model},messages,tools,
        (suffix,body,abort)=>aiRequest(connection,suffix,body,abort),signal);
    } catch (error) {
      if (error instanceof OpenAiProtocolError) throw new OwnerAutomationError(error.code,error.message,502);
      throw error;
    }
  }
  const native = connection.provider === 'ollama';
  const normalized = messages.map(m => {
    const n = {...m}; delete n.openai_raw_response;
    if(connection.provider!=='deepseek')delete n.reasoning_content; if(!native)delete n.thinking;
    if (native && n.tool_calls) n.tool_calls = n.tool_calls.map((c:any) => ({ function:{name:c.function.name,arguments: typeof c.function.arguments === 'string' ? JSON.parse(c.function.arguments) : c.function.arguments} }));
    if (n.role === 'tool') { if(native){n.tool_name = n.name;delete n.tool_call_id;} delete n.name; }
    return n;
  });
  const body: any = { model:connection.model, messages:normalized, stream:false };
  if (tools.length) body.tools = tools;
  if (native) {body.options = { num_predict:4096, num_ctx:16384 };body.think=false;}
  else { if (tools.length) body.tool_choice = 'auto'; body.max_tokens = 4096; }
  const r = await aiRequest(connection, native ? '/api/chat' : '/chat/completions', body, signal);
  const message = native ? r.message : r.choices?.[0]?.message;
  if (!message || message.role !== 'assistant') throw new OwnerAutomationError('MODEL_INVALID_RESPONSE','Модель не вернула сообщение.',502);
  const output: any = {role:'assistant',content: typeof message.content === 'string' ? message.content.slice(0,24000) : ''};
  if (typeof message.thinking === 'string') output.thinking=message.thinking.slice(0,64000);
  if (typeof message.reasoning_content === 'string') output.reasoning_content=message.reasoning_content.slice(0,64000);
  if (message.tool_calls !== undefined) {
    if (!Array.isArray(message.tool_calls) || message.tool_calls.length > 12) throw new OwnerAutomationError('MODEL_INVALID_TOOLS','Некорректный список команд модели.',502);
    output.tool_calls = message.tool_calls.map((call:any) => {
      if (!call?.function || typeof call.function.name !== 'string') throw new OwnerAutomationError('MODEL_INVALID_TOOLS','Некорректная команда модели.',502);
      const args = typeof call.function.arguments === 'string' ? call.function.arguments : JSON.stringify(call.function.arguments || {});
      if (args.length > 65536) throw new OwnerAutomationError('MODEL_INVALID_TOOLS','Команда модели слишком большая.',502);
      return { id: typeof call.id === 'string' && call.id.length <= 200 ? call.id : id('call'), type:'function', function:{name:call.function.name,arguments:args} };
    });
  }
  return output;
}

/** Discover models before saving; credentials are used only for this owner-requested lookup. */
export async function discoverAiModels(ownerId:string,value:unknown):Promise<any>{
  const b=providerInput(value);
  if(!AI_PROVIDERS.includes(b.provider))throw new OwnerAutomationError('INVALID_PROVIDER','Выберите провайдера.');
  const baseUrl=normalizedEndpoint(b.provider,b.baseUrl);
  let apiKey=typeof b.apiKey==='string'?b.apiKey.trim():'';
  if(!apiKey&&typeof b.id==='string'){
    const old=db.prepare('SELECT * FROM owner_ai_connections WHERE id=? AND owner_id=?').get(b.id,ownerId) as AiConnection|undefined;
    if(old&&old.provider===b.provider&&old.base_url===baseUrl)apiKey=decryptJson<any>(old.credentials_encrypted).apiKey||'';
  }
  if(!localProvider(b.provider)&&!apiKey)throw new OwnerAutomationError('KEY_REQUIRED','Введите API-ключ для получения списка моделей.');
  if(apiKey.length>8192||/[\r\n\u0000]/.test(apiKey))throw new OwnerAutomationError('INVALID_KEY','Некорректный API-ключ.');
  const ephemeral:AiConnection={id:'discovery',owner_id:ownerId,name:'discovery',provider:b.provider,base_url:baseUrl,model:'discovery',credentials_encrypted:encryptJson({apiKey}),revision:1,enabled:1,tool_verified:0,access_mode:'READ_ONLY'};
  const details=await queryAvailableModels(ephemeral);
  const models=details.map(m=>m.id);
  const candidates=models.filter(name=>!/(?:embed|whisper|tts|audio|realtime|transcrib|moderation|dall-e|image|sora|babbage|davinci|instruct)/i.test(name));
  const order=(name:string):number=>{
    if(b.provider==='ollama'&&name==='gemma4:12b')return 0;
    if(b.provider==='deepseek'&&/^deepseek-(flash|chat)$/.test(name))return 0;
    if(/mini|flash|small|:([3-9]|1[0-2])b/i.test(name))return 1;
    if(/gpt|deepseek|qwen|gemma|llama|ornith/i.test(name))return 2;
    return 3;
  };
  candidates.sort((a,b)=>order(a)-order(b)||a.localeCompare(b));
  return {models,modelDetails:details,suggestedModel:candidates[0]||models[0]||null,toolCallingVerified:false,reachable:true};
}
