import { mountCover } from './composer-cover.js';
import { mountComposerAi } from './composer-ai.js';
import { openQuickComposer } from './quick-composer-v1.js';
import { mountComposerLayout, mountMediaGuide } from './composer-layout-v1.js';
import { mountSocialPreview, previewMedia } from './social-post-preview-v1.js';
import { scheduleModeLabel, statusLabel } from './presentation-labels.js';
import { publicationFormatLabel } from './presentation-labels.js';
import { mountRichTextEditor, plainTextToRichDocument } from './rich-text-editor-v1.js';
import { socialCredentialFields, socialCredentialsFromForm, syncVkDestinationFields, verifiedSocialCredentialsFromTest, verifiedVkCommunityKeyFromInspection, vkCommunityTokenNotice } from './social-credentials.js';

const login = document.querySelector('#login');
const app = document.querySelector('#app');
const view = document.querySelector('#view');
const title = document.querySelector('#page-title');
let projects = [];

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options, headers: { ...(options.body == null || options.body instanceof FormData ? {} : {'content-type':'application/json'}), ...(options.headers || {}) } });
  const body = response.status === 204 ? null : await response.json().catch(() => ({}));
  if (response.status === 401) {
    // Rebuild the correct form when an authenticated session expires. Simply
    // unhiding the login panel can leave both forms hidden or show a spent grant.
    if (!['/api/auth/login', '/api/auth/setup', '/api/auth/recover'].includes(url.split('?')[0])) {
      try {
        const state = await refreshAuthState();
        if (!state.authenticated) renderAuthScreen(state);
      } catch {
        renderAuthScreen({ mode: 'login' });
        document.querySelector('#login-error').textContent =
          'Не удалось проверить сессию. Проверьте соединение и попробуйте войти снова.';
      }
    }
    throw new Error(body?.error || 'Требуется вход');
  }
  if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
  return body;
}
function esc(value='') { return String(value).replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }
function badge(value, owner='app') { const raw=String(value??''); return `<span class="badge ${esc(raw)}" data-raw-status="${esc(raw)}" data-presentation-owner="${esc(owner)}">${esc(statusLabel(raw))}</span>`; }
function platformLabel(value){return ({telegram:'Telegram',vk:'VK',max:'MAX',instagram:'Instagram'})[String(value)]||String(value);}
function editorVersion(form){const value=Number(form.dataset.contentVersion);if(!Number.isInteger(value)||value<1)throw new Error('Версия поста не загружена');return value;}
function setEditorVersion(form,value){form.dataset.contentVersion=String(value);}
async function scheduleApi(url,method,payload){try{return await api(url,{method,body:JSON.stringify(payload)});}catch(err){const m=String(err.message||'').match(/Local time is ambiguous; choose one offset: (.+)$/);if(!m)throw err;const choices=m[1].split(',').map(x=>x.trim()).filter(Boolean);const chosen=window.prompt(`Это местное время встречается дважды из-за перехода часов. Выберите UTC offset: ${choices.join(' или ')}`,choices[0]||'');if(!chosen||!choices.includes(chosen))throw new Error('Для неоднозначного времени нужно выбрать один из предложенных UTC offset');return await api(url,{method,body:JSON.stringify({...payload,ambiguousOffset:chosen})});}}
let setupGrant = null;
let setupAction = null;
// Installer links use a fragment: no setup capability is sent in HTTP URLs,
// navigation history, request logs, or third-party referrers.
{
  const match = window.location.hash.match(/^#admin-(setup|recover)=([A-Za-z0-9_-]{43})$/);
  if (match) {
    setupAction = match[1];
    setupGrant = match[2];
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
}

function showLogin() {
  login.classList.remove('hidden');
  app.classList.add('hidden');
}
function showApp() {
  login.classList.add('hidden');
  app.classList.remove('hidden');
}
function modal(html) { const el=document.createElement('div'); el.className='modal'; el.innerHTML=`<div class="modal-card">${html}</div>`; el.addEventListener('click',e=>{if(e.target===el)el.remove()}); document.body.append(el); return el; }

function renderAuthScreen(state) {
  showLogin();
  const initial = state.mode === 'setup';
  const recover = setupAction === 'recover' && state.mode === 'login' && Boolean(setupGrant);
  const setup = initial && setupAction === 'setup' && Boolean(setupGrant);
  const allowForm = setup || recover;
  const loginForm = document.querySelector('#login-form');
  const setupForm = document.querySelector('#setup-form');
  const usernameRow = document.querySelector('#login-username-row');
  const username = document.querySelector('#username');
  const heading = document.querySelector('#auth-heading');
  const subtitle = document.querySelector('#auth-subtitle');
  const help = document.querySelector('#setup-help');
  loginForm.classList.toggle('hidden', initial || allowForm);
  setupForm.classList.toggle('hidden', !allowForm);
  help.classList.toggle('hidden', !initial || allowForm);
  document.querySelector('#login-error').textContent = '';
  usernameRow.classList.toggle('hidden', state.mode === 'legacy');
  username.required = state.mode !== 'legacy';
  if (recover) {
    heading.textContent = 'Восстановление доступа';
    subtitle.textContent = 'Создайте новые данные администратора.';
    document.querySelector('#setup-submit').textContent = 'Сохранить новые данные';
  } else if (setup) {
    heading.textContent = 'Добро пожаловать в Publikator';
    subtitle.textContent = 'Создайте учётную запись администратора.';
    document.querySelector('#setup-submit').textContent = 'Создать аккаунт';
  } else if (initial) {
    heading.textContent = 'Добро пожаловать в Publikator';
    subtitle.textContent = 'Создайте учётную запись администратора.';
    help.textContent = 'Для безопасного первого запуска откройте ссылку, выданную установщиком Publikator на вашем компьютере.';
  } else if (state.mode === 'legacy') {
    heading.textContent = 'Вход в Publikator';
    subtitle.textContent = 'Существующая установка: подтвердите прежний пароль администратора один раз, затем создайте личный логин.';
  } else {
    heading.textContent = 'Вход в Publikator';
    subtitle.textContent = 'Введите логин и пароль, чтобы продолжить работу.';
  }
  if (!allowForm && setupAction) {
    setupAction = null;
    setupGrant = null;
  }
}

async function refreshAuthState() {
  const response = await fetch('/api/auth/state', { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw new Error('Не удалось проверить авторизацию.');
  return response.json();
}

// Capture the fragment before the router normalizes the current history entry.
let assistantHandoff = /^#ai-post-([a-f0-9-]{36})$/.exec(location.hash);
async function enterDashboard() {
  showApp();
  await loadProjects();
  const handoff=assistantHandoff;
  assistantHandoff=null;
  if(handoff && location.pathname==='/content'){
    history.replaceState(null,'',location.pathname);
    const channel=new BroadcastChannel('publikator-post-'+handoff[1]);
    const timer=setTimeout(()=>channel.close(),30000);
    channel.onmessage=event=>{
      const data=event.data;
      if(data?.kind!=='material'||typeof data.text!=='string'||data.text.length>20000||
         (data.file && (!(data.file instanceof File)||!['image/jpeg','video/mp4'].includes(data.file.type))))return;
      clearTimeout(timer);
      channel.postMessage('received');
      channel.close();
      void openQuickComposer({assistantMaterial:data});
    };
    channel.postMessage('ready');
  }
  const auth = await refreshAuthState();
  document.querySelector('#legacy-migration-note').classList.toggle('hidden', auth.mode !== 'legacy');
}

async function bootstrap() {
  try {
    const state = await refreshAuthState();
    if (!state.authenticated || setupGrant) { renderAuthScreen(state); return; }
    await enterDashboard();
  } catch {
    showLogin();
    document.querySelector('#auth-heading').textContent = 'Вход в Publikator';
    document.querySelector('#login-error').textContent = 'Не удалось подключиться к приложению. Проверьте, что сервер запущен.';
  }
}
async function loadProjects(){ projects=await api('/api/projects'); }

document.querySelector('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  document.querySelector('#login-error').textContent = '';
  try {
    const state = await refreshAuthState();
    const payload = { password: document.querySelector('#password').value };
    if (state.mode !== 'legacy') payload.username = document.querySelector('#username').value;
    await api('/api/auth/login', { method:'POST', body:JSON.stringify(payload) });
    document.querySelector('#password').value = '';
    await enterDashboard();
  } catch(err) { document.querySelector('#login-error').textContent = err.message; }
});
document.querySelector('#setup-form').addEventListener('submit', async e => {
  e.preventDefault();
  const error = document.querySelector('#login-error');
  error.textContent = '';
  const form = e.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const payload = {
      grant: setupGrant,
      username: document.querySelector('#setup-username').value,
      password: document.querySelector('#setup-password').value,
      confirmPassword: document.querySelector('#setup-confirm').value
    };
    await api(setupAction === 'recover' ? '/api/auth/recover' : '/api/auth/setup',
      { method: 'POST', body: JSON.stringify(payload) });
    form.reset();
    setupAction = null;
    setupGrant = null;
    await enterDashboard();
  } catch (err) { error.textContent = err.message; }
  finally { button.disabled = false; }
});
document.querySelector('#logout').addEventListener('click', async() => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  const state = await refreshAuthState();
  renderAuthScreen(state);
});
document.querySelector('#legacy-migration-note').addEventListener('click', async () => {
  document.querySelector('#account-nav').click();
});
async function accountSettings() {
  const state = await api('/api/auth/state');
  const migrating = state.mode === 'legacy';
  view.innerHTML = `<section class="card auth-settings">
    <h2>${migrating ? 'Создать учётную запись администратора' : 'Безопасность аккаунта'}</h2>
    <p class="muted">${migrating
      ? 'Ваши проекты, публикации и подключения сохранятся. После переноса старый административный пароль больше не будет действовать.'
      : 'Вы вошли как ' + esc(state.username || 'администратор') + '. При смене пароля все прежние сессии завершаются.'}</p>
    <form id="account-auth-form">
      ${migrating ? '<label>Новый логин<input name="username" autocomplete="username" minlength="3" maxlength="48" required></label>'
        : '<label>Текущий пароль<input name="currentPassword" type="password" autocomplete="current-password" required></label>'}
      <label>Новый пароль<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label>
      <label>Повтор нового пароля<input name="confirmPassword" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label>
      <div><button class="primary" type="submit">${migrating ? 'Создать аккаунт' : 'Сменить пароль'}</button></div>
      <div id="account-auth-result" role="status" aria-live="polite"></div>
    </form>
  </section>`;
  const form = view.querySelector('#account-auth-form');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const data = new FormData(form);
    const result = form.querySelector('#account-auth-result');
    result.className = '';
    result.textContent = '';
    const payload = migrating
      ? { username: data.get('username'), password: data.get('password'), confirmPassword: data.get('confirmPassword') }
      : { currentPassword: data.get('currentPassword'), newPassword: data.get('password'), confirmPassword: data.get('confirmPassword') };
    try {
      await api(migrating ? '/api/auth/migrate' : '/api/auth/password',
        { method:'POST', body: JSON.stringify(payload) });
      if (migrating) { await enterDashboard(); await accountSettings(); }
      else { form.reset(); result.className = 'auth-success'; result.textContent = 'Пароль изменён. Прежние сессии завершены.'; }
      document.querySelector('#legacy-migration-note').classList.add('hidden');
    } catch (err) { result.className = 'error'; result.textContent = err.message; }
  });
}

