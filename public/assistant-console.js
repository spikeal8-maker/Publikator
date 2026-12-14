export function setupAssistantConsole({ api, selection, openSettings, toolLabels, scopeLabels }) {
  const get = (id) => document.getElementById(id);
  const dialog = get('owner-console');
  const output = get('console-output');
  const feedback = get('console-feedback');
  let requestId = 0;

  const view=get('console-overview');
  const labels={READY:'Готовы к отправке',PUBLISHING:'Отправляются',FAILED:'Ошибки',PARTIAL:'Отправлено частично',COMPLETED:'Завершено',CANCELLED:'Отменено',INTERRUPTED:'Прервано',RUNNING:'В работе',READ:'Чтение',SUCCEEDED:'Выполнено',DENIED:'Отказано',RECOVERY_NEEDED:'Нужна проверка',PENDING:'В ожидании',CLAIMED:'Принято'};
  function add(root,tag,text){
    const el=document.createElement(tag);el.textContent=text||'';root.append(el);return el;
  }
  function card(title){
    const box=add(view,'section');add(box,'h3',title);return box;
  }
  function button(root,text,fn){
    const b=add(root,'button',text);b.type='button';b.onclick=fn;return b;
  }
  function settings(root,name,tab){
    button(root,name,async()=>{
      dialog.close();
      try{await openSettings(tab);}catch(e){get('run-state').textContent=e.message;}
    });
  }
  const date=t=>new Date(t).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'})+' МСК';
  function summary(data){
    for(const [title,items,empty] of [
      ['Отправка публикаций',data.publicationQueue,'Нет публикаций в очереди отправки, частичных отправок или ошибок.'],
      ['Запросы к ИИ за сутки',data.recentRuns,'Запросов за сутки нет.']
    ]){
      const section=card(title);
      if(!items.length)add(section,'p',empty);
      for(const x of items)add(section,'p',(labels[x.status]||x.status)+' · '+x.count);
    }
    const link=add(view,'a','Открыть публикации');link.href='/content';
    add(view,'small','Проверено '+date(data.checkedAt)+' · версия '+(data.buildSha?.slice(0,8)||'не указана'));
  }
  function actions(data){
    const list=card('Последние действия');
    if(!data.events.length)add(list,'p','Действий пока нет.');
    for(const event of data.events){
      const row=add(list,'div');
      add(row,'strong',toolLabels[event.operation]||event.operation);
      add(row,'p',(labels[event.status]||event.status)+' · '+date(event.created_at));
    }
  }
  async function access(run){
    const [status,models]=await Promise.all([api('/api/assistant/status'),api('/api/assistant/connections')]);
    if(run!==requestId)return;
    const chosen=selection(),active=models.connections.find(c=>c.enabled&&c.id===chosen.connectionId);
    const write=active?.accessMode==='OWNER_TOOLS'&&chosen.writes;
    const local=card('Ваш чат в Публикаторе');
    add(local,'strong',active?active.name+' · '+(chosen.model||active.model):'Выберите доступную модель');
    add(local,'p',!active?'Подключите и включите модель.':write?'Разрешены чтение и действия от имени владельца.':active.accessMode==='READ_ONLY'?'Для модели разрешено только чтение.':'В чате выключен переключатель «Разрешить действия».');
    const all=add(local,'details');add(all,'summary','Подключения моделей · '+models.connections.length);
    for(const c of models.connections)add(all,'p',c.name+' · '+c.model+' · '+(!c.enabled?'Выключено':c.accessMode==='READ_ONLY'?'Только чтение':'С действиями'));
    const allowed=status.tools.filter(t=>active&&status.chatTools.includes(t.name)&&(write||t.readOnly));
    const tools=add(local,'details');add(tools,'summary','Инструменты модели · '+allowed.length);
    for(const tool of allowed){
      const d=add(tools,'details');add(d,'summary',(tool.readOnly?'Чтение':'Действие')+' · '+(toolLabels[tool.name]||tool.description.split('.')[0]));
      add(d,'p',tool.description);add(d,'code',tool.name);
    }
    settings(local,'Изменить доступ модели','access');
    const ext=card('Внешний чат · ChatGPT');
    settings(ext,'Управление правами ChatGPT','access');
    if(!status.oauthAvailable||!status.chatgptAgentId){
      add(ext,'p','Подключение OAuth для ChatGPT не настроено.');settings(ext,'Настроить MCP','mcp');return;
    }
    const [agent,projects,accounts,policy]=await Promise.all([
      api('/api/owner/agents/'+encodeURIComponent(status.chatgptAgentId)),api('/api/projects'),api('/api/accounts'),api('/api/assistant/chatgpt-tasks')
    ]);
    if(run!==requestId)return;
    add(ext,'strong',agent.name||'Профиль ChatGPT');
    if(agent.status!=='ACTIVE'||!agent.grant){add(ext,'p','Профиль неактивен или доступ не предоставлен.');return;}
    add(ext,'small','Показаны права профиля. Для работы чат должен пройти авторизацию.');
    const grant=agent.grant,scope=new Set(grant.scopeIds);
    const selected=accounts.filter(a=>grant.accountIds.includes(a.id));
    const permitted=projects.filter(p=>grant.projectIds.includes(p.id));
    for(const [title,items] of [
      ['Проекты',permitted.map(p=>p.name)],
      ['Каналы и аккаунты',selected.map(a=>a.platform.toUpperCase()+' · '+a.name+(a.enabled?'':' · отключён'))],
      ['Права',Array.from(scope,s=>scopeLabels.get(s)||s)]
    ]){
      add(ext,'strong',title+' · '+items.length);
      const ul=add(ext,'ul');for(const text of items)add(ul,'li',text);
    }
    const issues=[];
    if(!scope.has('posts:read'))issues.push('Нет права читать публикации.');
    if(!scope.has('posts:write'))issues.push('Нет права создавать черновики.');
    if(!permitted.length)issues.push('Выберите проект.');
    if(!selected.some(a=>a.enabled))issues.push('Нужен хотя бы один включённый получатель.');
    if(!policy.available)issues.push('Настройте подключение ChatGPT.');
    else if(!policy.models.length)issues.push('Нужна Polza AI с разрешёнными действиями.');
    else if(policy.mode==='off')issues.push('Генерация через ChatGPT выключена. Проверьте согласие на расходы.');
    add(ext,'strong','Подготовка постов через MCP');
    for(const reason of issues)add(ext,'p',reason);
    if(!issues.length)add(ext,'p',(policy.models.find(m=>m.id===policy.connectionId)?.model||'Polza AI')+' · '+(policy.mode==='daily'?policy.limit+' задач в сутки':'Без суточного лимита'));
    add(ext,'p','Автозадача создаёт черновик. Время из внешнего чата сохраняется как предложение без отправки.');
  }
  async function display(mode){
    const run=++requestId;
    view.replaceChildren();output.textContent='';
    get('console-raw').open=false;get('console-raw').hidden=mode==='permissions';
    for(const name of ['status','actions','permissions'])get('console-'+name).setAttribute('aria-pressed',String(name===mode));
    feedback.textContent='Загружаю данные…';
    try{
      if(mode==='permissions')await access(run);
      else{
        const data=await api(mode==='actions'?'/api/assistant/actions':'/api/assistant/console/status');
        if(run!==requestId)return;
        output.textContent=JSON.stringify(data,null,2);
        if(mode==='actions')actions(data);else summary(data);
      }
      if(run===requestId)feedback.textContent='';
    }catch(e){if(run===requestId)feedback.textContent=e.message;}
  }
  function open(mode){
    if(!dialog.open)dialog.showModal();
    void display(mode);
  }
  get('console-open').onclick=()=>open('status');
  for(const name of ['status','actions','permissions'])get('console-'+name).onclick=()=>open(name);
  dialog.addEventListener('close', () => { requestId++; });
  get('console-change-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const run = ++requestId;
    try {
      const result = await api('/api/assistant/console/change-draft', {
        method: 'POST',
        body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))),
      });
      if (run !== requestId) return;
      get('console-change-text').value = result.title + '\n\n' + result.body;
      get('console-change-result').hidden = false;
      feedback.textContent = 'Описание задачи готово.';
    } catch (error) {
      if (run === requestId) feedback.textContent = error.message;
    }
  });
  get('console-copy-change').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(get('console-change-text').value);
      feedback.textContent = 'Текст задачи скопирован.';
    } catch {
      feedback.textContent = 'Системный буфер недоступен. Выделите текст и скопируйте его.';
    }
  });
  return {
    route(message){
      const mode=new Map([['/доступы','permissions'],['/статус','status'],['/журнал','actions'],['/консоль','status']]).get(message.toLowerCase());
      if(!mode)return false;
      open(mode);return true;
    },
    shortcuts(root){
      const bar=add(root,'div');bar.className='chat-start';
      button(bar,'Создать пост',()=>{const field=get('message-input');field.value='Создай пост о ';field.focus();field.dispatchEvent(new Event('input'));});
      button(bar,'Модели и доступы',()=>open('permissions'));
      button(bar,'Статус публикаций',()=>open('status'));
    }
  };
}
