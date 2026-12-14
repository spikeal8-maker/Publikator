import {installWorkspaceActions} from './workspace-actions.js';
const UI_ROUTE_META = {
  '/overview': { key: 'overview', group: 'Работа', title: 'Обзор', subtitle: 'Редакционная картина: что выходит сегодня, что готово и где требуется внимание.' },
  '/calendar': { key: 'calendar', group: 'Работа', title: 'Календарь', subtitle: 'Визуальное расписание публикаций по датам и времени.' },
  '/content': { key: 'content', group: 'Работа', title: 'Публикации', subtitle: 'Создание, редактирование и подготовка публикаций к отправке.' },
  '/library': { key: 'library', group: 'Работа', title: 'Библиотека', subtitle: 'Весь контент с поиском, фильтрами, статусами и визуальным просмотром.' },
  '/templates': { key: 'templates', group: 'Работа', title: 'Шаблоны', subtitle: 'Повторно используемые заготовки контента и оформления.' },
  '/projects': { key: 'projects', group: 'Работа', title: 'Проекты', subtitle: 'Разделение контента по брендам, продуктам и независимым очередям.' },
  '/socials': { key: 'socials', group: 'Работа', title: 'Соцсети', subtitle: 'Подключение площадок, проверка токенов и конкретных мест публикации.' },
  '/sources': { key: 'sources', group: 'Работа', title: 'Источники / Интеграции', subtitle: 'Массовый импорт и подключение внешних источников контента.' },
  '/schedule': { key: 'schedule', group: 'Работа', title: 'Расписание', subtitle: 'Правила автоматического выпуска готового контента по дням и времени.' },
  '/journal': { key: 'journal', group: 'Система', title: 'Журнал', subtitle: 'История действий, публикаций, ошибок и служебных событий.' },
  '/backups': { key: 'backups', group: 'Система', title: 'Резервные копии', subtitle: 'Создание и проверка резервных копий данных Publikator.' },
  '/diagnostics': { key: 'diagnostics', group: 'Система', title: 'Диагностика', subtitle: 'Состояние приложения, окружения и эксплуатационных проверок.' }
};

const UI_ICON = {
  overview: '<path d="M4 13h6V4H4v9Zm0 7h6v-4H4v4Zm10 0h6v-9h-6v9Zm0-16v4h6V4h-6Z"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  content: '<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 13h8M9 17h6"/>',
  library: '<rect x="3" y="4" width="7" height="7" rx="1"/><rect x="14" y="4" width="7" height="7" rx="1"/><rect x="3" y="15" width="7" height="6" rx="1"/><rect x="14" y="15" width="7" height="6" rx="1"/>',
  templates: '<path d="M5 3h11a3 3 0 0 1 3 3v15H8a3 3 0 0 1-3-3V3Z"/><path d="M8 7h7M8 11h7M8 15h5"/>',
  projects: '<path d="M3 7h7l2 2h9v11H3z"/><path d="M3 7V5h7l2 2"/>',
  socials: '<circle cx="7" cy="12" r="3"/><circle cx="17" cy="6" r="3"/><circle cx="17" cy="18" r="3"/><path d="m9.6 10.5 4.8-3M9.6 13.5l4.8 3"/>',
  sources: '<path d="M5 4h14v5H5zM5 15h14v5H5z"/><path d="M8 9v6M16 9v6"/>',
  schedule: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',
  journal: '<path d="M5 3h14v18H5z"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  backups: '<path d="M4 7a8 8 0 1 1 1 11"/><path d="M4 3v5h5"/><path d="M12 8v5l3 2"/>',
  diagnostics: '<path d="M4 19h16M6 16V8M12 16V4M18 16v-5"/>',
  assistant: '<path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-5 3v-3a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="M8 9h8M8 13h5"/>',
  account: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 7 0 0 1 16 0"/>',
  logout: '<path d="M10 5H5v14h5M14 8l4 4-4 4M18 12H9"/>'
};