document.querySelectorAll('.nav[data-view]').forEach(btn=>btn.addEventListener('click',async()=>{ document.querySelectorAll('.nav').forEach(x=>x.classList.remove('active')); btn.classList.add('active'); await render(btn.dataset.view); }));

async function render(name){
  const names={dashboard:'Обзор',posts:'Публикации',projects:'Проекты',accounts:'Соцсети',schedules:'Расписание',events:'Журнал',backups:'Резервные копии',account:'Учётная запись'}; title.textContent=names[name]||name;
  view.innerHTML='<div class="muted">Загрузка…</div>';
  try { if(name==='dashboard') await dashboard(); if(name==='posts') await posts(); if(name==='projects') await projectsPage(); if(name==='accounts') await accounts(); if(name==='schedules') await schedules(); if(name==='events') await events(); if(name==='backups') await backups(); if(name==='account') await accountSettings(); }
  catch(err){ view.innerHTML=`<div class="card error">${esc(err.message)}</div>`; }
}
async function dashboard(){
  const data=await api('/api/dashboard'); const map=Object.fromEntries(data.counts.map(x=>[x.status,x.count]));
  view.innerHTML=`<div class="row-actions" style="margin-bottom:16px"><button id="dashboard-quick-new-post" class="primary" type="button">+ Создать публикацию</button></div><div class="grid"><div class="card metric">Черновики<strong>${map.DRAFT||0}</strong></div><div class="card metric">Готовы<strong>${map.READY||0}</strong></div><div class="card metric">Опубликованы<strong>${map.PUBLISHED||0}</strong></div><div class="card metric">Проблемы<strong>${(map.FAILED||0)+(map.PARTIAL||0)}</strong></div></div><h2>Последние события</h2>${eventsTable(data.recentEvents)}`;
}
function eventsTable(rows){return `<table class="table"><thead><tr><th>Время</th><th>Событие</th><th>Сообщение</th></tr></thead><tbody>${rows.map(x=>`<tr><td class="small">${esc(new Date(x.created_at).toLocaleString())}</td><td>${esc(x.event_type)}</td><td class="${x.level==='error'?'event-error':''}">${esc(x.message)}</td></tr>`).join('')||'<tr><td colspan="3">Пока пусто</td></tr>'}</tbody></table>`;}
function publicationsHelpHtml(){
 return '<details class="posts-help"><summary aria-label="Как работать с публикациями">i</summary><div><strong>Публикации</strong><p>«Создать публикацию» открывает единый редактор: текст, фото или видео, конкретные получатели и время. Черновик можно сохранить без отправки. Перед немедленной публикацией сервис запрашивает подтверждение получателей.</p><p>Заголовки колонок сортируют список: первое нажатие — по возрастанию, второе — по убыванию. Стрелка показывает направление. «Когда» сортирует по точной дате, материалы без даты остаются в конце; «Состояние» — от проблемных к опубликованным. Это меняет только порядок строк, не расписание отправки.</p><p>В строке показаны проект и выбранные подключения, формат, режим и время. Число файлов — это медиа материала, а не количество публикаций. «Запланированы» — материалы с точной датой; сама дата не означает, что материал готов к отправке.</p><p>Нажмите строку, карточку или «Открыть»: редактируемый материал сразу откроется с крупным медиа и полями. «Сведения» — история, результаты и дополнительные действия. Изменение готовой публикации требует повторной проверки готовности. Для опубликованного доступен просмотр, без изменения отправленного содержимого. «Открыть» показывает подробности, историю и разрешённые действия.</p><p>Черновик — ещё не готов к отправке. Готово — проверен и ожидает запуска. Опубликовано — площадка подтвердила отправку. При ошибке или неизвестном результате сначала откройте подробности: повторная отправка может создать дубль.</p><p>Активные, Архив и Корзина — разные разделы. Поиск и фильтры применяются к текущему разделу. Восстановление материала из архива или корзины требует новой проверки готовности.</p><p>Время в списке показано в часовом поясе этого устройства: '+esc(Intl.DateTimeFormat().resolvedOptions().timeZone)+'. Полный часовой пояс расписания находится в подробностях.</p></div></details>';
}
function publicationFilesLabel(value){const n=Number(value||0);return n===0?'Без файлов':n+' '+(n%10===1&&n%100!==11?'файл':n%10>=2&&n%10<=4&&(n%100<12||n%100>14)?'файла':'файлов');}
function publicationRows(rows){
 return rows.map(p=>{
  let selected=[];try{selected=JSON.parse(p.publication_targets||'[]');}catch{}
  const names=selected.map(t=>platformLabel(t.platform)+' · '+t.name).join(' / ')||'Не выбраны';
  const exact=p.scheduled_at_utc||p.scheduled_at;
  const when=p.schedule_mode==='AT'&&exact?new Date(exact).toLocaleString('ru-RU',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}):p.schedule_mode==='QUEUE'?'Из очереди':'Без даты';
  const canEdit=['DRAFT','READY','FAILED'].includes(p.status)&&!['ARCHIVED','TRASHED'].includes(p.editorial_stage);
  return `<tr data-post-id="${esc(p.id)}" data-search="${esc([p.title,p.body,p.project_name,names].join(' ').toLowerCase())}" data-schedule="${esc(p.schedule_mode)}" data-sort-title="${esc(p.title)}" data-sort-project="${esc(p.project_name)}" data-sort-format="${esc(publicationFormatLabel(p.publication_kind,p.content_format))}" data-sort-status="${esc(p.status)}" data-sort-when="${esc(p.schedule_mode==='AT'?(exact||''):'')}" tabindex="0" aria-label="Открыть публикацию: ${esc(p.title)}"><td><div class="post-list-main">${p.thumbnail_path?`<img class="post-list-thumb" src="/public-media/${esc(p.thumbnail_path)}" alt="" loading="lazy">`:'<span class="post-list-thumb post-list-placeholder" aria-hidden="true">≡</span>'}<div><strong title="${esc(p.title)}">${esc(p.title)}</strong><div class="small muted">${esc(String(p.body||'').slice(0,120))}</div></div></div></td><td><span class="post-project">${esc(p.project_name)}</span><span class="post-targets" title="${esc(names)}">${esc(names)}</span></td><td><span class="post-format">${esc(publicationFormatLabel(p.publication_kind,p.content_format))}</span><span class="post-media-count">${esc(publicationFilesLabel(p.media_count))}</span></td><td data-raw-schedule="${esc(p.schedule_mode)}"><span class="post-schedule-label">${esc(scheduleModeLabel(p.schedule_mode))}</span><span class="post-when">${esc(when)}</span></td><td>${badge(p.status,'content')}<span class="post-editorial-stage">${['IDEA','IN_REVIEW'].includes(p.editorial_stage)?esc(statusLabel(p.editorial_stage)):''}</span></td><td><div class="post-row-actions"><button class="secondary open-post" data-open-publication="1" data-id="${esc(p.id)}">Открыть</button><button type="button" class="post-inspect" data-inspect-post="${esc(p.id)}">Сведения</button></div></td></tr>`;
 }).join('')||'<tr><td colspan="6">Публикаций пока нет</td></tr>';
}
function bindPublicationSorting(table){
 if(!table)return;
 let key='',direction=1;
 const collator=new Intl.Collator('ru',{numeric:true,sensitivity:'base'});
 const weights={FAILED:0,RECOVERY_NEEDED:1,PARTIAL:2,RETRY:3,DRAFT:4,READY:5,PUBLISHING:6,PUBLISHED:7};
 const sort=()=>{
  if(!key||!table.isConnected)return;
  const body=table.tBodies[0],rows=[...body.querySelectorAll('tr[data-post-id]')];
  const sorted=[...rows].sort((a,b)=>{
   const av=a.dataset['sort'+key[0].toUpperCase()+key.slice(1)],bv=b.dataset['sort'+key[0].toUpperCase()+key.slice(1)];
   if(key==='when'){const at=Date.parse(av),bt=Date.parse(bv);if(!Number.isFinite(at))return Number.isFinite(bt)?1:0;if(!Number.isFinite(bt))return -1;return (at-bt)*direction;}
   if(key==='status')return ((weights[av]??99)-(weights[bv]??99))*direction;
   return collator.compare(av||'',bv||'')*direction;
  });
  if(sorted.some((row,index)=>row!==rows[index]))body.append(...sorted);
 };
 table.querySelectorAll('[data-post-sort]').forEach(button=>button.addEventListener('click',()=>{
  const next=button.dataset.postSort;direction=key===next?-direction:1;key=next;
  table.querySelectorAll('[data-post-sort]').forEach(b=>{b.closest('th').setAttribute('aria-sort',b===button?(direction===1?'ascending':'descending'):'none');b.querySelector('span').textContent=b===button?(direction===1?'↑':'↓'):'';});
  sort();
 }));
 new MutationObserver(sort).observe(table.tBodies[0],{childList:true});
 const open=event=>{
  if(event.target.closest('button,a,input,textarea,select,summary,label'))return;
  const row=event.target.closest('tr[data-post-id]');if(!row||window.getSelection()?.toString())return;
  if(event.type==='keydown'&&!['Enter',' '].includes(event.key))return;
  if(event.type==='keydown')event.preventDefault();
  row.querySelector('.open-post')?.click();
 };
 table.addEventListener('click',open);table.addEventListener('keydown',open);
}
window.PublikatorPublicationRows=publicationRows;
document.addEventListener('publikator:publication-saved',()=>{if(document.documentElement.dataset.page==='content')document.querySelector('.nav[data-view="posts"]')?.click();});
async function posts(){
 const rows=await api('/api/posts');
 if(title.textContent!=='Публикации'&&document.documentElement.dataset.page!=='content')return;
 view.innerHTML=`<div class="posts-page"><div class="toolbar posts-toolbar"><button id="quick-new-post" class="primary" type="button">+ Создать публикацию</button>${publicationsHelpHtml()}</div><table class="table posts-table"><thead><tr><th aria-sort="none"><button type="button" data-post-sort="title">Публикация <span></span></button></th><th aria-sort="none"><button type="button" data-post-sort="project">Проект / площадки <span></span></button></th><th aria-sort="none"><button type="button" data-post-sort="format">Формат <span></span></button></th><th aria-sort="none"><button type="button" data-post-sort="when">Когда <span></span></button></th><th aria-sort="none"><button type="button" data-post-sort="status">Состояние <span></span></button></th><th>Действия</th></tr></thead><tbody>${publicationRows(rows)}</tbody></table><p class="posts-filter-empty" hidden>По выбранным фильтрам ничего не найдено.</p></div>`;
 bindPublicationSorting(view.querySelector('.posts-table'));
 document.querySelectorAll('.open-post').forEach(b=>b.onclick=()=>postEditor(b.dataset.id));
}
document.addEventListener('click',async event=>{
 const button=event.target instanceof Element?event.target.closest('[data-inspect-post]'):null;if(!button)return;
 button.disabled=true;
 try{await window.PublikatorEditorial.openContentInspector(button.dataset.inspectPost);}
 catch(error){window.alert(error instanceof Error?error.message:String(error));}finally{button.disabled=false;}
});
function editorSectionHtml(titleText,note,index){return `<div class="ui-editor-section-title full"><span>${esc(index)}</span><div><strong>${esc(titleText)}</strong><details class="posts-help editor-help"><summary aria-label="Подсказка: ${esc(titleText)}">i</summary><div>${esc(note)} ${titleText==='Основное'?'Укажите текст и заголовок. Проект хранит настройки по умолчанию; получателей проверьте отдельно. Режим «Вручную» сохраняет материал без автоматического запуска. «По времени» использует указанную дату; «Очередь» — правила проекта. Сохранение не отправляет публикацию.':titleText==='Медиа'?'Выберите изображения или видео. После загрузки проверьте порядок, формат и варианты для каждой площадки. Несовместимые файлы не проходят проверку готовности.':titleText==='Площадки'?'Каждый канал, группа или чат — отдельный получатель. Выбор нескольких подключений одной сети означает несколько отправок. Отключённые подключения недоступны для выбора.':'Основная кнопка «Создать публикацию» позволяет заранее добавить медиа и выбрать получателей. Этот расширенный редактор сохраняет первый черновик перед загрузкой файлов.'}</div></details></div></div>`;}
function syncPostEditorScheduleField(form){const mode=form.querySelector('select[name="scheduleMode"]');const input=form.querySelector('input[name="scheduledAt"]');const label=input?.closest('label');if(!mode||!label)return;const sync=()=>label.classList.toggle('hidden',mode.value!=='AT');mode.addEventListener('change',sync);sync();}

