import { requestedSeries, showSeries } from './assistant-series.js';
import {postFlow} from './assistant-post.js';
import {currentChat,addTextOptions,createFavorites} from './assistant-favorites.js';
import {createPortrait,wantsPortrait} from './assistant-portrait.js';
import {loadTasks} from './chatgpt-editorial.js';
import {preferredMedia,renderMedia} from './assistant-media.js';
import {createStudio} from './assistant-studio.js';
import {createModelPicker} from './assistant-model-picker.js';
import {renderAssistantMarkdown} from './assistant-markdown.js';
import {setupAssistantConsole} from './assistant-console.js';
const $=id=>document.getElementById(id);
let connections=[],threads=[],threadId=null,runId=null,pollEpoch=0,attachments=[],editId=null,statusInfo=null,busy=false;
const defaults={polza:'https://polza.ai/api/v1',openai:'https://api.openai.com/v1',deepseek:'https://api.deepseek.com',ollama:'',llamacpp:'',compatible:''};
const providerGroups = { local: { ollama: 'Ollama', llamacpp: 'llama.cpp' }, cloud: {
  polza: 'Polza AI', openai: 'OpenAI', deepseek: 'DeepSeek', compatible: 'Совместимый API',
} };
const connectionChecks = new Map();
const defaultConnectionKey = 'publikator.assistant.defaultConnection';
let modelPanel = null;
let connectionEditorVersion = 0;
let pendingConnectionSave = false;
let addingLocalServer = false;
let defaultConnectionId = '';
try { defaultConnectionId = localStorage.getItem(defaultConnectionKey) || ''; } catch {}
const modelPicker=createModelPicker({api,getConnections:()=>connections,getEditId:()=>editId,onModelsChange:syncModelSave,onDiscoveryFailure:id=>{
  connectionChecks.set(id,'Сервер модели недоступен');
  renderConnectionCards();
}});
const toolLabels={publikator_list_projects:'Чтение проектов',publikator_list_accounts:'Проверка подключений',publikator_list_posts:'Чтение публикаций',publikator_get_post:'Чтение материала',publikator_preview_post:'Предпросмотр',publikator_create_post:'Создание черновика',publikator_update_post:'Редактирование материала',publikator_set_targets:'Выбор получателей',publikator_mark_ready:'Проверка готовности',publikator_publish_now:'Отправка публикации',publikator_set_schedule:'Изменение расписания',publikator_import_cloud_media:'Импорт вложения',publikator_attach_uploaded_media:'Прикрепление файла',publikator_call_operation:'Операция Publikator',publikator_list_operations:'Поиск доступных операций',publikator_list_uploads:'Чтение вложений',model:'Модель готовит ответ'};
function toast(text,error=false){$('toast').textContent=text;$('toast').classList.toggle('error',error);$('toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('toast').hidden=true,6500);}
async function api(url,options={}){const headers={...(options.body instanceof FormData?{}:{'content-type':'application/json'}),...options.headers};const response=await fetch(url,{...options,headers,credentials:'same-origin'});let data;try{data=await response.json();}catch{throw new Error('Сервер вернул непонятный ответ.');}if(response.status===401){$('login-notice').hidden=false;$('shell').hidden=true;throw new Error('Сессия завершена. Войдите в Publikator.');}if(!response.ok)throw new Error(typeof data.error==='string'?data.error:data.error?.message||data.message||'Не удалось выполнить запрос.');return data;}
function guarded(fn){return async event=>{try{await fn(event);}catch(error){toast(error.message||'Ошибка',true);}};}
function element(tag,className,text){const el=document.createElement(tag);if(className)el.className=className;if(text!==undefined)el.textContent=text;return el;}
function textWithLinks(target,text){const regex=/https?:\/\/[^\s<>"']+/g;let pos=0;for(const match of text.matchAll(regex)){target.append(document.createTextNode(text.slice(pos,match.index)));const a=document.createElement('a');a.href=match[0];a.textContent=match[0];a.target='_blank';a.rel='noopener noreferrer';target.append(a);pos=match.index+match[0].length;}target.append(document.createTextNode(text.slice(pos)));}
function renderGenerated(item,files){
  for(const file of files||[]){
    if(!/^aiup_[A-Za-z0-9-]+$/.test(file.id))continue;
    const voice=file.kind==='speech',video=file.kind==='video',src='/api/assistant/generated/'+file.id;
    const media=document.createElement(voice?'audio':video?'video':'img');
    media.className='generated-media';media.src=src;
    if(voice||video){media.controls=true;media.preload='none';}else{media.alt='Иллюстрация к публикации';media.loading='lazy';}
    const link=element('a','generated-link',voice?'Скачать MP3':video?'Скачать MP4':'Скачать иллюстрацию');
    link.href=src;link.download=voice?'voice.mp3':video?'film.mp4':'cover.jpg';
    media.onerror=()=>{link.remove();media.replaceWith(element('p','','Файл недоступен. Вложения черновика хранятся отдельно.'));};
    item.append(media,link);
    if(video){
      const send=element('button','','Видео в новую публикацию');
      send.type='button';
      send.onclick=guarded(async()=>{
        const response=await fetch(src,{credentials:'same-origin'});
        if(!response.ok)throw new Error('Временный файл уже недоступен.');
        studio.handoff('',new File([await response.blob()],'film.mp4',{type:'video/mp4'}));
      });
      item.append(send);
    }
  }
}
function renderMessages(messages){flow.reset(messages);const root=$('messages');root.replaceChildren();if(!messages.length){const empty=element('div','empty');empty.append(element('h2','', 'Что нужно сделать?'),element('p','','Попросите проверить расписание, подготовить публикацию или настроить подключение.'));ownerPanel.shortcuts(empty);root.append(empty);return;}for(const message of messages){if(message.role==='tool'){const item=element('details','message tool');item.append(element('summary','',toolLabels[message.name]||message.name||'Результат операции'));let result=message.content||'';try{result=JSON.stringify(JSON.parse(result),null,2);}catch{}item.append(element('pre','',result));root.append(item);continue;}if(!message.content)continue;const item=element('article','message '+(message.role==='user'?'user':'assistant'));item.append(element('div','label',message.role==='user'?'Вы':'Помощник'));const text=element('div','text');if(message.role==='assistant')renderAssistantMarkdown(text,message.content);else textWithLinks(text,message.content);item.append(text);showSeries(item,message,messages,guardedSeries);if(message.role==='assistant'){renderGenerated(item,message.generated);flow.actions(item,message);item.append(studio.forAnswer(message.content));}root.append(item);}root.scrollTop=root.scrollHeight;}
function renderThreads(){const root=$('threads');root.replaceChildren();for(const thread of threads){const b=element('button',thread.id===threadId?'active':'',thread.title);b.type='button';b.title=thread.title;b.addEventListener('click',guarded(()=>loadThread(thread.id)));root.append(b);}}
async function refreshThreads(){threads=(await api('/api/assistant/threads')).threads;renderThreads();}
function setBusy(value){busy=value;syncFileControls();$('stop-run').hidden=!value;$('run-state').classList.toggle('busy',value);}
async function loadThread(id,carry=false){if(!carry&&(submitting||uploading))return;pollEpoch++;flow.reset([]);changeDraft(id,carry);threadId=id;runId=null;setBusy(false);const data=await api('/api/assistant/threads/'+encodeURIComponent(id));if(threadId!==id)return;$('thread-title').textContent=data.thread.title;renderMessages(data.messages);renderThreads();$('run-state').textContent='';if(data.activeRunId){runId=data.activeRunId;setBusy(true);void pollRun(runId,++pollEpoch);}}
async function newThread(carry=false){const result=await api('/api/assistant/threads',{method:'POST',body:'{}'});await refreshThreads();await loadThread(result.id,carry===true);$('message-input').focus();}
function renderConnections(){
  const picker = $('connection-select');
  const previous = picker.value;
  const enabled = connections.filter((connection) => connection.enabled);
  const options = () => ['local','cloud'].flatMap((group) => {
    const choices = enabled.filter((connection) => connectionGroup(connection) === group);
    if (!choices.length) return [];
    const label = group === 'local' ? 'Локальные модели' : 'Облачные модели';
    const optionGroup = document.createElement('optgroup');
    optionGroup.label = label;
    optionGroup.append(...choices.map((connection) => new Option(connectionOption(connection), connection.id)));
    return [optionGroup];
  });
  picker.replaceChildren(...(enabled.length ? options() : [new Option('Подключите модель', '')]));
  addTextOptions(picker,enabled,previous||defaultConnectionId);
  picker.value = [previous, defaultConnectionId, enabled[0]?.id]
    .find((id) => [...picker.options].some(o=>o.value===id)) || '';
  const defaultsPicker = $('default-connection');
  defaultsPicker.replaceChildren(new Option('Первая доступная модель', ''), ...options());
  addTextOptions(defaultsPicker,enabled,defaultConnectionId);
  defaultsPicker.value = [...defaultsPicker.options].some(o=>o.value===defaultConnectionId)?defaultConnectionId:'';
  defaultsPicker.disabled = !enabled.length;
  renderConnectionCards();
  renderModelAccessConnections();
  updateChatAccess();
  favorites.paintQuick();
  favorites.checkLocal();
}

function connectionGroup(connection) {
  return Object.hasOwn(providerGroups.local, connection.provider) ? 'local' : 'cloud';
}

function renderConnectionCards() {
  const statusText = (c) => {
    if (!c.enabled) return 'Выключено';
    return connectionChecks.get(c.id) || ('Требуется проверка подключения');
  };
  const local = connections.filter(c => connectionGroup(c) === 'local');
  $('add-local-server').hidden = !local.length;
  const cloud = connections.filter(c => connectionGroup(c) === 'cloud');
  $('overview-local-count').textContent = local.filter(c => c.enabled).length;
  $('overview-cloud-count').textContent = cloud.filter(c => c.enabled).length;
  const card = c => {
    const item = element('div','connection-card');
    const info = element('div','connection-card-info');
    const provider = providerGroups[connectionGroup(c)][c.provider];
    info.append(element('strong','',connectionTitle(c)),
      element('span','muted',connectionGroup(c) === 'local' ? c.model : provider + ' · ' + c.model),
      element('span','connection-check',statusText(c)));
    const edit = element('button','','Открыть');
    edit.type = 'button';
    edit.setAttribute('aria-label','Открыть ' + connectionOption(c));
    edit.onclick = () => openConnectionEditor(c.provider,c.id);
    item.append(info,edit);
    return item;
  };
  const fill = (id, items, empty) => $(id).replaceChildren(...(items.length ? items.map(card) :
    [element('p','muted',empty)]));
  fill('overview-models', connections.filter(c => c.enabled), 'Добавьте модель во вкладке локальных или облачных моделей.');
  fill('cloud-connections', cloud, 'Облачных подключений пока нет.');
}
let requestedActions=$('allow-writes').checked;
$('allow-writes').addEventListener('change',()=>{requestedActions=$('allow-writes').checked;});
function updateChatAccess() {
  const connection = connections.find((item) => item.id === currentChat().connectionId);
  const readOnly = connection?.accessMode === 'READ_ONLY';
  $('allow-writes').disabled = readOnly;
  $('allow-writes').checked = !readOnly&&requestedActions;
  $('allow-writes').closest('label').title = readOnly ? 'Для этой модели включён режим «Только чтение».' : '';
}

function currentAccessConnection() {
  return connections.find((item) => item.id === $('model-access-connection').value);
}

function syncAccessForm() {
  const connection = currentAccessConnection();
  $('model-access-mode').disabled = !connection;
  $('model-access-mode').value = connection?.accessMode || 'READ_ONLY';
  $('model-access-save').disabled = !connection;
  $('model-access-confirm-row').hidden = true;
  $('model-access-confirm').checked = false;
  $('model-access-status').textContent = connection ? '' : 'Сначала подключите модель.';
}

function renderModelAccessConnections() {
  const picker = $('model-access-connection');
  const previous = picker.value;
  picker.replaceChildren(...(connections.length ? connections.map(c => new Option(connectionOption(c),c.id)) : [new Option('Нет подключений', '')]));
  if (connections.some(({ id }) => id === previous)) picker.value = previous;
  syncAccessForm();
}

function selectText(value){
  const picker=$('connection-select');
  picker.value=value||connections.find(c=>c.enabled)?.id||'';
  defaultConnectionId=value?picker.value:'';
  $('default-connection').value=defaultConnectionId;
  try{localStorage.setItem(defaultConnectionKey,defaultConnectionId);}
  catch{toast('Браузер запретил сохранение выбора.',true);}
  updateChatAccess();
  favorites.checkLocal();
}
$('connection-select').addEventListener('change',e=>selectText(e.target.value));
$('model-access-connection').addEventListener('change', syncAccessForm);
$('model-access-mode').addEventListener('change', () => {
  const elevation = currentAccessConnection()?.accessMode === 'READ_ONLY' && $('model-access-mode').value === 'OWNER_TOOLS';
  $('model-access-confirm-row').hidden = !elevation;
  $('model-access-confirm').checked = false;
});
$('model-access-form').addEventListener('submit', guarded(async (event) => {
  event.preventDefault();
  const connection = currentAccessConnection();
  if (!connection) return;
  const button = $('model-access-save');
  button.disabled = true;
  try {
    await api('/api/assistant/connections/' + encodeURIComponent(connection.id) + '/access', {
      method: 'PATCH', body: JSON.stringify({
        expectedRevision: connection.revision,
        accessMode: $('model-access-mode').value,
        confirmElevation: $('model-access-confirm').checked,
      }),
    });
    await refreshConnections();
    $('model-access-status').textContent = 'Права модели сохранены.';
  } finally {
    button.disabled = !currentAccessConnection();
  }
}));

async function refreshConnections(){
  connections=(await api('/api/assistant/connections')).connections.map(c=>
    c.provider==='compatible' && c.baseUrl===defaults.polza ? {...c,provider:'polza'} : c);
  renderConnections();
  if($('settings').open && modelPanel==='cloud')void renderMedia(api);
}
function connectionTitle(connection) {
  if (connectionGroup(connection) !== 'local') return connection.name;
  const provider = providerGroups.local[connection.provider];
  const same = connections.filter(c => c.provider === connection.provider && c.model === connection.model)
    .sort((left,right) => left.id.localeCompare(right.id));
  return same.length > 1 ? provider + ' ' + (same.findIndex(c => c.id === connection.id) + 1) : provider;
}

function connectionOption(connection) {
  return connectionTitle(connection) + ' · ' + connection.model;
}

function localConnections(provider) {
  return connections.filter(c => c.provider === provider);
}

function showDefaultLocalConnection() {
  const local = connections.filter(c => connectionGroup(c) === 'local');
  const connection = local.find(c => c.id === currentChat().connectionId) || local[0];
  openConnectionEditor(connection?.provider || 'ollama',connection?.id);
}

function closeConnectionEditor() {
  connectionEditorVersion++;
  $('model-editor').hidden = true;
  $('provider-key').value = '';
  modelPicker.cancel();
  editId = null;
}
function syncModelSave() {
  $('save-connection').disabled = pendingConnectionSave || (connectionGroup({provider:$('provider-kind').value}) === 'local' && !modelPicker.selected());
}
$('provider-model').addEventListener('change',syncModelSave);

function openConnectionEditor(provider, id = null, options = {}) {
  connectionEditorVersion++;
  const group = connectionGroup({provider});
  if (modelPanel !== group) activateSettings(group,{openLocal:false});
  const connection = connections.find(c => c.id === id && c.provider === provider);
  editId = connection?.id || null;
  const label = providerGroups[group][provider];
  $('provider-kind').replaceChildren(new Option(label, provider));
  const local = group === 'local';
  $('provider-name-row').hidden = local;
  $('provider-help').hidden = local;
  $('manual-model-options').hidden = local;
  $('save-connection').textContent = local ? 'Сохранить' : 'Проверить и сохранить';
  $('provider-url').type = local ? 'text' : 'url';
  if (local) $('provider-url').removeAttribute('aria-describedby');
  else $('provider-url').setAttribute('aria-describedby','provider-guide');
  $('provider-name').value = local ? '' : connection?.name || '';
  $('model-editor-head').hidden = local;
  if (local) {
    $('local-provider').value = provider;
    const servers = localConnections(provider);
    const server = $('local-server');
    server.replaceChildren(...(connection ? [] : [new Option('Новый адрес','')]),
      ...servers.map(c => new Option(c.baseUrl,c.id)));
    server.value = editId || '';
    $('local-server-row').hidden = servers.length < 2 && Boolean(connection || !servers.length);
  }
  $('provider-url').value = connection?.baseUrl || defaults[provider];
  $('provider-url-label').textContent = local ? 'Адрес сервера' : 'Адрес API';
  $('provider-url-row').hidden = !local && provider !== 'compatible';
  $('provider-url').placeholder = local ? (provider === 'ollama' ? '192.168.1.50:11434' : 'http://192.168.1.50:8080') : 'https://example.com/v1';
  $('provider-key').value = '';
  $('provider-help').open = provider==='polza';
  $('model-editor-title').textContent = local ? label : (connection ? 'Настроить ' + connection.name : 'Подключить ' + label);
  $('settings-panel-' + group).append($('model-editor'));
  $('model-editor').classList.toggle('local-model-editor',local);
  $('model-editor').hidden = false;
  $('delete-connection').hidden = !connection || local;
  modelPicker.selectExisting(connection,options);
}

const settingsTabs = [...$('settings').querySelectorAll('[role="tab"]')];
let chatGPTGrantLoaded = false;

function activateSettings(tabName, { focus = false, openLocal = true } = {}) {
  const selected = $('settings-tab-' + tabName);
  for (const tab of settingsTabs) {
    const active = tab === selected;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !active;
  }
  if (tabName !== 'mcp') clearNewMcpKey();
  if(tabName!=='access')$('task-agree').checked=false;
  const changed = modelPanel !== tabName;
  if (changed) {
    closeConnectionEditor();
    addingLocalServer = false;
  }
  modelPanel = tabName;
  if(tabName==='cloud')void renderMedia(api);
  if (changed && tabName === 'local' && openLocal) showDefaultLocalConnection();
  if (tabName === 'access' && !chatGPTGrantLoaded) {
    chatGPTGrantLoaded = true;
    void loadChatGPTGrant();
    void loadTasks(api);
  }
  if (focus) selected.focus();
}

async function openSettings(tab = 'general'){
  chatGPTGrantLoaded = false;
  activateSettings(tab);
  $('settings').showModal();
  await Promise.all([refreshConnections(), refreshKeys()]);
  if ($('settings').open && modelPanel === 'local' && !editId && !addingLocalServer && !$('provider-url').value) showDefaultLocalConnection();
  statusInfo = await api('/api/assistant/status');
  $('mcp-url').value = statusInfo.mcpUrl;
  renderChatGPTMcp();
}

document.querySelectorAll('[data-new-provider]').forEach(button =>
  button.addEventListener('click', () => {
    openConnectionEditor(button.dataset.newProvider);
    $('model-editor').querySelector('input:not([type=hidden])').focus();
  }));
$('model-editor-close').onclick = closeConnectionEditor;
$('local-provider').addEventListener('change', event => {
  const provider = event.target.value;
  openConnectionEditor(provider,addingLocalServer ? null : localConnections(provider)[0]?.id);
});
$('local-server').addEventListener('change', event => {
  addingLocalServer = !event.target.value;
  openConnectionEditor($('local-provider').value,event.target.value);
});
$('add-local-server').onclick = () => {
  openConnectionEditor($('local-provider').value);
  addingLocalServer = true;
  $('provider-url').focus();
};

function clearNewMcpKey() {
  $('new-key-value').value = '';
  $('new-key').hidden = true;
}

for (const [index, tab] of settingsTabs.entries()) {
  const activate = () => activateSettings(tab.id.replace('settings-tab-', ''), { focus: true });
  tab.addEventListener('click', activate);
  tab.addEventListener('keydown', (event) => {
    const next = { ArrowRight: (index + 1) % settingsTabs.length,
      ArrowLeft: (index + settingsTabs.length - 1) % settingsTabs.length, Home: 0, End: settingsTabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    settingsTabs[next].click();
  });
}
$('settings').querySelectorAll('[data-settings-tab]').forEach((button) =>
  button.addEventListener('click', () => activateSettings(button.dataset.settingsTab, { focus: true })));
$('default-connection').addEventListener('change', (event) => {
  selectText(event.target.value);
});
function renderChatGPTMcp(){
  const url=statusInfo?.chatgptMcpUrl||'';
  $('chatgpt-mcp-url').textContent=url;
  $('overview-mcp-state').textContent = url ? 'Настроен' : 'Не настроен';
  $('chatgpt-mcp-guide').hidden=!url;
  $('chatgpt-mcp-state').textContent=url
    ? 'Адрес настроен. Завершите подключение и подтвердите доступ в ChatGPT.'
    : 'OAuth для ChatGPT ещё не настроен на сервере. Для встроенного чата выберите локальную модель или облачный API.';
}
$('copy-chatgpt-url').addEventListener('click',guarded(async()=>{
  await navigator.clipboard.writeText($('chatgpt-mcp-url').textContent);
  toast('Адрес ChatGPT MCP скопирован.');
}));
$('test-chatgpt-url').addEventListener('click',guarded(async()=>{
  const status=$('chatgpt-mcp-state');
  const address=statusInfo?.chatgptMcpUrl;
  if(!address||new URL(address).origin!==location.origin)return;
  status.textContent='Проверяем адрес…';
  try {
    const response=await fetch(address,{
      method:'POST',credentials:'omit',
      headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{
        protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'publikator-setup',version:'1'},
      }}),
    });
    const challenge=response.headers.get('www-authenticate')||'';
    await response.body?.cancel();
    status.textContent=response.status===401&&challenge.includes('resource_metadata=')
      ? 'Адрес доступен и запрашивает OAuth. Теперь можно добавить его в ChatGPT.'
      : `Адрес MCP ещё не готов (HTTP ${response.status}). Проверьте настройку сервера и прокси.`;
  } catch {
    status.textContent='Не удалось связаться с адресом MCP.';
  }
}));
const chatGPTScopeLabels = new Map([
  ['projects:read', 'Просматривать проекты'],
  ['accounts:read', 'Просматривать аккаунты и доступные форматы'],
  ['posts:read', 'Читать публикации, тексты и статистику разрешённых проектов'],
  ['posts:write', 'Создавать и редактировать текстовые черновики'],
  ['sources:read', 'Просматривать разрешённые источники медиа'],
  ['media:import', 'Прикреплять изображения и MP4 из выбранных источников'],
]);
let editingChatGPTGrant = null;
let editableChatGPTSources = [];
let preparedChatGPTAgentId = '';
let chatGPTProfileRequestId = null;
let chatGPTGrantLoad = 0;

function renderGrantOptions(container, entries, selected) {
  const chosen = new Set(selected);
  container.replaceChildren(...entries.map(([value, text]) => {
    const label = element('label', '');
    const input = element('input', '');
    input.type = 'checkbox';
    input.value = value;
    input.checked = chosen.has(value);
    label.append(input, ' ' + text);
    return label;
  }));
  if (!entries.length) container.textContent = 'Пока нет доступных вариантов.';
}

async function selectChatGPTProfile() {
  const configured = statusInfo?.chatgptAgentId;
  $('chatgpt-profile-setup').hidden = Boolean(configured);
  if (configured) return configured;
  const { items } = await api('/api/owner/agents?limit=100');
  const agents = items.filter((agent) => agent.clientKind === 'chatgpt' && agent.status === 'ACTIVE');
  const select = $('chatgpt-profile-select');
  select.replaceChildren(...agents.map((agent) => {
    const option = element('option', '', agent.name);
    option.value = agent.agentId;
    return option;
  }));
  if (agents.some((agent) => agent.agentId === preparedChatGPTAgentId)) {
    select.value = preparedChatGPTAgentId;
  }
  preparedChatGPTAgentId = select.value;
  $('chatgpt-create-profile').hidden = agents.length > 0;
  $('chatgpt-profile-id').value = preparedChatGPTAgentId;
  $('chatgpt-profile-id-row').hidden = !preparedChatGPTAgentId;
  return preparedChatGPTAgentId;
}

async function loadChatGPTGrant() {
  const run = ++chatGPTGrantLoad;
  const status = $('chatgpt-permission-status');
  const form = $('chatgpt-grant-form');
  form.hidden = true;
  editingChatGPTGrant = null;
  status.textContent = 'Загружаем текущие права…';
  try {
    const agentId = await selectChatGPTProfile();
    if (run !== chatGPTGrantLoad) return;
    if (!agentId) {
      status.textContent = 'Создайте профиль, чтобы выбрать его права.';
      return;
    }
    const [agent, projects, accounts, drive, disk] = await Promise.all([
      api('/api/owner/agents/' + encodeURIComponent(agentId)),
      api('/api/projects'), api('/api/accounts'),
      api('/api/google-drive/connectors'), api('/api/yandex-disk/connectors'),
    ]);
    if (run !== chatGPTGrantLoad) return;
    const grant = agent.grant;
    if (agent.status !== 'ACTIVE' || grant.publishMode === 'PREAPPROVED_POLICY') {
      status.textContent = 'Для этого подключения требуется проверка настроек владельцем.';
      return;
    }
    editingChatGPTGrant = grant;
    const sources = [...drive.connectors, ...disk.connectors];
    editableChatGPTSources = sources.map(({id}) => id);
    renderGrantOptions($('chatgpt-grant-sources'), sources.map(({id, name}) => [id, name]), grant.sourceConnectorIds);
    renderGrantOptions($('chatgpt-grant-scopes'), [...chatGPTScopeLabels], grant.scopeIds);
    renderGrantOptions($('chatgpt-grant-projects'), projects.map(({id, name}) => [id, name]), grant.projectIds);
    renderGrantOptions($('chatgpt-grant-accounts'), accounts.map(({id, name}) => [id, name]), grant.accountIds);
    $('chatgpt-grant-confirm').checked = false;
    status.textContent = 'После изменения прав ChatGPT потребуется заново подключить. Права отправки здесь не меняются.';
    form.hidden = false;
  } catch (error) {
    if (run === chatGPTGrantLoad) status.textContent = error.message;
  }
}

$('chatgpt-profile-select').addEventListener('change', () => {
  preparedChatGPTAgentId = $('chatgpt-profile-select').value;
  void loadChatGPTGrant();
});
$('chatgpt-create-profile').addEventListener('click',guarded(async()=>{
  const button = $('chatgpt-create-profile');
  button.disabled = true;
  chatGPTProfileRequestId ||= crypto.randomUUID();
  try {
    const agent = await api('/api/owner/agents', {
      method: 'POST', headers: { 'Idempotency-Key': chatGPTProfileRequestId },
      body: JSON.stringify({ name: 'ChatGPT', clientKind: 'chatgpt' }),
    });
    preparedChatGPTAgentId = agent.agentId;
    chatGPTProfileRequestId = null;
    await loadChatGPTGrant();
  } finally {
    button.disabled = false;
  }
}));
$('chatgpt-grant-all').addEventListener('click', () => {
  for (const field of $('chatgpt-grant-form').querySelectorAll('fieldset input[type="checkbox"]')) field.checked = true;
});
$('chatgpt-grant-form').addEventListener('submit', guarded(async (event) => {
  event.preventDefault();
  const grant = editingChatGPTGrant;
  if (!grant || !$('chatgpt-grant-confirm').checked) return;
  const selected = (name) => [...$(name).querySelectorAll('input:checked')].map((field) => field.value);
  const scopeIds = [...grant.scopeIds.filter((scope) => !chatGPTScopeLabels.has(scope)), ...selected('chatgpt-grant-scopes')];
  await api('/api/owner/agents/' + encodeURIComponent(grant.agentId) + '/grant', {
    method: 'PUT', headers: { 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({
      expectedGrantVersion: grant.grantVersion, presetId: 'CUSTOM', publishMode: grant.publishMode,
      scopeIds, projectIds: selected('chatgpt-grant-projects'), accountIds: selected('chatgpt-grant-accounts'),
      sourceConnectorIds: [
        ...grant.sourceConnectorIds.filter((id) => !editableChatGPTSources.includes(id)),
        ...selected('chatgpt-grant-sources'),
      ],
      confirmElevation: true,
    }),
  });
  await loadChatGPTGrant();
  toast('Права ChatGPT сохранены.');
}));

async function saveConnection(event) {
  event.preventDefault();
  if (pendingConnectionSave) return;
  const editorVersion = connectionEditorVersion;
  const isCurrent = () => connectionEditorVersion === editorVersion;
  const old = connections.find(c => c.id === editId);
  const provider = $('provider-kind').value;
  const form = $('connection-form');
  const inputs = [...form.querySelectorAll('input,select,button')].filter(input => !input.disabled);
  pendingConnectionSave = true;
  for (const input of inputs) input.disabled = true;
  try {
    if (!modelPicker.selected()) await modelPicker.discover({quiet:false});
    if (!isCurrent()) return;
    const model = modelPicker.selected();
    if (!model) throw new Error('Выберите модель.');
    modelPicker.cancel();
    modelPicker.message('Проверяем ответ модели…','pending');
    const data = {
      name:connectionGroup({provider}) === 'local' ? providerGroups.local[provider] : ($('provider-name').value.trim() || $('provider-kind').selectedOptions[0].text),
      provider,baseUrl:modelPicker.address(),model,apiKey:modelPicker.key(),verify:true,
      ...(old ? {id:old.id,expectedRevision:old.revision,enabled:old.enabled} : {}),
    };
    const saved = await api('/api/assistant/connections',{method:'POST',body:JSON.stringify(data)});
    connectionChecks.set(saved.id,saved.verification.toolCalling ? 'Модель и инструменты проверены' : 'Модель отвечает');
    await refreshConnections();
    if (!isCurrent()) return;
    addingLocalServer = false;
    openConnectionEditor(provider,saved.id,{discoverModels:false,models:modelPicker.models()});
    selectText(saved.id);
    modelPicker.message('Сохранено. '+saved.verification.message,saved.verification.toolCalling ? 'ok' : 'info');
  } catch (error) {
    if (!isCurrent()) return;
    if (old) {
      connectionChecks.set(old.id,'Последняя проверка завершилась ошибкой');
      renderConnectionCards();
    }
    modelPicker.message(error.message,'error');
  } finally {
    pendingConnectionSave = false;
    for (const input of inputs) input.disabled = false;
    syncModelSave();
  }
}
async function refreshKeys(){const keys=(await api('/api/assistant/keys')).keys;const root=$('key-list');root.replaceChildren();for(const k of keys){const row=element('div','key-row');const info=element('div','',k.name+(k.aiCosts?' · ИИ без суточного лимита':''));info.append(element('small','',k.revoked_at?'Отключён':`${k.prefix}… · до ${new Date(k.expires_at).toLocaleDateString('ru-RU')}`));row.append(info);
    if(!k.revoked_at&&!k.id.startsWith('omk_ai_')&&Date.parse(k.expires_at)>Date.now()){
      const toggle=element('button','',k.aiCosts?'Отключить расходы ИИ':'Разрешить расходы ИИ');
      toggle.type='button';
      toggle.addEventListener('click',guarded(async()=>{
        if(!confirm((k.aiCosts?'Остановить новые платные запросы для «':'Разрешить платную генерацию без суточного лимита для «')+k.name+'»? Уже оплаченные заказы сохранятся.'))return;
        toggle.disabled=true;
        try{
          await api('/api/assistant/keys/'+encodeURIComponent(k.id)+'/ai-costs',{method:'PUT',body:JSON.stringify({enabled:!k.aiCosts,confirm:true})});
          await refreshKeys();
        }finally{toggle.disabled=false;}
      }));
      row.append(toggle);
    }
    if(!k.revoked_at){const b=element('button','danger','Отозвать');b.type='button';b.addEventListener('click',guarded(async()=>{if(!confirm('Отключить доступ этому боту?'))return;await api('/api/assistant/keys/'+encodeURIComponent(k.id)+'/revoke',{method:'POST',body:'{}'});await refreshKeys();}));row.append(b);}root.append(row);}}
const unsent=new Map();
let uploading=false,submitting=false;
function syncFileControls(){
  const locked=uploading||submitting;
  $('send-message').disabled=busy||locked;
  for(const id of ['pick-photo','pick-video','file-input','video-input'])$(id).disabled=locked||busy;
  $('new-thread').disabled=locked;
  $('threads').inert=locked;
  $('message-input').readOnly=submitting;
  $('attachments').setAttribute('aria-busy',String(uploading));
}
function changeDraft(id,carry){
  if(id===threadId||carry)return;
  const input=$('message-input');
  if(threadId&&(attachments.length||input.value))unsent.set(threadId,{files:attachments,text:input.value});
  const next=unsent.get(id);
  attachments=next?.files||[];
  input.value=next?.text||'';
  unsent.delete(id);
  renderAttachments();
}
function renderAttachments(){
  const root=$('attachments');root.replaceChildren();
  for(const file of attachments){
    const chip=element('span','file-chip');
    const movie=file.mimeType==='video/mp4';
    const preview=element(movie?'video':'img','attachment-preview');
    preview.src=file.preview;
    if(movie){preview.controls=true;preview.muted=true;preview.playsInline=true;preview.preload='metadata';}
    else preview.alt=file.name;
    const caption=element('span','attachment-name',file.name);
    caption.title=file.name;
    const size=file.sizeBytes/1048576;
    caption.append(element('small','',size>=1?size.toLocaleString('ru-RU',{maximumFractionDigits:1})+' МБ':Math.ceil(file.sizeBytes/1024)+' КБ'));
    const remove=element('button','','×');remove.type='button';
    remove.setAttribute('aria-label','Не использовать '+file.name);
    remove.onclick=()=>{
      if(submitting)return;
      URL.revokeObjectURL(file.preview);
      attachments=attachments.filter(x=>x.id!==file.id);renderAttachments();
      $('run-state').textContent=attachments.length?'Выбрано файлов · '+attachments.length:'Вложения убраны из сообщения.';
    };
    chip.append(preview,caption,remove);root.append(chip);
  }
  $('message-input').dispatchEvent(new Event('input'));
}
async function chooseFiles(files){
  if(!files.length)return;
  if(uploading||submitting||busy)throw Error('Дождитесь окончания текущей операции.');
  if(files.length+attachments.length>12)throw Error('В одном сообщении можно выбрать до 12 файлов.');
  if(files.some(f=>!f.size||!['image/jpeg','image/png','image/webp','image/gif','video/mp4'].includes(f.type)))
    throw Error('Выберите непустые файлы JPEG, PNG, WebP, GIF или MP4.');
  if(files.some(f=>f.size>512*1024*1024))throw Error('Файл больше 512 МБ. Уменьшите его и выберите снова.');
  uploading=true;syncFileControls();
  try{
    if(!threadId)await newThread(true);
    for(const [index,file] of files.entries()){
      $('run-state').textContent='Загружаю '+(index+1)+' из '+files.length+' · '+file.name;
      const form=new FormData();form.append('file',file,file.name);
      const result=await api('/api/assistant/uploads',{method:'POST',body:form});
      attachments.push({...result,preview:URL.createObjectURL(file)});renderAttachments();
    }
    $('run-state').textContent='Готово. Напишите «Создай пост» и укажите тему.';
  }catch(e){
    $('run-state').textContent='Загрузка остановлена. Проверьте вложения перед отправкой.';
    throw e;
  }finally{uploading=false;syncFileControls();}
}
function uploadFiles(event){
  const files=Array.from(event.target.files);event.target.value='';
  return chooseFiles(files);
}
const composer=$('composer');
for(const name of ['dragenter','dragover','drop'])composer.addEventListener(name,guarded(async e=>{
  if(!Array.from(e.dataTransfer?.types||[]).includes('Files'))return;
  e.preventDefault();
  composer.classList.toggle('file-hover',name!=='drop');
  if(name==='drop')await chooseFiles(Array.from(e.dataTransfer.files));
}));
composer.addEventListener('dragleave',e=>{if(!composer.contains(e.relatedTarget))composer.classList.remove('file-hover');});
function guardedSeries(series){
  return guarded(()=>sendTask('Продолжить серию карточек',undefined,series))();
}
function editorialRequest(message){
  if(!attachments.length&&requestedSeries(message))return true;
  if(attachments.length)return /^(?:\/(?:авто|auto)\s+)?(?:пожалуйста[, ]+)?(?:напиши|создай|сделай|подготовь|составь|сгенерируй)[\s\S]*?(?:пост|публикаци|черновик)/iu.test(message);
  if(/^(?:напиши|создай|сделай|подготовь|сгенерируй|составь)\s+(?:(?:короткий|новый|небольшой|мне|для меня|интересный)\s+)*пост(?:[\s.,!]|$)/iu.test(message))return true;
  if(/^\/(?:авто|auto)\s+/iu.test(message))return true;
  if(/^(?:создай|сделай|сгенерируй|подготовь|озвучь)/iu.test(message)&&/видео|ролик/iu.test(message)&&/озвуч|голос|аудио/iu.test(message))return true;
  if(/^(?:как |что |можно ли |где |покажи|удали|отмени|измени|перенеси|отправь сейчас|опубликуй сейчас)/iu.test(message))return false;
  return /(?:^|[^а-яё])(?:пост(?:[а-яё]{0,3})(?![а-яё])|публикаци|черновик|календар)/iu.test(message)&&
    /найди|поищи|составь|подготовь|создай|сделай|запланируй|напиши|сгенерируй|нарисуй|озвучь|поставь|добавь/iu.test(message)&&
    /видео|ролик|картин|изображ|визуал|фото|иллюстрац|облож|озвуч|аудио|календар|запланируй|завтра|сегодня|\d:\d\d|найди|поищи|https:\/\/|интернет/iu.test(message);
}
$('message-input').addEventListener('input',()=>{
  const info=$('editorial-info');
  info.hidden=!flow.revision($('message-input').value.trim())&&!editorialRequest($('message-input').value.trim());
  const series=!attachments.length&&requestedSeries($('message-input').value.trim());
  info.textContent=series?'Серия из '+series.count+' карточек. Оплачиваются текст и иллюстрации. Сохраню отдельный черновик для каждой площадки.':attachments.length?'Использую ваши файлы. Оплачивается текст, новые медиа не генерируются.':flow.revision($('message-input').value.trim())?.redraw?'Создам отдельный черновик с новой обложкой по описанию. Оплачиваются текст и изображение.':flow.revision($('message-input').value.trim())?'Правка текста текущего черновика по тарифу модели. Вложения сохранятся.':'Автозадача · текст и запрошенные медиа оплачиваются по тарифам моделей. В календаре сохранится черновик без отправки.';
});
async function sendMessage(event){
  event.preventDefault();
  const message=$('message-input').value.trim();
  if(!message||busy||uploading||submitting)return;
  if(!attachments.length&&ownerPanel.route(message)){$('message-input').value='';return;}
  if(!attachments.length&&await flow.publish(message))return;
  if(wantsPortrait(message))return portraitPanel.open();
  await sendTask(message);
}
async function sendTask(message,portrait,resuming){
  if(uploading||submitting)throw Error('Дождитесь загрузки и отправки файлов.');
  submitting=true;syncFileControls();
  try{await submitTask(message,portrait,resuming);}finally{submitting=false;syncFileControls();}
}
async function submitTask(message,portrait,resuming){
  if(busy)throw new Error('Дождитесь окончания предыдущей задачи.');
  if(portrait&&attachments.length)throw new Error('Уберите обычные вложения перед запуском.');
  // Direct requests open an editable proposal. Existing attachment and MCP flows keep their meaning.
  const series=resuming||(!portrait&&!attachments.length&&requestedSeries(message));
  if(series&&attachments.length)throw Error('Для продолжения уберите новые вложения.');
  if(series&&(series.count<2||series.count>10))throw Error('Выберите от 2 до 10 карточек.');
  const edit=!series&&!portrait&&!attachments.length&&flow.revision(message);
  const auto=!!series||!!edit||!!portrait||editorialRequest(message);
  if(auto&&attachments.length>1&&attachments.some(f=>f.mimeType==='video/mp4'))throw Error('Для поста в чате выберите один MP4 или фотографии. Уберите лишние файлы крестиком.');
  if(!auto&&!attachments.length && studio.route(message))return;
  if(auto&&($('allow-writes').disabled||!$('allow-writes').checked))throw new Error('Для автозадачи нужна модель с правом действий. Проверьте раздел «Доступы» и «Разрешить действия».');
  if(series&&!confirm((resuming?'Продолжить сохранённую серию? Уже готовые карточки пропущу.':'Создать серию из '+series.count+' карточек для указанных каналов?')+' По тарифу моделей оплачиваются текст и до '+series.count+' иллюстраций. Сохраню только черновики без даты и отправки.'))return;
  const {connectionId,model:chatModel}=currentChat();if(!connectionId){if(!portrait)await openSettings('local');throw new Error('Подключите модель для чата.');}if(!threadId)await newThread(true);if(!auto&&attachments.length)message+='\n\nВложения к моему сообщению (используй uploadId через publikator_attach_uploaded_media):\n'+attachments.map(a=>`${a.name}; uploadId=${a.id}; тип=${a.mimeType}; размер=${a.sizeBytes}`).join('\n');const body={threadId,connectionId,message,...(chatModel?{chatModel}:{}),...(auto?{editorial:{confirmCosts:true,...(series?{series}:{}),...(edit||{}),...(attachments.length?{uploads:attachments.map(f=>f.id)}:{}),...(portrait?{portrait}:{}),image:preferredMedia('image'),speech:preferredMedia('speech'),video:preferredMedia('video')}}:{}),allowWrites:!$('allow-writes').disabled&&$('allow-writes').checked,idempotencyKey:crypto.randomUUID()};setBusy(true);$('run-state').textContent='Запрос принят к выполнению…';try{const run=await api('/api/assistant/runs',{method:'POST',body:JSON.stringify(body)});runId=run.id;$('message-input').value='';$('editorial-info').hidden=true;for(const file of attachments)URL.revokeObjectURL(file.preview);attachments=[];renderAttachments();void pollRun(runId,++pollEpoch);void refreshThreads().catch(e=>toast(e.message,true));}catch(error){setBusy(false);$('run-state').textContent='';throw error;}}
async function pollRun(id,epoch){try{while(epoch===pollEpoch){const [run,thread]=await Promise.all([api('/api/assistant/runs/'+encodeURIComponent(id)),api('/api/assistant/threads/'+encodeURIComponent(threadId))]);if(epoch!==pollEpoch)return;renderMessages(thread.messages);$('thread-title').textContent=thread.thread.title;$('run-state').textContent=run.status==='RUNNING'?(toolLabels[run.currentOperation]||run.currentOperation||'Подготовка запроса…'):run.status==='COMPLETED'?'Готово':run.result?.text||({'FAILED':'Запрос завершился ошибкой','CANCELLED':'Запрос остановлен','INTERRUPTED':'Запрос прерван перезапуском сервера'}[run.status]||run.status);if(run.status!=='RUNNING'){if(run.result?.code==='LOCAL_OFFLINE')favorites.checkLocal();setBusy(false);runId=null;await refreshThreads();return;}await new Promise(r=>setTimeout(r,1500));}}catch(error){if(epoch===pollEpoch){setBusy(false);toast(error.message,true);$('run-state').textContent='Связь с сервером прервалась. Обновите диалог для проверки результата.';}}}
$('new-thread').addEventListener('click',guarded(newThread));$('settings-open').addEventListener('click',guarded(()=>openSettings()));$('settings-close').addEventListener('click',()=>$('settings').close());$('settings').addEventListener('close',()=>{clearNewMcpKey();closeConnectionEditor();modelPanel=null;});$('composer').addEventListener('submit',guarded(sendMessage));$('message-input').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();$('composer').requestSubmit();}});$('pick-photo').onclick=()=>$('file-input').click();$('pick-video').onclick=()=>$('video-input').click();$('video-input').onchange=guarded(uploadFiles);$('file-input').addEventListener('change',guarded(uploadFiles));$('stop-run').addEventListener('click',guarded(async()=>{if(runId){await api('/api/assistant/runs/'+encodeURIComponent(runId)+'/stop',{method:'POST',body:'{}'});$('run-state').textContent='Остановка новых действий…';}}));
$('connection-form').addEventListener('submit',guarded(saveConnection));
$('provider-url').addEventListener('input',()=>modelPicker.onEndpointChange({addressChanged:true}));
$('provider-key').addEventListener('input',()=>modelPicker.onEndpointChange());
$('provider-manual-model').addEventListener('change',()=>{
  if($('provider-manual-model').value.trim())modelPicker.message('Используется вручную указанная модель. Проверка инструментов выполняется после сохранения.','info');
});
async function removeConnection(id) {
  if (!id || !confirm('Удалить это подключение модели?')) return;
  await api('/api/assistant/connections/'+encodeURIComponent(id),{method:'DELETE'});
  connectionChecks.delete(id);
  if (editId === id) closeConnectionEditor();
  await refreshConnections();
}
$('delete-connection').addEventListener('click',guarded(() => removeConnection(editId)));
$('key-form').addEventListener('submit',guarded(async event=>{event.preventDefault();const key=await api('/api/assistant/keys',{method:'POST',body:JSON.stringify({name:$('key-name').value,days:Number($('key-days').value),allowAiCosts:$('allow-ai-costs').checked,confirmOwnerAdmin:$('confirm-owner').checked})});$('new-key-value').value=key.token;$('new-key').hidden=false;$('allow-ai-costs').checked=false;$('confirm-owner').checked=false;await refreshKeys();}));$('copy-key').addEventListener('click',guarded(async()=>{await navigator.clipboard.writeText($('new-key-value').value);toast('Ключ скопирован.');}));$('hide-key').addEventListener('click',()=>{$('new-key-value').value='';$('new-key').hidden=true;});document.querySelectorAll('[data-prompt]').forEach(b=>b.addEventListener('click',()=>{$('message-input').value=b.dataset.prompt;$('message-input').focus();}));
async function boot(){const auth=await api('/api/auth/state');if(!auth.authenticated||auth.mode!=='login'){$('login-notice').hidden=false;$('connection-state').textContent='Требуется вход';return;}statusInfo=await api('/api/assistant/status');$('shell').hidden=false;$('console-open').hidden=false;$('connection-state').textContent=`MCP · ${statusInfo.operationCount} операций`;await Promise.all([refreshConnections(),refreshThreads()]);if(threads.length)await loadThread(threads[0].id);if(!connections.length)$('run-state').textContent='Откройте «Настройки», чтобы подключить модель.';}
const studio=createStudio({
  api,settings:()=>openSettings('cloud'),
  connections:()=>connections,selected:()=>currentChat().connectionId,
  message:()=>$('message-input').value,
  attach:async(file)=>{
    const form=new FormData();form.append('file',file,file.name);
    const result=await api('/api/assistant/uploads',{method:'POST',body:form});
    attachments.push(result);renderAttachments();
  },
  insert:(value)=>{
    const input=$('message-input');
    if(input.value&&input.value!==value&&!confirm('Заменить текст в поле сообщения?'))return false;
    input.value=value;return true;
  }
});
const flow=postFlow({api,guarded,input:$('message-input'),enabled:()=>!busy&&!$('allow-writes').disabled&&$('allow-writes').checked});
const favorites=createFavorites({api,connections:()=>connections,redraw:renderConnections,selectText});
const portraitPanel=createPortrait({api,toast,submit:sendTask,hasAttachments:()=>!!attachments.length});
const ownerPanel=setupAssistantConsole({
  api, openSettings, toolLabels, scopeLabels:chatGPTScopeLabels,
  selection:()=>({...currentChat(),writes:$('allow-writes').checked&&!$('allow-writes').disabled})
});
void boot().catch(error=>toast(error.message,true));