const SEARCH_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>';
const MENU_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
const BRAND_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M7 5h8a4 4 0 0 1 0 8H7V5Z"/><path d="M7 13h7a3 3 0 0 1 0 6H7V13Z"/></svg>';

let uiEnhanceTimer = null;

function uiSvg(path) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

function uiCurrentMeta() {
  const path = window.location.pathname;
  return UI_ROUTE_META[path] || UI_ROUTE_META['/overview'];
}

function setWorkspaceMenu(open) {
  document.body.classList.toggle('ui-nav-open', open);
  const control = document.querySelector('.ui-mobile-menu');
  control?.setAttribute('aria-expanded', String(open));
  if (open) document.querySelector('#quick-compose-nav')?.focus();
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && document.body.classList.contains('ui-nav-open')) {
    setWorkspaceMenu(false);
    document.querySelector('.ui-mobile-menu')?.focus();
  }
});
window.matchMedia('(max-width: 820px)').addEventListener('change', () => setWorkspaceMenu(false));

function uiDecorateBrand() {
  const brand = document.querySelector('.brand');
  if (!brand || brand.dataset.uiV5 === '1') return;
  brand.dataset.uiV5 = '1';
  brand.innerHTML = `<span class="ui-brand-mark">${BRAND_SVG}</span><span class="ui-brand-copy"><strong>Publikator</strong><span>Контент-центр</span></span>`;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'workspace-collapse';
  toggle.setAttribute('aria-controls', 'workspace-nav');
  toggle.innerHTML = uiSvg('<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>');
  const setCompact = (compact) => {
    document.documentElement.classList.toggle('workspace-compact', compact);
    toggle.title = compact ? 'Развернуть меню' : 'Свернуть меню';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-expanded', String(!compact));
  };
  setCompact(false);
  try { setCompact(localStorage.getItem('publikator.nav.compact') === '1'); } catch {}
  toggle.onclick = () => {
    const next = !document.documentElement.classList.contains('workspace-compact');
    setCompact(next);
    try { localStorage.setItem('publikator.nav.compact', next ? '1' : '0'); } catch {}
  };
  brand.append(toggle);
}

function uiDecorateNav() {
  document.querySelectorAll('.nav').forEach((button) => {
    if (button.dataset.uiV5 === '1') return;
    button.dataset.uiV5 = '1';
    const label = button.textContent.trim();
    const meta = button.dataset.route ? UI_ROUTE_META[button.dataset.route] : null;
    const key = meta?.key || ({ 'assistant-nav': 'assistant', 'account-nav': 'account', logout: 'logout' })[button.id] || 'overview';
    button.innerHTML = `<span class="nav-icon">${uiSvg(UI_ICON[key] || UI_ICON.overview)}</span><span class="nav-label">${label}</span>`;
    button.title = meta ? label+' · '+meta.subtitle : label;
  });
}

function uiEnsureHeader() {
  const header = document.querySelector('main > header');
  const heading = document.querySelector('#page-title');
  if (!header || !heading) return;
  let copy = header.querySelector('.ui-header-copy');
  if (!copy) {
    copy = document.createElement('div');
    copy.className = 'ui-header-copy';
    const kicker = document.createElement('div');
    kicker.className = 'ui-header-kicker';
    const subtitle = document.createElement('div');
    subtitle.className = 'ui-page-subtitle';
    copy.append(kicker, heading, subtitle);
    header.insertBefore(copy, header.firstChild);
  }
  if (!header.querySelector('.ui-mobile-menu')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-mobile-menu';
    button.setAttribute('aria-label', 'Открыть меню');
    button.innerHTML = MENU_SVG;
    button.setAttribute('aria-controls', 'workspace-nav');
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => setWorkspaceMenu(!document.body.classList.contains('ui-nav-open')));
    header.insertBefore(button, copy);
    const quick = document.createElement('button');
    quick.type = 'button';
    quick.className = 'workspace-add';
    quick.setAttribute('aria-label', 'Открыть редактор публикации');
    quick.textContent = '+';
    quick.onclick = () => document.querySelector('#quick-compose-nav').click();
    header.append(quick);
    installWorkspaceActions(header,quick);
  }
}