const REUSABLE_BLOCK_TYPES=['SNIPPET','CTA','SIGNATURE','HASHTAG_SET'];
const REUSABLE_BLOCK_LABELS={SNIPPET:'Фрагменты',CTA:'CTA',SIGNATURE:'Подписи',HASHTAG_SET:'Хэштеги'};
function reusableBlockPickerHtml(){return `<div class="full"><div class="row-actions"><button id="toggle-reusable-blocks" class="secondary" type="button">Вставить заготовку</button></div><div id="reusable-block-picker" class="card hidden" style="margin-top:8px"><label class="full">Заготовка<select id="reusable-block-select"></select></label><div class="row-actions" style="margin-top:8px"><button id="apply-reusable-block" class="primary" type="button">Вставить</button></div></div></div>`;}
function renderReusableBlockSelect(form,blocks){
  const projectId=String(form.querySelector('select[name="projectId"]')?.value||'');
  const select=form.querySelector('#reusable-block-select');
  const apply=form.querySelector('#apply-reusable-block');
  const groups=[];
  for(const type of REUSABLE_BLOCK_TYPES){
    const rows=blocks.filter((block)=>block.templateType===type&&block.projectId===projectId);
    if(!rows.length)continue;
    groups.push(`<optgroup label="${esc(REUSABLE_BLOCK_LABELS[type])}">${rows.map((block)=>`<option value="${esc(block.id)}">${esc(block.name)}</option>`).join('')}</optgroup>`);
  }
  select.innerHTML=groups.join('')||'<option value="">Нет заготовок для этого проекта</option>';
  select.disabled=!groups.length;
  apply.disabled=!groups.length;
}
function sameStringSet(left,right){
  const a=[...new Set(left)].sort();
  const b=[...new Set(right)].sort();
  return a.length===b.length&&a.every((value,index)=>value===b[index]);
}
function exactToLocalInput(value){
  if(!value)return '';
  const date=new Date(value);
  if(Number.isNaN(date.getTime()))return '';
  const pad=(part)=>String(part).padStart(2,'0');
  return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function postEditor(postId,options={}){
  if(!postId)return openQuickComposer(options);
  const post=postId?await api(`/api/posts/${postId}`):null;
  const prefill=!post&&options&&typeof options==='object'?options:{};
  const initialScheduleMode=post?.schedule_mode||prefill.scheduleMode||'MANUAL';
  const initialExactScheduledAt=!post&&typeof prefill.scheduledAt==='string'?prefill.scheduledAt:'';
  const initialScheduledLocal=initialExactScheduledAt?exactToLocalInput(initialExactScheduledAt):'';
  const [accounts,templateLibrary]=await Promise.all([
    post?api('/api/accounts'):Promise.resolve([]),
    api('/api/templates')
  ]);
  const reusableBlocks=templateLibrary.filter((template)=>REUSABLE_BLOCK_TYPES.includes(template.templateType));
  const selectedAccountIds=new Set((post?.targets||[]).filter((target)=>Boolean(target.enabled)).map((target)=>target.account_id));
  const initialTargetAccountIds=[...selectedAccountIds];
  const m=modal(`<h2>${post?'Публикация':'Новая публикация'}</h2><form id="post-form" class="form-grid ui-post-form" data-post-id="${esc(post?.id||'')}" data-content-version="${post?.content_version||''}">${editorSectionHtml('Основное','Проект, режим публикации, заголовок и текст.','1')}<label>Проект<select name="projectId">${projects.map(p=>`<option value="${p.id}" ${post?.project_id===p.id?'selected':''}>${esc(p.name)}</option>`).join('')}</select></label><label>Когда публиковать<select name="scheduleMode"><option value="MANUAL" ${initialScheduleMode==='MANUAL'?'selected':''}>${esc(scheduleModeLabel('MANUAL'))}</option><option value="QUEUE" ${initialScheduleMode==='QUEUE'?'selected':''}>${esc(scheduleModeLabel('QUEUE'))}</option><option value="AT" ${initialScheduleMode==='AT'?'selected':''}>${esc(scheduleModeLabel('AT'))}</option></select></label><label>Формат<select name="postFormat" ${post && post.publication_kind !== 'FEED' ? 'disabled' : ''}><option value="MEDIA" ${post?.content_format !== 'TEXT_ONLY' ? 'selected' : ''}>С медиа</option><option value="TEXT_ONLY" ${post?.content_format === 'TEXT_ONLY' ? 'selected' : ''}>Только текст</option></select></label><label class="full">Заголовок<input name="title" value="${esc(post?.title||'')}" required></label><div class="full rich-text-field"><span class="rich-text-label">Текст</span><div data-rich-text-editor></div><textarea name="body" class="rich-text-plain-fallback" hidden aria-hidden="true"></textarea></div>${reusableBlockPickerHtml()}<label class="full${initialScheduleMode==='AT'?'':' hidden'}" data-scheduled-field>Дата и время публикации<input name="scheduledAt" type="datetime-local" value="${esc(initialScheduledLocal)}"></label>${post?editorSectionHtml('Медиа','Добавьте изображения или видео и проверьте порядок файлов.','2'):editorSectionHtml('После сохранения','Сначала сохраните черновик — затем появятся загрузка медиа и выбор площадок.','2')}<div class="full"><strong>Медиа</strong><div class="media-list">${(post?.media||[]).map(x=>`<span><img src="/public-media/${x.relative_path}"><button type="button" class="secondary danger delete-media" data-id="${x.id}">Удалить</button></span>`).join('')}</div>${post?'<input id="media-file" type="file" accept="image/*">':'<div class="muted small">Сохраните черновик. После этого можно загрузить медиа и выбрать площадки.</div>'}</div>${post?`${editorSectionHtml('Площадки','Выберите подключения, куда должна уйти публикация.','3')}<div class="full"><strong>Куда публиковать</strong><div class="target-picker">${accounts.map(a=>`<label class="target-check"><input type="checkbox" name="accountId" value="${a.id}" ${selectedAccountIds.has(a.id)?'checked':''} ${a.enabled?'':'disabled'}> ${esc(platformLabel(a.platform))} · ${esc(a.name)}${vkDestinationSuffix(a)}${a.enabled?'':' · отключено'}</label>`).join('')||'<span class="muted">Сначала подключите соцсеть</span>'}</div></div>`:''}<div class="full row-actions"><button class="primary" type="submit">Сохранить</button>${post?'<button type="button" id="mark-ready" class="secondary">Готов к публикации</button><button type="button" id="publish-now" class="secondary">Опубликовать сейчас</button>':''}<button type="button" id="close-modal" class="secondary">Закрыть</button></div></form><div id="post-error" class="error"></div>${post?`<details class="post-delivery-details"><summary>Состояние отправки по площадкам</summary>${targetsHtml(post.targets)}</details>`:''}`);
  m.querySelector('.modal-card')?.classList.add('publication-editor');
  const heading=m.querySelector('.modal-card > h2');
  const topClose=document.createElement('button');topClose.type='button';topClose.className='publication-editor-close';topClose.setAttribute('aria-label','Закрыть публикацию');topClose.textContent='×';heading?.after(topClose);topClose.onclick=()=>{if(m.querySelector('#post-form')?.dataset.mediaBusy!=='1')m.remove();};
  m.querySelector('#close-modal').onclick=()=>{if(m.querySelector('#post-form')?.dataset.mediaBusy!=='1')m.remove();};
  const form=m.querySelector('#post-form');
  m.addEventListener('click',event=>{if(event.target===m&&form.dataset.mediaBusy==='1'){event.preventDefault();event.stopImmediatePropagation();}},true);
  m.addEventListener('toggle',event=>{
   const details=event.target;
   if(!(details instanceof HTMLDetailsElement)||!details.classList.contains('editor-help')||!details.open)return;
   const content=details.querySelector(':scope > div');if(!content||content.querySelector('.editor-help-dismiss'))return;
   const close=document.createElement('button');close.type='button';close.className='editor-help-dismiss';close.textContent='×';close.setAttribute('aria-label','Закрыть подсказку');
   close.onclick=()=>{details.open=false;};content.prepend(close);
  },true);

  m.querySelector('.modal-card')?.classList.add('publication-has-media');
  const layout=document.createElement('div');layout.className='publication-edit-layout';form.before(layout);
  const host=document.createElement('div');host.className='editor-media-host';layout.append(host,form);
  layout.dataset.pane='preview';
  const panes=document.createElement('div');panes.className='publication-pane-switch';
  panes.innerHTML='<button type="button" data-pane="edit" aria-pressed="false">Редактировать</button><button type="button" data-pane="preview" aria-pressed="true">Предпросмотр</button>';
  layout.before(panes);
  panes.querySelectorAll('button').forEach(button=>button.onclick=()=>{
   layout.dataset.pane=button.dataset.pane;
   panes.querySelectorAll('button').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
  });
  // Both entry points use the same authoring layout and mobile panes.
  const textField=form.querySelector('.rich-text-field');
  const mediaBlock=form.querySelector('.media-list')?.parentElement;
  const targetBlock=form.querySelector('.target-picker')?.parentElement;
  const actionBar=form.querySelector('.row-actions.full');
  const optionsBlock=document.createElement('details');optionsBlock.className='qc-advanced composer-options full';
  optionsBlock.innerHTML='<summary>Дополнительно: проект и расписание</summary><div class="composer-option-fields"></div>';
  const optionFields=optionsBlock.querySelector('div');
  for(const child of [...form.children]){
    if(child===textField||child===mediaBlock||child===targetBlock||child===actionBar)continue;
    if(child.classList.contains('ui-editor-section-title')){
      const guide=child.querySelector('.editor-help');
      if(guide&&child.querySelector('strong')?.textContent==='Основное')textField?.prepend(guide);
      child.remove();continue;
    }
    optionFields.append(child);
  }
  if(textField){textField.classList.add('composer-text');const label=textField.querySelector('.rich-text-label');label.textContent='Текст публикации';const guide=textField.querySelector(':scope > .editor-help');if(guide)label.append(guide);form.append(textField);}
  if(mediaBlock){mediaBlock.classList.add('composer-media');mediaBlock.querySelector(':scope > strong')?.remove();mountMediaGuide(mediaBlock);form.append(mediaBlock);}
  if(targetBlock){targetBlock.classList.add('composer-targets');targetBlock.querySelector(':scope > strong').textContent='Куда опубликовать';form.append(targetBlock);}
  form.append(optionsBlock);
  if(actionBar)form.append(actionBar);
  mountComposerLayout({root:m,panel:m.querySelector('.modal-card'),heading,close:topClose,
    editor:form,preview:host,layout,footer:actionBar});
  const preview=mountSocialPreview(host);
  let savedPreviews=[],previewTimer=null,previewRequest=0;
  const refreshPreview=()=>{
   const body=form.querySelector('textarea[name="body"]')?.value||'';
   const doc=form.querySelector('[data-rich-text-editor]')?.richTextEditor?.getDocument?.()||post?.bodyRich;
   const selected=[...form.querySelectorAll('input[name="accountId"]:checked')].map(input=>input.value);
   const rows=accounts.filter(account=>selected.includes(account.id)).map(account=>{
    const saved=savedPreviews.find(row=>row.accountId===account.id);
    const target=post?.targets?.find(row=>row.account_id===account.id);
    const ownEditor=[...form.querySelectorAll('.platform-editor-card')].find(card=>card.dataset.accountId===account.id)?.richTextEditor;
    const ownDocument=ownEditor?.getDocument?.();
    const ownText=ownEditor?.getPlainText?.();
    const hasOwn=saved?['platform_override','legacy_override','legacy_rendition_plain'].includes(saved.textSource):Boolean(target?.textRich||target?.textPlain||target?.override_text);
    const localBase=!hasOwn&&body!==String(post?.body||'');
    const localOwn=hasOwn&&ownText!=null&&ownText!==saved?.text;
    const local=localBase||localOwn||!saved;
    return {...saved,accountId:account.id,accountName:account.name,platform:account.platform,
     publicationKind:post?.publication_kind||'FEED',
     text:hasOwn?(ownText??target.textPlain??target.override_text??body):body,
     resolvedRichText:hasOwn?(ownDocument||target.textRich||saved?.resolvedRichText):doc,
     ...(local?{compilation:null,localDraft:true,issues:[]}:{}),
     media:saved?.media||previewMedia(post)};
   });
   if(!rows.length)rows.push({accountId:'unselected',accountName:'Материал · получатели не выбраны',platform:'material',text:body,resolvedRichText:doc,localDraft:true,media:previewMedia(post)});
   preview.update(rows);
  };
  const reloadPreview=async()=>{
   if(!post)return refreshPreview();
   const token=++previewRequest;
   try{
    const payload=await api('/api/posts/'+encodeURIComponent(post.id)+'/platform-previews');
    if(!m.isConnected||token!==previewRequest)return;
    savedPreviews=payload.previews||[];refreshPreview();
   }catch{if(m.isConnected)refreshPreview();}
  };
  const queuePreview=()=>{clearTimeout(previewTimer);previewTimer=setTimeout(refreshPreview,120);};
  form.addEventListener('input',queuePreview);form.addEventListener('change',queuePreview);
  form.addEventListener('publikator:media-order-changed',()=>reloadPreview());
  const versionObserver=new MutationObserver(()=>reloadPreview());versionObserver.observe(form,{attributes:true,attributeFilter:['data-content-version']});
  const removal=new MutationObserver(()=>{if(!m.isConnected){preview.dispose();clearTimeout(previewTimer);versionObserver.disconnect();removal.disconnect();}});removal.observe(document.body,{childList:true});
  queueMicrotask(()=>{refreshPreview();reloadPreview();});
  form.dataset.exactScheduledAt=initialExactScheduledAt;
  const scheduledInput=form.querySelector('input[name="scheduledAt"]');
  scheduledInput?.addEventListener('input',()=>{form.dataset.exactScheduledAt='';});
  const bodyFallback=form.querySelector('textarea[name="body"]');
  const initialRichDocument=options.draftState?.bodyRich||post?.bodyRich || plainTextToRichDocument(post?.body || '');
  const richEditor=mountRichTextEditor(form.querySelector('[data-rich-text-editor]'),{
    document:initialRichDocument,
    onChange:(documentValue,plain)=>{
      bodyFallback.value=plain;
      bodyFallback.dispatchEvent(new Event('input',{bubbles:true}));
    }
  });
  if (post && mediaBlock && post.publication_kind === 'FEED') {
    const locked=()=>!form.isConnected || form.dataset.mediaBusy==='1' || richEditor.surface.contentEditable==='false';
    const getText=()=>richEditor.getPlainText();
    mountComposerAi({
      host:form.querySelector('[data-rich-text-editor]'), request:api, locked, getText,
      append(value) {
        const before=richEditor.getDocument();
        const extra=plainTextToRichDocument(value);
        richEditor.setDocument(getText().trim()?{...before,content:[...before.content,...extra.content]}:extra);
        richEditor.focus();
      }
    });
    mountCover({host:mediaBlock,getText,locked,edit:true,add(file){
      if(!form.uploadPublicationFiles || form.querySelector('#media-file')?.disabled) return false;
      return form.uploadPublicationFiles([file]);
    }});
  }
  const projectSelect=form.querySelector('select[name="projectId"]');
  const blockPicker=form.querySelector('#reusable-block-picker');
  const refreshReusableBlocks=()=>renderReusableBlockSelect(form,reusableBlocks);
  projectSelect.addEventListener('change',refreshReusableBlocks);
  refreshReusableBlocks();
  form.querySelector('#toggle-reusable-blocks').onclick=()=>blockPicker.classList.toggle('hidden');
  form.querySelector('#apply-reusable-block').onclick=()=>{
    const blockId=String(form.querySelector('#reusable-block-select').value||'');
    const block=reusableBlocks.find((item)=>item.id===blockId&&item.projectId===String(projectSelect.value));
    if(!block)return;
    richEditor.insertDocument(block.bodyRich);
    blockPicker.classList.add('hidden');
    richEditor.focus();
  };
  if(options.draftState){
   for(const [name,value] of Object.entries(options.draftState.fields||{})){const input=form.elements.namedItem(name);if(input)input.value=value;}
   for(const input of form.querySelectorAll('input[name="accountId"]'))input.checked=options.draftState.accounts.includes(input.value);
   form.dataset.exactScheduledAt=options.draftState.exactScheduledAt||'';
  }
  syncPostEditorScheduleField(form);
  const saveDraft=async()=>{
    const f=new FormData(form);
    const scheduleMode=String(f.get('scheduleMode')||'MANUAL');
    const payload={projectId:f.get('projectId'),title:f.get('title'),body:f.get('body'),bodyRich:richEditor.getDocument(),scheduleMode,contentFormat:String(f.get('postFormat')||'MEDIA')};
    if(scheduleMode==='AT'){
      const exactScheduledAt=String(form.dataset.exactScheduledAt||'');
      if(exactScheduledAt)payload.scheduledAt=exactScheduledAt;
      else payload.scheduledAtLocal=f.get('scheduledAt')||null;
    }
    if(post) payload.scheduleTimezone=post.schedule_timezone||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
    if(post?.schedule_mode==='QUEUE'&&payload.scheduleMode==='AT')payload.confirmQueueToAt=window.confirm('Преобразовать публикацию из очереди в точное время?');
    if(post){
      payload.expectedContentVersion=editorVersion(form);
      const patched=await scheduleApi(`/api/posts/${post.id}`,'PATCH',payload);
      setEditorVersion(form,patched.contentVersion);
      post.content_version=patched.contentVersion;
      const accountIds=[...form.querySelectorAll('input[name="accountId"]:checked')].map(x=>x.value);
      if(!sameStringSet(accountIds,initialTargetAccountIds)){
        const targeted=await api(`/api/posts/${post.id}/targets`,{method:'PUT',body:JSON.stringify({accountIds,expectedContentVersion:editorVersion(form)})});
        setEditorVersion(form,targeted.contentVersion);
        post.content_version=targeted.contentVersion;
      }
      return post.id;
    }
    const created=await scheduleApi('/api/posts','POST',payload);
    return created.id;
  };
  form.onsubmit=async e=>{e.preventDefault();try{const savedId=await saveDraft();m.remove();if(typeof options.afterSave==='function')await options.afterSave(savedId);else await posts();}catch(err){m.querySelector('#post-error').textContent=err.message;}};
  if(post){
    m.querySelector('#media-file').onchange=async e=>{try{const file=e.target.files[0];if(!file)return;const data=new FormData();data.set('file',file);const uploaded=await api(`/api/posts/${post.id}/media`,{method:'POST',body:data,headers:{'x-content-version':String(editorVersion(form))}});setEditorVersion(form,uploaded.contentVersion);post.content_version=uploaded.contentVersion;m.remove();await postEditor(post.id);}catch(err){m.querySelector('#post-error').textContent=err.message;}};
    m.querySelector('#mark-ready').onclick=async()=>{try{await saveDraft();const ready=await api(`/api/posts/${post.id}/ready`,{method:'POST',body:JSON.stringify({expectedContentVersion:editorVersion(form)})});setEditorVersion(form,ready.contentVersion);post.content_version=ready.contentVersion;m.remove();await posts();}catch(err){m.querySelector('#post-error').textContent=err.message;}};
    m.querySelector('#publish-now').onclick=async()=>{try{m.querySelector('#post-error').textContent='Публикация…';await saveDraft();const ready=await api(`/api/posts/${post.id}/ready`,{method:'POST',body:JSON.stringify({expectedContentVersion:editorVersion(form)})});setEditorVersion(form,ready.contentVersion);post.content_version=ready.contentVersion;await api(`/api/posts/${post.id}/publish-now`,{method:'POST'});m.remove();await posts();}catch(err){m.querySelector('#post-error').textContent=err.message;}};
    m.querySelectorAll('.delete-media').forEach(b=>b.onclick=async()=>{try{const deleted=await api(`/api/media/${b.dataset.id}`,{method:'DELETE',headers:{'x-content-version':String(editorVersion(form))}});setEditorVersion(form,deleted.contentVersion);post.content_version=deleted.contentVersion;m.remove();await postEditor(post.id);}catch(err){m.querySelector('#post-error').textContent=err.message;}});
    m.querySelectorAll('.retry-target').forEach(b=>b.onclick=async()=>{try{await api(`/api/targets/${b.dataset.id}/retry`,{method:'POST'});m.remove();await postEditor(post.id);}catch(err){m.querySelector('#post-error').textContent=err.message;}});
  }
}
window.publikatorReopenEditor=async(postId)=>{
 const form=document.querySelector('#post-form');
 if(!form||form.dataset.postId!==postId)return;
 const draftState=form?{
  fields:Object.fromEntries(['projectId','title','scheduleMode','postFormat','scheduledAt'].map(name=>[name,form.elements.namedItem(name)?.value||''])),
  accounts:[...form.querySelectorAll('input[name="accountId"]:checked')].map(input=>input.value),
  bodyRich:form.querySelector('[data-rich-text-editor]')?.richTextEditor?.getDocument?.(),
  exactScheduledAt:form.dataset.exactScheduledAt
 }:null;
 form?.closest('.modal')?.remove();
 await postEditor(postId,{draftState});
};
window.publikatorPostEditor=postEditor;
function vkDestinationSuffix(account){if(account?.platform!=='vk')return'';if(account.destination_kind==='PERSONAL')return' · личная страница';if(account.destination_kind==='COMMUNITY')return' · сообщество';return'';}
function targetsHtml(targets=[]){return `<h3>Площадки</h3><table class="table"><thead><tr><th>Площадка</th><th>Статус</th><th>Попытки</th><th>Ошибка</th><th></th></tr></thead><tbody>${targets.map(t=>`<tr><td>${esc(t.platform)} / ${esc(t.account_name)}${vkDestinationSuffix(t)}</td><td>${badge(t.state)}</td><td>${t.attempts}</td><td class="small error">${esc(t.last_error||'')}</td><td>${['FAILED','RETRY','RECOVERY_NEEDED'].includes(t.state)?`<button class="secondary retry-target" data-id="${t.id}">Повторить</button>`:''}</td></tr>`).join('')||'<tr><td colspan="5">Цели появятся после READY</td></tr>'}</tbody></table>`;}
async function projectsPage(){
  await loadProjects();
  const accounts=await api('/api/accounts');
  const accountsById=new Map(accounts.map((account)=>[account.id,account]));
  const targetsCell=(project)=>{
    const items=(project.defaultTargetAccountIds||[]).map((accountId)=>accountsById.get(accountId)).filter(Boolean);
    return items.length?items.map((account)=>`<div>${esc(platformLabel(account.platform))} / ${esc(account.name)}${vkDestinationSuffix(account)}</div>`).join(''):'<span class="muted">Не выбраны</span>';
  };
  view.innerHTML=`<div class="toolbar"><div class="muted">Проекты разделяют независимые контентные очереди.</div><button id="new-project" class="primary">+ Проект</button></div><table class="table"><thead><tr><th>Название</th><th>Slug</th><th>Часовой пояс</th><th>Площадки по умолчанию</th><th>Действие</th></tr></thead><tbody>${projects.map(p=>`<tr><td><strong>${esc(p.name)}</strong></td><td>${esc(p.slug)}</td><td>${esc(p.default_timezone||'UTC')}</td><td class="small">${targetsCell(p)}</td><td><button class="secondary project-settings" data-id="${p.id}">Настроить</button></td></tr>`).join('')||'<tr><td colspan="5">Проектов пока нет</td></tr>'}</tbody></table>`;
  document.querySelector('#new-project').onclick=()=>projectEditor();
  document.querySelectorAll('.project-settings').forEach((button)=>button.onclick=()=>projectSettings(button.dataset.id,accounts));
}
function projectEditor(){const m=modal(`<h2>Новый проект</h2><form id="project-form" class="form-grid"><label class="full">Название<input name="name" required placeholder="ASSA Lab"></label><label class="full">Slug<input name="slug" required placeholder="assa-lab"></label><div class="full row-actions"><button class="primary">Создать</button><button type="button" id="close-modal" class="secondary">Закрыть</button></div></form><div id="project-error" class="error"></div>`);m.querySelector('#close-modal').onclick=()=>m.remove();m.querySelector('#project-form').onsubmit=async e=>{e.preventDefault();try{const f=new FormData(e.target);await api('/api/projects',{method:'POST',body:JSON.stringify({name:f.get('name'),slug:f.get('slug')})});await loadProjects();m.remove();await projectsPage();}catch(err){m.querySelector('#project-error').textContent=err.message;}};}
async function projectSettings(projectId,knownAccounts){
  await loadProjects();
  const project=projects.find((item)=>item.id===projectId);
  if(!project)throw new Error('Проект не найден');
  const accounts=knownAccounts||await api('/api/accounts');
  const selected=new Set(project.defaultTargetAccountIds||[]);
  const m=modal(`<h2>Настроить проект</h2><form id="project-settings-form" class="form-grid"><label class="full">Название<input name="name" required value="${esc(project.name)}"></label><label class="full">Timezone<input name="defaultTimezone" required value="${esc(project.default_timezone||'UTC')}" placeholder="Europe/Moscow"></label><div class="full"><div class="toolbar"><strong>Площадки по умолчанию</strong><button type="button" id="select-all-enabled" class="secondary">Выбрать все включённые</button></div><div class="target-picker">${accounts.map((account)=>`<label class="target-check"><input type="checkbox" name="defaultTargetAccountId" value="${account.id}" data-enabled="${account.enabled?1:0}" ${selected.has(account.id)?'checked':''}> ${esc(platformLabel(account.platform))} — ${esc(account.name)}${vkDestinationSuffix(account)}${account.enabled?'':' · отключено'}</label>`).join('')||'<span class="muted">Нет подключённых соцсетей</span>'}</div><div class="muted small" style="margin-top:8px">Можно оставить список пустым. Новые посты наследуют выбранные включённые площадки.</div></div><div class="full row-actions"><button class="primary" type="submit">Сохранить</button><button type="button" id="close-modal" class="secondary">Закрыть</button></div></form><div id="project-error" class="error"></div>`);
  m.querySelector('#close-modal').onclick=()=>m.remove();
  m.querySelector('#select-all-enabled').onclick=()=>{m.querySelectorAll('input[name="defaultTargetAccountId"]').forEach((input)=>{input.checked=input.dataset.enabled==='1';});};
  m.querySelector('#project-settings-form').onsubmit=async(e)=>{
    e.preventDefault();
    try{
      const f=new FormData(e.target);
      const defaultTargetAccountIds=[...m.querySelectorAll('input[name="defaultTargetAccountId"]:checked')].map((input)=>input.value);
      await api(`/api/projects/${project.id}`,{method:'PATCH',body:JSON.stringify({name:f.get('name'),defaultTimezone:f.get('defaultTimezone'),defaultTargetAccountIds})});
      await projectsPage();
      m.remove();
    }catch(err){m.querySelector('#project-error').textContent=err.message;}
  };
}
async function accounts(){
  const rows=await api('/api/accounts'); view.innerHTML=`<div class="toolbar"><div class="muted">Подключение проверяется официальным API до первой публикации. Секреты хранятся зашифрованно.</div><button id="new-account" class="primary">+ Подключить</button></div><table class="table"><thead><tr><th>Площадка</th><th>Название</th><th>Состояние</th><th></th></tr></thead><tbody>${rows.map(a=>`<tr><td>${esc(a.platform)}${vkDestinationSuffix(a)}</td><td>${esc(a.name)}</td><td>${a.verification_status==='PENDING'?'<span class="badge">Ключ сохранён · проверка не завершена</span>':a.credential_only?'<span class="badge">Ключ сохранён · публикация с фото недоступна</span>':a.enabled?'<span class="badge PUBLISHED">Включено</span>':'<span class="badge">Отключено</span>'}</td><td class="row-actions"><button class="secondary test-account" data-id="${a.id}">Проверить</button>${a.verification_status==='PENDING'?`<button class="secondary activate-account" data-id="${a.id}">Завершить проверку</button>`:''}${a.credential_only?'':`<button class="secondary toggle-account" data-id="${a.id}" data-enabled="${a.enabled?1:0}">${a.enabled?'Отключить':'Включить'}</button>`}</td></tr>`).join('')||'<tr><td colspan="4">Нет подключений</td></tr>'}</tbody></table><div id="accounts-result" class="card muted" style="margin-top:12px">Проверка подключения ничего не публикует.</div>`;
  document.querySelector('#new-account').onclick=()=>accountEditor();
  document.querySelectorAll('.test-account').forEach(b=>b.onclick=async()=>{const out=document.querySelector('#accounts-result');out.textContent='Проверка…';try{const result=await api(`/api/accounts/${b.dataset.id}/test`,{method:'POST'});out.textContent=result.details?.verificationStatus==='PENDING'?`✓ Ключ действителен: ${result.identity}. Для завершения нажмите «Завершить проверку».`:result.details?.credentialOnly?`✓ Ключ сообщества действителен: ${result.identity}. Публикация с фото недоступна.`:`✓ ${result.platform}: ${result.identity} → ${result.destination}`;}catch(err){out.classList.add('error');out.textContent=err.message;}});
  document.querySelectorAll('.activate-account').forEach(b=>b.onclick=async()=>{const out=document.querySelector('#accounts-result');out.textContent='Проверка VK…';try{const result=await api(`/api/accounts/${b.dataset.id}/activate`,{method:'POST'});await accounts();document.querySelector('#accounts-result').textContent=result.authKind==='USER'?'Подключение VK проверено и включено.':'Ключ сообщества проверен и сохранён. Публикация с фото выключена.';}catch(err){out.classList.add('error');out.textContent=`${err.message}. Ключ остаётся сохранённым.`;}});
  document.querySelectorAll('.toggle-account').forEach(b=>b.onclick=async()=>{await api(`/api/accounts/${b.dataset.id}`,{method:'PATCH',body:JSON.stringify({enabled:b.dataset.enabled!=='1'})});await accounts();});
}
function accountEditor(){
  const m=modal(`<h2>Подключить соцсеть</h2><form id="account-form" class="form-grid"><label>Площадка<select name="platform"><option value="telegram">Telegram</option><option value="vk">VK</option><option value="max">MAX</option><option value="instagram">Instagram</option></select></label><label>Название подключения<input name="name" required placeholder="ASSA Lab"></label><div id="credential-fields" class="full form-grid"></div><div class="full muted small">При сохранении Publikator сначала проверит токен, назначение и доступные права через официальный API. Тест ничего не публикует.</div><div class="full row-actions"><button class="primary" type="submit">Проверить и сохранить</button><button type="button" id="test-account-new" class="secondary">Только проверить</button><button type="button" id="save-vk-key" class="secondary hidden">Сохранить ключ VK без проверки</button><button type="button" id="close-modal" class="secondary">Закрыть</button></div></form><div id="account-error" class="error"></div><div id="account-ok" class="muted"></div>`);
  const form=m.querySelector('#account-form');const platform=form.querySelector('[name="platform"]');const fields=m.querySelector('#credential-fields');let syncVkFields=()=>undefined;const renderFields=()=>{
    fields.innerHTML=socialCredentialFields(platform.value);
    syncVkFields=syncVkDestinationFields(form);
    form.querySelector('[name="name"]').required=platform.value!=='vk';
    m.querySelector('#save-vk-key').classList.toggle('hidden',platform.value!=='vk');
    const oauth=fields.querySelector('#operator-vk-oauth');
    if(oauth){
      const feedback=document.createElement('div');
      feedback.className='operator-result hidden';
      feedback.setAttribute('role','status');
      feedback.setAttribute('aria-live','polite');
      feedback.id='vk-oauth-modal-feedback';
      oauth.insertAdjacentElement('afterend',feedback);
      oauth.onclick=async()=>{
        oauth.disabled=true;
        feedback.className='operator-result';
        feedback.setAttribute('role','status');
        feedback.textContent='Открываю авторизацию VK…';
        try{
          const data=new FormData(form);
          const name=String(data.get('name')||'').trim();
          const destinationKind=String(data.get('destinationKind')||'PERSONAL');
          const groupId=String(data.get('groupId')||'').trim();
          if(!name) throw new Error('Укажите название подключения.');
          if(destinationKind==='COMMUNITY'&&!groupId) throw new Error('Укажите ID или ссылку сообщества.');
          const params=new URLSearchParams({name,destinationKind});
          if(destinationKind==='COMMUNITY') params.set('groupId',groupId);
          const started=await api(`/api/vk/oauth/start?${params}`);
          const url=typeof started?.authorizationUrl==='string'?new URL(started.authorizationUrl):null;
          if(!url||url.origin!=='https://oauth.vk.com'||url.pathname!=='/authorize') throw new Error('VK: сервер не предоставил правильную ссылку авторизации.');
          window.location.assign(url.href);
        }catch(err){
          const message=err instanceof Error?err.message:'';
          const safe=/^(VK OAuth не настроен:|VK OAuth настроен некорректно$|Укажите название подключения\.$|Укажите ID или ссылку сообщества\.$|VK: сервер не предоставил)/.test(message)
            ?message:'Не удалось открыть авторизацию VK. Проверьте настройки VK OAuth и доступность сервера.';
          feedback.className='operator-result error';
          feedback.setAttribute('role','alert');
          feedback.textContent=safe;
          feedback.scrollIntoView({block:'nearest'});
        }finally{oauth.disabled=false;}
      };
    }
  };renderFields();platform.onchange=renderFields;m.querySelector('#close-modal').onclick=()=>m.remove();
  const test=async()=>{
    const credentials=socialCredentialsFromForm(platform.value,form);
    if(platform.value==='vk'){
      const inspection=await api('/api/vk/token/inspect',{method:'POST',body:JSON.stringify({credentials})});
      const notice=vkCommunityTokenNotice(inspection);
      if(notice){
        form.querySelector('input[name="destinationKind"][value="COMMUNITY"]').checked=true;
        syncVkFields();
        const groupInput=form.querySelector('input[name="groupId"]');
        if(!groupInput.value&&inspection.groupId)groupInput.value=inspection.groupId;
        m.querySelector('#account-ok').textContent=inspection.groupId
          ? `✓ ${notice} Сообщество: ${inspection.groupName||inspection.groupId}. Можно сохранить ключ.`
          : `✓ ${notice} Укажите ID или ссылку сообщества и проверьте ещё раз.`;
        m.querySelector('#account-error').textContent='';
        return inspection.groupId?{communityKey:true,inspection}:null;
      }
    }
    const result=await api('/api/accounts/test',{method:'POST',body:JSON.stringify({platform:platform.value,credentials})});
    m.querySelector('#account-ok').textContent=`✓ ${result.identity} → ${result.destination}`;
    m.querySelector('#account-error').textContent='';
    return result;
  };
  m.querySelector('#test-account-new').onclick=async()=>{try{await test();}catch(err){m.querySelector('#account-error').textContent=err.message;}};
  m.querySelector('#save-vk-key').onclick=async()=>{try{const f=new FormData(form);const credentials=socialCredentialsFromForm('vk',form);if(!credentials.accessToken)throw new Error('Введите ключ VK.');const name=String(f.get('name')||'').trim()||`VK ${credentials.groupId||'ключ'}`;await api('/api/accounts',{method:'POST',body:JSON.stringify({platform:'vk',name,credentials:{...credentials,authKind:'PENDING'}})});m.remove();await accounts();}catch(err){m.querySelector('#account-error').textContent=err.message;}};
  form.onsubmit=async e=>{e.preventDefault();try{const result=await test();if(!result)return;const f=new FormData(form);const credentials=result.communityKey?verifiedVkCommunityKeyFromInspection(form,result.inspection):verifiedSocialCredentialsFromTest(platform.value,form,result);await api('/api/accounts',{method:'POST',body:JSON.stringify({platform:platform.value,name:f.get('name'),credentials})});m.remove();await accounts();}catch(err){m.querySelector('#account-error').textContent=err.message;}};
}
async function schedules(){const rows=await api('/api/schedules');view.innerHTML=`<div class="toolbar"><div class="muted">Слоты забирают следующий READY-пост с режимом QUEUE.</div><button id="new-slot" class="primary">+ Слот</button></div><table class="table"><thead><tr><th>Проект</th><th>День</th><th>Время</th><th>Timezone</th><th>Последний запуск</th><th></th></tr></thead><tbody>${rows.map(s=>`<tr><td>${esc(s.project_name)}</td><td>${s.weekday}</td><td>${esc(s.time_hhmm)}</td><td>${esc(s.timezone)}</td><td>${esc(s.last_fired_on||'—')}</td><td><button class="secondary danger delete-slot" data-id="${s.id}">Удалить</button></td></tr>`).join('')||'<tr><td colspan="6">Нет слотов</td></tr>'}</tbody></table>`;document.querySelector('#new-slot').onclick=()=>slotEditor();document.querySelectorAll('.delete-slot').forEach(b=>b.onclick=async()=>{await api(`/api/schedules/${b.dataset.id}`,{method:'DELETE'});await schedules();});}
function slotEditor(){const m=modal(`<h2>Новое время публикации</h2><form id="slot-form" class="form-grid"><label>Проект<select name="projectId">${projects.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label><label>День недели<select name="weekday"><option value="1">Пн</option><option value="2">Вт</option><option value="3">Ср</option><option value="4">Чт</option><option value="5">Пт</option><option value="6">Сб</option><option value="0">Вс</option></select></label><label>Время<input name="time" type="time" required value="18:00"></label><label>Часовой пояс<input name="timezone" value="Europe/Moscow"></label><div class="full row-actions"><button class="primary">Добавить</button><button type="button" id="close-modal" class="secondary">Закрыть</button></div></form><div id="slot-error" class="error"></div>`);m.querySelector('#close-modal').onclick=()=>m.remove();m.querySelector('#slot-form').onsubmit=async e=>{e.preventDefault();try{const f=new FormData(e.target);await api('/api/schedules',{method:'POST',body:JSON.stringify({projectId:f.get('projectId'),weekday:Number(f.get('weekday')),time:f.get('time'),timezone:f.get('timezone')})});m.remove();await schedules();}catch(err){m.querySelector('#slot-error').textContent=err.message;}};}
async function events(){const rows=await api('/api/events?limit=150');view.innerHTML=eventsTable(rows);}
async function backups(){const rows=await api('/api/backups');view.innerHTML=`<div class="toolbar"><div class="muted">SQLite backup создаётся штатным API базы.</div><button id="make-backup" class="primary">Создать копию</button></div><div class="card">${rows.map(x=>`<div>${esc(x)}</div>`).join('')||'Копий пока нет'}</div>`;document.querySelector('#make-backup').onclick=async()=>{await api('/api/backups',{method:'POST'});await backups();};}
bootstrap();