function uiUpdateHeader() {
  uiEnsureHeader();
  const meta = uiCurrentMeta();
  document.documentElement.dataset.page = meta.key;
  const heading=document.querySelector('#page-title');
  let overviewDate=document.querySelector('.ui-overview-date');
  if(!overviewDate&&heading){
    overviewDate=document.createElement('span'); overviewDate.className='ui-overview-date';
    heading.insertAdjacentElement('afterend',overviewDate);
  }
  if(overviewDate){
    const text=new Date().toLocaleDateString('ru-RU',{day:'numeric',month:'long'});
    if(overviewDate.textContent!==text)overviewDate.textContent=text;
    overviewDate.hidden=meta.key!=='overview';
  }
  const kicker = document.querySelector('.ui-header-kicker');
  const subtitle = document.querySelector('.ui-page-subtitle');
  if (kicker) kicker.textContent = meta.group;
  if (subtitle) subtitle.textContent = meta.subtitle;
  document.querySelectorAll('.nav[data-route]').forEach((button) => button.setAttribute('aria-current', button.dataset.route === window.location.pathname ? 'page' : 'false'));
}

function uiWrapTables(root = document) {
  root.querySelectorAll('table.table').forEach((table) => {
    if (table.closest('.table-scroll, .library-table-wrap, .operator-preview-table')) return;
    const wrap = document.createElement('div');
    wrap.className = 'table-scroll';
    table.parentNode?.insertBefore(wrap, table);
    wrap.append(table);
  });
}

function uiDecorateSocialCards(root = document) {
  root.querySelectorAll('.operator-platform-card').forEach((card) => {
    const trigger = card.querySelector('[data-platform]');
    if (trigger?.dataset.platform) card.dataset.platform = trigger.dataset.platform;
  });
}

function uiToolbarCopy(toolbar, title, note) {
  if (!toolbar) return;
  const existing = [...toolbar.children].find((node) => node.classList?.contains('muted') || node.classList?.contains('ui-toolbar-copy'));
  if (!existing) return;
  existing.className = 'ui-toolbar-copy';
  existing.innerHTML = `<strong>${title}</strong><span>${note}</span>`;
}

function uiContentFilters() {
  const table = document.querySelector('#view table.table');
  const toolbar = document.querySelector('#view .toolbar');
  if (!table || !toolbar || document.querySelector('#ui-content-filter')) return;

  const filter = document.createElement('div');
  filter.id = 'ui-content-filter';
  filter.className = 'ui-filterbar';
  filter.innerHTML = `<label class="ui-filter-search">${SEARCH_SVG}<input type="search" placeholder="Текст, проект или площадка" aria-label="Поиск контента"></label><div class="ui-filter-chips"><button type="button" class="ui-filter-chip active" data-status="ALL">Все</button><button type="button" class="ui-filter-chip" data-status="DRAFT">Черновики</button><button type="button" class="ui-filter-chip" data-status="READY">Готовы</button><button type="button" class="ui-filter-chip" data-status="SCHEDULED">Запланированы</button><button type="button" class="ui-filter-chip" data-status="PUBLISHED">Опубликовано</button><button type="button" class="ui-filter-chip" data-status="PROBLEM">Проблемы</button></div><span class="ui-count-pill"></span>`;
  toolbar.after(filter);
  let status = 'ALL';
  const search = filter.querySelector('input');
  const count = filter.querySelector('.ui-count-pill');
  const apply = () => {
    const query = search.value.trim().toLowerCase();
    const rows = [...table.querySelectorAll('tbody tr')];
    let visible = 0;
    for (const row of rows) {
      if (row.querySelector('td[colspan]')) continue;
      const rawStatus = row.querySelector('.badge')?.dataset.rawStatus || '';
      const matchStatus = status === 'ALL' || rawStatus === status || (status === 'SCHEDULED' && row.dataset.schedule === 'AT' && !['PUBLISHED','PARTIAL'].includes(rawStatus)) || (status === 'PROBLEM' && ['FAILED','PARTIAL','RECOVERY_NEEDED','RETRY'].includes(rawStatus));
      const matchSearch = !query || (row.dataset.search || row.textContent.toLowerCase()).includes(query);
      row.hidden = !(matchStatus && matchSearch);
      if (!row.hidden) visible += 1;
    }
    const total=rows.filter(r=>!r.querySelector('td[colspan]')).length;
    count.textContent = `${visible} из ${total}`;
    const empty=document.querySelector('.posts-filter-empty');if(empty)empty.hidden=!(total>0&&visible===0);
  };
  search.addEventListener('input', apply);
  filter.querySelectorAll('[data-status]').forEach((button) => button.addEventListener('click', () => {
    status = button.dataset.status;
    filter.querySelectorAll('[data-status]').forEach((item) => item.classList.toggle('active', item === button));
    filter.querySelectorAll('[data-status]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
    apply();
  }));
  filter.querySelectorAll('[data-status]').forEach(item=>item.setAttribute('aria-pressed',String(item.dataset.status==='ALL')));
  const body=table.querySelector('tbody');if(body)new MutationObserver(apply).observe(body,{childList:true,subtree:true});
  apply();
}

function uiProjectsPage() {
  const toolbar = document.querySelector('#view .toolbar');
  const table = document.querySelector('#view table.table');
  if (!toolbar || !table) return;
  uiToolbarCopy(toolbar, 'Рабочие проекты', 'Объедините посты по темам и выберите для каждого проекта свои каналы.');
  const button = document.querySelector('#new-project');
  if (button && button.textContent!=='+ Новый проект') button.textContent = '+ Новый проект';
  if (!toolbar.querySelector('.ui-count-pill')) {
    const count = [...table.querySelectorAll('tbody tr')].filter((row) => !row.querySelector('td[colspan]')).length;
    const pill = document.createElement('span');
    pill.className = 'ui-count-pill';
    pill.textContent = count === 1 ? '1 проект' : `${count} проектов`;
    toolbar.insertBefore(pill, button || null);
  }
}

function uiSchedulePage() {
  const toolbar = document.querySelector('#view .toolbar');
  const table = document.querySelector('#view table.table');
  if (!toolbar || !table) return;
  uiToolbarCopy(toolbar, 'Автоматические публикации', 'В выбранные дни и часы выходит следующий готовый пост из очереди проекта. Для разовой отправки выберите дату в календаре.');
  const button = document.querySelector('#new-slot');
  if (button && button.textContent!=='+ Добавить время') button.textContent = '+ Добавить время';
  const headers = table.querySelectorAll('thead th');
  if (headers[3] && headers[3].textContent!=='Часовой пояс') headers[3].textContent = 'Часовой пояс';
  const empty = table.querySelector('tbody td[colspan]');
  if (empty && empty.textContent!=='Правил автоматической публикации пока нет.') empty.textContent = 'Правил автоматической публикации пока нет.';
  const weekdays = ['Вс','Пн','Вт','Ср','Чт','Пт','Сб'];
  table.querySelectorAll('tbody tr').forEach((row) => {
    const cell = row.children[1];
    if (!cell || cell.dataset.uiWeekday === '1') return;
    const value = Number(cell.textContent.trim());
    if (Number.isInteger(value) && value >= 0 && value <= 6) {
      cell.dataset.uiWeekday = '1';
      cell.innerHTML = `<strong>${weekdays[value]}</strong><div class="small muted">каждую неделю</div>`;
    }
  });
}

function uiJournalFilters() {
  const table = document.querySelector('#view table.table');
  if (!table || document.querySelector('#ui-journal-filter')) return;
  const filter = document.createElement('div');
  filter.id = 'ui-journal-filter';
  filter.className = 'ui-filterbar';
  filter.innerHTML = `<label class="ui-filter-search">${SEARCH_SVG}<input type="search" placeholder="Поиск по событию или сообщению" aria-label="Поиск по журналу"></label><div class="ui-filter-chips"><button type="button" class="ui-filter-chip active" data-level="ALL">Все события</button><button type="button" class="ui-filter-chip" data-level="ERROR">Только ошибки</button></div><span class="ui-count-pill"></span>`;
  const host = table.closest('.table-scroll') || table;
  host.before(filter);
  let level = 'ALL';
  const search = filter.querySelector('input');
  const count = filter.querySelector('.ui-count-pill');
  const apply = () => {
    const query = search.value.trim().toLowerCase();
    const rows = [...table.querySelectorAll('tbody tr')];
    let visible = 0;
    rows.forEach((row) => {
      if (row.querySelector('td[colspan]')) return;
      const isError = Boolean(row.querySelector('.event-error'));
      const matched = (!query || row.textContent.toLowerCase().includes(query)) && (level === 'ALL' || isError);
      row.hidden = !matched;
      if (matched) visible += 1;
    });
    count.textContent = `${visible} событий`;
  };
  search.addEventListener('input', apply);
  filter.querySelectorAll('[data-level]').forEach((button) => button.addEventListener('click', () => {
    level = button.dataset.level;
    filter.querySelectorAll('[data-level]').forEach((item) => item.classList.toggle('active', item === button));
    apply();
  }));
  apply();
}

function uiSystemPageClasses() {
  const meta = uiCurrentMeta();
  const view = document.querySelector('#view');
  if (!view) return;
  view.classList.toggle('ui-system-page', ['journal','backups','diagnostics'].includes(meta.key));
}

function uiEnhancePage() {
  uiDecorateBrand();
  uiDecorateNav();
  uiUpdateHeader();
  uiWrapTables(document.querySelector('#view') || document);
  uiDecorateSocialCards(document.querySelector('#view') || document);
  uiSystemPageClasses();
  const key = uiCurrentMeta().key;
  if (key === 'content') uiContentFilters();
  if (key === 'projects') uiProjectsPage();
  if (key === 'schedule') uiSchedulePage();
  if (key === 'journal') uiJournalFilters();
}

function uiQueueEnhance() {
  if (uiEnhanceTimer) clearTimeout(uiEnhanceTimer);
  uiEnhanceTimer = setTimeout(() => {
    uiEnhanceTimer = null;
    uiEnhancePage();
  }, 0);
}

for (const method of ['pushState','replaceState']) {
  const original = history[method];
  history[method] = function (...args) {
    const result = original.apply(this, args);
    window.dispatchEvent(new Event('publikator:route'));
    return result;
  };
}
window.addEventListener('popstate', uiQueueEnhance);
window.addEventListener('publikator:route', uiQueueEnhance);

document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('#workspace-nav .nav, #quick-compose-nav')) setWorkspaceMenu(false);
  if (document.body.classList.contains('ui-nav-open') && !target?.closest('aside') && !target?.closest('.ui-mobile-menu')) setWorkspaceMenu(false);
}, true);

const uiView = document.querySelector('#view');
const uiTitle = document.querySelector('#page-title');
const uiApp = document.querySelector('#app');
const uiObserver = new MutationObserver(uiQueueEnhance);
if (uiView) uiObserver.observe(uiView, { childList: true, subtree: true });
if (uiTitle) uiObserver.observe(uiTitle, { childList: true, subtree: true, characterData: true });
if (uiApp) uiObserver.observe(uiApp, { attributes: true, attributeFilter: ['class'] });
uiQueueEnhance();
