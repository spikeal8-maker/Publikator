import { mountCover } from './composer-cover.js';
import { mountComposerAi } from './composer-ai.js';
import { mountComposerLayout, mountMediaGuide, updateMediaGuide } from './composer-layout-v1.js';
import { mountSocialPreview } from './social-post-preview-v1.js';
import { mountRichTextEditor, plainTextToRichDocument } from './rich-text-editor-v1.js';
import { createComposerRecovery } from './quick-composer-recovery-v1.js';

// The visible user operation is a single composer. Existing versioned APIs still
// create an immutable draft, upload media, select targets and run READY in order.
const PLATFORM_NAMES = { telegram: 'Telegram', vk: 'ВКонтакте', max: 'MAX', instagram: 'Instagram' };
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
let openDialog = null;

function html(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body && !(options.body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof data?.error === 'string' ? data.error : (data?.error?.message || 'Сервер ответил HTTP ' + response.status);
    const error = new Error(message);
    error.httpStatus = response.status;
    // Preserve the existing server's structured preflight diagnostics.
    // This is display-only metadata; authorization stays server-side.
    if (Array.isArray(data?.issues)) error.preflightIssues = data.issues;
    throw error;
  }
  return data;
}

function titleFromText(value) {
  const first = String(value).split(/\r?\n/).map((line) => line.trim()).find(Boolean) || 'Публикация';
  return Array.from(first).slice(0, 90).join('');
}

function accountLabel(account) {
  let label = PLATFORM_NAMES[account.platform] || account.platform;
  label += ' · ' + account.name;
  if (account.platform === 'vk' && account.destination_kind === 'COMMUNITY') label += ' · сообщество';
  if (account.platform === 'vk' && account.destination_kind === 'PERSONAL') label += ' · личная страница';
  return label;
}

function readableError(error) {
  return error instanceof Error ? error.message : 'Не удалось выполнить операцию.';
}

export async function openQuickComposer(options = {}) {
  if (openDialog) return;
  const overlay = document.createElement('div');
  overlay.className = 'qc-overlay';
  overlay.innerHTML = '<div class="qc-dialog" role="dialog" aria-modal="true" aria-labelledby="qc-title">' +
    '<header class="qc-head"><div><p class="qc-eyebrow">ОДНА ПУБЛИКАЦИЯ — НЕСКОЛЬКО ПЛОЩАДОК</p><h2 id="qc-title">Создать публикацию</h2></div>' +
    '<button id="qc-close" class="qc-icon-button" type="button" aria-label="Закрыть редактор">×</button></header>' +
    '<div class="qc-loading" role="status">Загрузка подключений…</div></div>';
  document.body.append(overlay);
  openDialog = overlay;
  document.body.classList.add('qc-open');

  let state = null;
  let recovery = null;
  let socialPreview = null;
  const dispose = () => {
    if (state?.busy) return;
    if (state?.uncertainPublish && !window.confirm('Результат последней операции не подтверждён. Проверьте публикации перед повторной отправкой. Закрыть редактор?')) return;
    if (state?.dirty && !window.confirm('Есть несохранённые изменения. Закрыть редактор и потерять их?')) return;
    if (state?.pending) for (const image of state.pending) URL.revokeObjectURL(image.url);
    if (state?.video?.url) URL.revokeObjectURL(state.video.url);
    // Explicitly discarded unsaved content must not reappear on the next opening.
    // Keep recovery markers for interrupted/uncertain server operations.
    if (state && !state.savedId && !state.uncertainPublish) recovery?.clear();
    document.body.classList.remove('qc-target-sheet-open');
    socialPreview?.dispose();
    overlay.remove();
    document.body.classList.remove('qc-open');
    openDialog = null;
    if(state?.savedId){document.dispatchEvent(new CustomEvent('publikator:publication-saved',{detail:{postId:state.savedId}}));options.afterSave?.(state.savedId);}
  };
  overlay.querySelector('#qc-close').addEventListener('click', dispose);
  overlay.addEventListener('click', (event) => { if (event.target === overlay) dispose(); });
  const onKeyDown = (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || openDialog !== overlay) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (overlay.querySelector('#qc-target-picker')?.classList.contains('is-open')) {
      overlay.querySelector('#qc-target-done')?.click();
    } else {
      dispose();
    }
  };
  document.addEventListener('keydown', onKeyDown);
  // A newly opened overlay owns its one keydown listener.
  const removeListenerWhenClosed = new MutationObserver(() => {
    if (overlay.isConnected) return;
    document.removeEventListener('keydown', onKeyDown);
    removeListenerWhenClosed.disconnect();
  });
  removeListenerWhenClosed.observe(document.body, { childList: true });

  try {
    const [projects, accounts, auth, templates] = await Promise.all([
      request('/api/projects'), request('/api/accounts'), request('/api/auth/state'), request('/api/templates')
    ]);
    if (!overlay.isConnected) return;
    recovery = createComposerRecovery(auth);
    state = {
      projects, accounts, story: false, pending: [], savedId: null, version: null,
      busy: false, finished: false, uncertainPublish: false, dirty: false,
      scheduleTimezone: null, scheduleMode: 'MANUAL', remoteMediaOrder: [],
      restoredScheduleTimezone: null, recoveryRequiredFiles: 0,
      video: null, recoveryRequiresVideo: false,
      previewToken: 0, previewLoading: false, previewRows: [],
      variantEdits: new Map(), variantApplied: new Map(),
      mediaEdits: new Map(), mediaApplied: new Map()
    };
    const available = accounts.filter((account) => account.enabled);
    const grouped = ['telegram', 'vk', 'max', 'instagram'].map((platform) => {
      const list = accounts.filter((account) => account.platform === platform);
      if (!list.length) return '';
      return '<section class="qc-account-group"><h4>' + html(PLATFORM_NAMES[platform]) +
        ' <span>' + list.filter((a) => a.enabled).length + ' доступно</span></h4>' +
        list.map((account) => '<label class="qc-account' + (account.enabled ? '' : ' is-disabled') + '">' +
          '<input type="checkbox" name="qc-account" value="' + html(account.id) + '"' +
          (account.enabled ? '' : ' disabled') + '><span>' + html(accountLabel(account)) + '</span>' +
          (account.enabled ? '<small data-format-hint hidden></small>' : '<small>Подключение отключено</small>') +
          '</label>').join('') + '</section>';
    }).join('');
    const projectOptions = projects.map((project) =>
      '<option value="' + html(project.id) + '">' + html(project.name) + '</option>').join('');
    overlay.querySelector('.qc-dialog').innerHTML =
      '<header class="qc-head"><div><p class="qc-eyebrow">ОДНА ПУБЛИКАЦИЯ — НЕСКОЛЬКО ПЛОЩАДОК</p>' +
        '<h2 id="qc-title">Создать публикацию</h2></div><button id="qc-close" class="qc-icon-button" type="button" aria-label="Закрыть редактор">×</button></header>' +
      '<div class="qc-main">' +
        '<section class="qc-editor">' +
          '<div id="qc-kind" role="group" aria-label="Куда отправить материал">' +
            '<button type="button" id="qc-feed" aria-pressed="true">Пост</button>' +
            '<button type="button" id="qc-story" aria-pressed="false">История VK</button></div><button type="button" class="secondary" id="qc-story-export">Истории Telegram и MAX · 9:16</button>' +
          '<p id="qc-story-tip" class="qc-muted" hidden></p>' +
          '<label class="qc-label" for="qc-text">Текст публикации</label>' +
          '<textarea id="qc-text" rows="8" placeholder="Напишите текст или добавьте фото и видео ниже." autofocus></textarea>' +
          '<span id="qc-recovery-note" class="qc-muted" role="status" aria-live="polite"></span>' +
          '<div id="qc-recovery-warning" class="qc-recovery-warning"><strong>Возможен уже сохранённый черновик</strong>' +
          '<p>Предыдущая операция прервалась. Проверьте список публикаций перед повторной отправкой.</p>' +
          '<a href="/content">Открыть публикации</a>' +
          '<button type="button" id="qc-start-new">Я проверил — начать новый материал</button></div>' +
          '<div id="qc-missing-media" class="qc-recovery-warning">' +
          '<strong>Фотографии из прежней вкладки отсутствуют</strong>' +
          '<p id="qc-missing-media-detail"></p>' +
          '<button type="button" id="qc-skip-recovered-media">Продолжить без прежних фотографий</button></div>' +
          '<div id="qc-missing-video" class="qc-recovery-warning">' +
          '<strong>Видео MP4 из прежней вкладки отсутствует</strong>' +
          '<p>Выберите MP4 снова или явно подтвердите отказ от него.</p>' +
          '<button type="button" id="qc-skip-recovered-video">Продолжить без прежнего видео</button></div>' +
          '<section class="composer-media" id="qc-media"><div class="composer-media-actions">' +
          '<label class="qc-drop" id="qc-drop"><input id="qc-files" type="file" accept="image/*" multiple><strong>+ Добавить фото</strong></label>' +
          '<label class="qc-drop qc-video-drop" id="qc-video-drop"><input id="qc-video-file" type="file" accept="video/mp4"><strong>+ Добавить видео</strong></label></div>' +
          '<div id="qc-images" class="qc-images" aria-live="polite"></div>' +
          '<div id="qc-video-preview" class="qc-video-preview" aria-live="polite"></div></section>' +
          '<details class="qc-advanced composer-options"><summary>Дополнительно: проект и расписание</summary>' +
          '<div class="qc-options"><label>Проект (для организации материалов)<select id="qc-project" name="projectId">' +
          (projectOptions || '<option value="">Мои публикации — будет создан автоматически</option>') +
          '</select></label><button id="qc-project-targets" type="button" class="qc-subtle">Выбрать получателей проекта</button><label>Название в списке (необязательно)<input id="qc-name" name="title" maxlength="500" placeholder="Автоматически из текста"></label>' +
          '<label>Когда публиковать<select id="qc-mode" name="scheduleMode"><option value="MANUAL">Вручную</option><option value="AT">По времени</option><option value="QUEUE">Из очереди</option></select></label>' +
          '<label id="qc-date-field" hidden>Дата и время публикации<input id="qc-datetime" name="scheduledAt" type="datetime-local"></label>' +
          '<p id="qc-timezone-note" class="qc-muted"></p><label>При повторяющемся времени (перевод часов)' +
          '<select id="qc-ambiguous"><option value="">Попросить уточнить</option><option value="earlier">Первое наступление времени</option>' +
          '<option value="later">Второе наступление времени</option></select></label></div>' +
          '<button id="toggle-reusable-blocks" type="button" class="qc-subtle">Вставить заготовку</button>' +
          '<div id="reusable-block-picker" hidden><label>Заготовка<select id="reusable-block-select"></select></label>' +
          '<button id="apply-reusable-block" type="button" class="qc-subtle">Вставить</button></div></details>' +
        '</section>' +
        '<section class="qc-right"><div class="qc-target-head"><div><h3>Куда опубликовать</h3><p>Выберите любое количество ваших подключений</p></div>' +
        '<span class="qc-counter" id="qc-counter">0 выбрано</span></div>' +
        (available.length ? '<button type="button" id="qc-target-toggle" class="qc-target-toggle" aria-expanded="false" aria-controls="qc-target-picker">' +
          'Выбрать получателей <span aria-hidden="true">›</span></button>' +
          '<div class="qc-target-picker" id="qc-target-picker">' +
          '<header class="qc-target-sheet-head"><h4 id="qc-target-picker-title">Аккаунты и каналы</h4>' +
          '<button type="button" id="qc-target-done">Готово</button></header>' +
          '<div class="qc-target-actions"><button type="button" id="qc-select-all">Выбрать все</button>' +
          '<button type="button" id="qc-select-none">Снять выбор</button></div><div class="qc-accounts">' + grouped + '</div></div>'
          : '<div class="qc-empty">Нет активных подключений. Черновик можно сохранить и без них.' +
            '<a href="/socials" id="qc-connect">Перейти к подключению соцсетей</a></div>') +
        '<details class="qc-variant-editor" id="qc-variant-editor" hidden>' +
        '<summary>Отдельный текст для аккаунта</summary>' +
        '<label for="qc-variant-choice">Аккаунт' +
        '<select id="qc-variant-choice"></select></label>' +
        '<label for="qc-variant-text">Текст только для этого аккаунта' +
        '<textarea id="qc-variant-text" rows="3" maxlength="20000" placeholder="Основной текст"></textarea></label>' +
        '<p class="qc-variant-status" id="qc-variant-status" role="status" aria-live="polite"></p>' +
        '<button type="button" id="qc-variant-reset">Использовать основной текст</button>' +
        '<div class="qc-media-variant" id="qc-media-variant"><h4>Фотографии для этого аккаунта</h4>' +
        '<p id="qc-media-variant-note" role="status" aria-live="polite"></p>' +
        '<div id="qc-media-variant-list" class="qc-media-variant-list"></div>' +
        '<button type="button" id="qc-media-variant-reset">Общий набор и порядок фото</button></div>' +
        '<p class="qc-muted">Все аккаунты наследуют основной текст и общий набор фото, пока вы явно не измените их вариант.</p>' +
        '</details>' +
        '<div class="qc-preview"><h4>Предпросмотр текста</h4><p id="qc-preview-text">Текст появится здесь</p>' +
          '<div id="qc-preview-targets" class="qc-muted">Площадки пока не выбраны</div>' +
          '<button id="qc-platform-preview-load" class="qc-platform-preview-load" type="button" disabled>' +
          'Предпросмотр до сохранения</button>' +
          '<div id="qc-platform-preview" class="qc-platform-preview" hidden>' +
          '<label for="qc-platform-preview-choice">Какой аккаунт посмотреть' +
          '<select id="qc-platform-preview-choice"></select></label>' +
          '<p id="qc-platform-preview-source" class="qc-platform-preview-source"></p>' +
          '<div id="qc-platform-preview-card"></div>' +
          '<p class="qc-muted">Ориентировочный внешний вид. Итоговую публикацию и разрешения проверяет сервер и сама площадка.</p>' +
          '</div></div></section></div>' +
      '<footer class="qc-footer"><div class="qc-feedback">' +
        '<div id="qc-status" role="status" aria-live="polite">Добавьте текст и выберите площадки. Необязательные настройки скрыты.</div>' +
        '<section class="qc-preflight-issues" id="qc-preflight-issues" role="alert" aria-label="Причины отказа по аккаунтам" hidden></section></div>' +
      '<div class="qc-buttons"><button type="button" id="qc-save" class="qc-subtle">Сохранить черновик</button>' +
      '<button type="button" id="qc-schedule" class="qc-subtle">Запланировать</button>' +
      '<button type="button" id="qc-send" class="qc-primary">Опубликовать сейчас</button></div></footer>';

    const root = overlay;
    const plainInput=root.querySelector('#qc-text');
    const textHost=document.createElement('div');textHost.dataset.richTextEditor='';
    plainInput.before(textHost);plainInput.hidden=true;plainInput.removeAttribute('id');plainInput.name='body';
    let textReady=false;
    const richEditor=mountRichTextEditor(textHost,{onChange:(doc,plain)=>{plainInput.value=plain;if(textReady){markDirty();refreshPreview();}}});
    const text=richEditor.surface;text.id='qc-text';
    Object.defineProperty(text,'value',{get:()=>richEditor.getPlainText(),set:value=>richEditor.setDocument(plainTextToRichDocument(value))});
    const editorColumn=root.querySelector('.qc-editor');
    const rightColumn=root.querySelector('.qc-right');
    const optionsPanel=editorColumn.querySelector('.qc-advanced');
    for(const node of [...rightColumn.children])if(!node.classList.contains('qc-preview'))editorColumn.insertBefore(node,optionsPanel);
    mountComposerLayout({root,panel:root.querySelector('.qc-dialog'),heading:root.querySelector('#qc-title'),
      close:root.querySelector('#qc-close'),editor:editorColumn,preview:rightColumn,
      layout:root.querySelector('.qc-main'),footer:root.querySelector('.qc-footer')});
    mountMediaGuide(root.querySelector('#qc-media'));
    const status = root.querySelector('#qc-status');
    mountCover({
      host:root.querySelector('#qc-media'),
      getText:()=>text.value,
      locked:()=>state.busy || state.finished || state.uncertainPublish,
      add(file) {
        const count=state.pending.length;
        addFiles([file]);
        return state.pending.length>count;
      }
    });
    const selectedIds = () => [...root.querySelectorAll('input[name="qc-account"]:checked')].map((input) => input.value);
    const checkedAccounts = () => state.accounts.filter((account) => selectedIds().includes(account.id));
    const pendingList = root.querySelector('#qc-images');
    const targetPicker = root.querySelector('#qc-target-picker');
    const targetToggle = root.querySelector('#qc-target-toggle');

    function allowsStory(account) {
      const profile = account?.capabilityProfile;
      return account?.platform === 'vk' && account.enabled && account.destination_kind === 'COMMUNITY' &&
        profile?.profileCurrent && profile.lastCheckStatus === 'SUCCESS' && profile.providerType === 'GROUP' &&
        profile.semantic?.publicationReadiness?.STORY?.state === 'READY';
    }
    function showKind() {
      const story = state.story;
      const locked = state.busy || state.finished || state.uncertainPublish;
      root.classList.toggle('qc-story-mode', story);
      for (const type of ['feed', 'story']) {
        const button = root.querySelector('#qc-' + type);
        button.setAttribute('aria-pressed', String(story === (type === 'story')));
        button.disabled = locked || Boolean(state.savedId);
      }
      const eligible = state.accounts.filter(allowsStory);
      const tip = root.querySelector('#qc-story-tip');
      tip.hidden = !story;
      tip.textContent = eligible.length
        ? 'Только истории сообществ VK. Добавьте до 10 фото. Каждый кадр впишется в 9:16 без обрезки. Разместите текст на самом фото.'
        : 'Нет доступного сообщества. В «Соцсети» нажмите «Проверить» у группы VK с правом на истории.';
      root.querySelector('.qc-target-head p').textContent = story
        ? 'Только группы с подтверждённым правом на истории' : 'Выберите любое количество ваших подключений';
      for (const input of root.querySelectorAll('input[name="qc-account"]')) {
        const account = state.accounts.find(a => a.id === input.value);
        const hidden = story && !allowsStory(account);
        if (hidden) input.checked = false;
        input.disabled = locked || hidden || !account?.enabled;
        input.closest('label').hidden = hidden;
      }
      for (const section of root.querySelectorAll('.qc-account-group')) {
        section.hidden = !section.querySelector('label:not([hidden])');
        const count = section.querySelector('h4 span');
        if (count) count.textContent = section.querySelectorAll('label:not([hidden]):not(.is-disabled)').length + ' доступно';
      }
      root.querySelector('#qc-send').textContent = story ? 'Опубликовать историю' : 'Опубликовать сейчас';
      if (story) root.querySelector('#reusable-block-picker').hidden = true;
    }
    function chooseKind(story) {
      if (state.savedId || state.busy || state.finished || state.uncertainPublish || story === state.story) return;
      if (story && (state.video || state.recoveryRequiresVideo || text.value.trim() ||
          state.mediaEdits.size || state.variantEdits.size)) {
        setStatus('Для истории оставьте только фото. Уберите текст, видео и отдельные версии для площадок.', true);
        return;
      }
      state.story = story;
      for (const input of root.querySelectorAll('input[name="qc-account"]')) input.checked = false;
      showKind();
      syncMediaInputs();
      markDirty();
      refreshPreview();
    }
    root.querySelector('#qc-feed').onclick = () => chooseKind(false);
    root.querySelector('#qc-story-export').onclick = async () => {
      try {
        const { openStoryExport } = await import('./story-export.js');
        if (root.isConnected) openStoryExport(state.accounts);
      } catch { setStatus('Не удалось открыть редактор историй. Обновите страницу.', true); }
    };
    root.querySelector('#qc-story').onclick = () => chooseKind(true);
    function closeTargetPicker() {
      if (!targetPicker?.classList.contains('is-open')) return;
      targetPicker.classList.remove('is-open');
      targetPicker.removeAttribute('role');
      targetPicker.removeAttribute('aria-modal');
      document.body.classList.remove('qc-target-sheet-open');
      targetToggle.setAttribute('aria-expanded', 'false');
      for (const element of root.querySelectorAll('.qc-head, .qc-footer, .qc-preview, .qc-editor > :not(#qc-target-picker)')) {
        element.inert = false;
      }
      targetToggle.focus();
    }
    function openTargetPicker() {
      if (!targetPicker || state.busy || state.finished || state.uncertainPublish) return;
      if (!window.matchMedia('(max-width: 810px)').matches) return;
      targetPicker.classList.add('is-open');
      targetPicker.setAttribute('role', 'dialog');
      targetPicker.setAttribute('aria-modal', 'true');
      targetPicker.setAttribute('aria-labelledby', 'qc-target-picker-title');
      targetToggle.setAttribute('aria-expanded', 'true');
      document.body.classList.add('qc-target-sheet-open');
      for (const element of root.querySelectorAll('.qc-head, .qc-footer, .qc-preview, .qc-editor > :not(#qc-target-picker)')) {
        element.inert = true;
      }
      root.querySelector('#qc-target-done').focus();
    }
    targetToggle?.addEventListener('click', openTargetPicker);
    root.querySelector('#qc-target-done')?.addEventListener('click', closeTargetPicker);
    targetPicker?.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab' || !targetPicker.classList.contains('is-open')) return;
      const items = [...targetPicker.querySelectorAll('button:not(:disabled), input:not(:disabled)')]
        .filter((element) => element.getClientRects().length > 0);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
    const onWindowResize = () => {
      if (targetPicker?.classList.contains('is-open') &&
          !window.matchMedia('(max-width: 810px)').matches) closeTargetPicker();
    };
    window.addEventListener('resize', onWindowResize);
    const stopSheetResizeListener = new MutationObserver(() => {
      if (overlay.isConnected) return;
      window.removeEventListener('resize', onWindowResize);
      stopSheetResizeListener.disconnect();
    });
    stopSheetResizeListener.observe(document.body, { childList: true });

    function setStatus(message, error = false) {
      status.textContent = message;
      status.classList.toggle('is-error', error);
    }
    const preflightPanel = root.querySelector('#qc-preflight-issues');
    function clearPreflightIssues() {
      preflightPanel.replaceChildren();
      preflightPanel.hidden = true;
    }
    function showPreflightIssues(issues) {
      clearPreflightIssues();
      if (!Array.isArray(issues)) return false;
      const failures = issues.filter((issue) =>
        issue && typeof issue === 'object' && issue.severity === 'error' &&
        typeof issue.message === 'string' && issue.message.trim()
      ).slice(0, 100);
      if (!failures.length) return false;
      const title = document.createElement('strong');
      title.textContent = 'Не прошли проверку: ' + failures.length +
        '. Публикация не отправлялась.';
      const list = document.createElement('ul');
      for (const issue of failures) {
        const item = document.createElement('li');
        const account = document.createElement('strong');
        const platform = PLATFORM_NAMES[issue.platform] || String(issue.platform || 'Площадка');
        account.textContent = platform + ' · ' +
          (typeof issue.accountName === 'string' && issue.accountName.trim()
            ? issue.accountName : 'Подключение');
        const detail = document.createElement('span');
        detail.textContent = issue.message;
        item.append(account, detail);
        list.append(item);
      }
      preflightPanel.append(title, list);
      preflightPanel.hidden = false;
      return true;
    }
    const projectTimezone = (id) =>
      state.projects.find((project) => project.id === id)?.default_timezone || 'UTC';
    function showTimezone() {
      root.querySelector('#qc-timezone-note').textContent =
        'Время в часовом поясе ' + (state.savedId && state.savedScheduleMode === 'AT'
          ? state.scheduleTimezone || 'UTC'
          : (state.restoredScheduleTimezone || projectTimezone(root.querySelector('#qc-project').value))) + '.';
    }
    function setBusy(busy) {
      state.busy = busy;
      richEditor.setDisabled(busy || state.finished || state.uncertainPublish);
      const locked = state.finished || state.uncertainPublish;
      root.querySelectorAll('input,textarea,select,button').forEach((element) => {
        const unavailable = element.matches('input[name="qc-account"]') &&
          !state.accounts.some((account) => account.id === element.value && account.enabled);
        const previewUnavailable = element.id === 'qc-platform-preview-load' &&
          (state.previewLoading || !selectedIds().length ||
            !(text.value.trim() || state.pending.length || state.video));
        element.disabled = busy || (locked && !['qc-close', 'qc-start-new'].includes(element.id)) ||
          unavailable || previewUnavailable ||
          (element.id === 'qc-project' && Boolean(state.savedId));
      });
      showKind();
      redrawPhotos();
      redrawVideo();
      refreshMediaVariantControls();
      updatePreviewButton();
    }
    const variantPanel = root.querySelector('#qc-variant-editor');
    const variantChoice = root.querySelector('#qc-variant-choice');
    const variantText = root.querySelector('#qc-variant-text');
    const variantStatus = root.querySelector('#qc-variant-status');
    const variantReset = root.querySelector('#qc-variant-reset');
    const mediaVariant = root.querySelector('#qc-media-variant');
    const mediaVariantList = root.querySelector('#qc-media-variant-list');
    const mediaVariantNote = root.querySelector('#qc-media-variant-note');
    const mediaVariantReset = root.querySelector('#qc-media-variant-reset');
    function refreshMediaVariantControls() {
      const accountId = variantChoice.value;
      mediaVariantList.replaceChildren();
      const photos = state.pending.filter((item) => item.uploaded && item.remoteId);
      const stagedPlan = state.mediaEdits.get(accountId);
      const appliedPlan = state.mediaApplied.get(accountId)?.mediaIds;
      const hasCustomPlan = Array.isArray(stagedPlan) || Array.isArray(appliedPlan);
      const locked = state.busy || state.finished || state.uncertainPublish;
      // A previously saved per-account plan must remain resettable even after
      // the last global image is deleted or replaced with MP4. Otherwise the
      // stale IDs block every subsequent Save, Schedule and Publish action.
      const relevant = Boolean(accountId && selectedIds().includes(accountId)) &&
        ((!state.video && state.pending.length > 0) || hasCustomPlan);
      mediaVariant.hidden = !relevant;
      if (!relevant) return;
      if (state.video || !state.pending.length) {
        mediaVariantNote.textContent = stagedPlan === null
          ? 'Сброс индивидуального медиаплана подготовлен. Сохраните публикацию.'
          : 'Общие фотографии удалены или заменены на видео. Сбросьте индивидуальный набор этого аккаунта перед сохранением.';
        mediaVariantReset.disabled = locked || !hasCustomPlan || stagedPlan === null;
        return;
      }
      if (!state.savedId || !photos.length) {
        mediaVariantNote.textContent =
          'Индивидуальный порядок фотографий становится доступен после сохранения черновика. Исходный порядок уже можно менять слева.';
        // Existing server plans must remain resettable while new photos await upload.
        mediaVariantReset.disabled = locked || !hasCustomPlan || stagedPlan === null;
        return;
      }
      const all = photos.map((item) => item.remoteId);
      const raw = stagedPlan;
      const selected = Array.isArray(raw) ? [...raw] : [...all];
      const missing = selected.filter((id) => !all.includes(id));
      const selectedValid = selected.filter((id) => all.includes(id));
      const current = selectedValid.map((id) => photos.find((item) => item.remoteId === id));
      const excluded = photos.filter((item) => !selectedValid.includes(item.remoteId));
      const ordered = [...current, ...excluded];
      mediaVariantNote.textContent = missing.length
        ? 'Часть фотографий была удалена из материала. Выберите новый набор или верните общий порядок перед сохранением.'
        : Array.isArray(raw)
          ? 'Особый порядок для этого аккаунта: ' + selected.length + ' из ' + all.length + '.'
          : 'Используется общий набор из ' + all.length + ' фото.';
      for (const item of ordered) {
        const mediaId = item.remoteId;
        const row = document.createElement('div');
        row.className = 'qc-media-variant-row';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = selectedValid.includes(mediaId);
        checkbox.disabled = locked;
        checkbox.setAttribute('aria-label', 'Включить ' + item.file.name + ' для выбранного аккаунта');
        checkbox.addEventListener('change', () => {
          if (locked) return;
          const next = checkbox.checked
            ? [...selectedValid, mediaId]
            : selectedValid.filter((id) => id !== mediaId);
          if (!next.length) {
            setStatus('Для этого аккаунта должна остаться хотя бы одна фотография.', true);
            checkbox.checked = true;
            return;
          }
          state.mediaEdits.set(accountId, next);
          markDirty();
          refreshMediaVariantControls();
        });
        const thumbnail = document.createElement('img');
        thumbnail.src = item.url;
        thumbnail.alt = '';
        const label = document.createElement('span');
        label.textContent = item.file.name;
        const earlier = document.createElement('button');
        earlier.type = 'button';
        earlier.textContent = '↑';
        earlier.setAttribute('aria-label', 'Передвинуть ' + item.file.name + ' раньше для аккаунта');
        const index = selectedValid.indexOf(mediaId);
        earlier.disabled = locked || index <= 0;
        earlier.addEventListener('click', () => {
          if (locked || index <= 0) return;
          const next = [...selectedValid];
          [next[index - 1], next[index]] = [next[index], next[index - 1]];
          state.mediaEdits.set(accountId, next);
          markDirty();
          refreshMediaVariantControls();
        });
        const later = document.createElement('button');
        later.type = 'button';
        later.textContent = '↓';
        later.setAttribute('aria-label', 'Передвинуть ' + item.file.name + ' позже для аккаунта');
        later.disabled = locked || index < 0 || index >= selectedValid.length - 1;
        later.addEventListener('click', () => {
          if (locked || index < 0 || index >= selectedValid.length - 1) return;
          const next = [...selectedValid];
          [next[index + 1], next[index]] = [next[index], next[index + 1]];
          state.mediaEdits.set(accountId, next);
          markDirty();
          refreshMediaVariantControls();
        });
        row.append(checkbox, thumbnail, label, earlier, later);
        mediaVariantList.append(row);
      }
      mediaVariantReset.disabled = locked || !hasCustomPlan || stagedPlan === null;
    }
    mediaVariantReset.addEventListener('click', () => {
      if (state.busy || state.finished || state.uncertainPublish) return;
      const accountId = variantChoice.value;
      if (!accountId) return;
      if (state.mediaApplied.has(accountId)) state.mediaEdits.set(accountId, null);
      else state.mediaEdits.delete(accountId);
      markDirty();
      refreshMediaVariantControls();
    });
    function refreshVariantControls() {
      const chosen = checkedAccounts();
      const previousChoice = variantChoice.value;
      variantChoice.replaceChildren();
      for (const account of chosen) {
        const option = document.createElement('option');
        option.value = account.id;
        option.textContent = accountLabel(account);
        variantChoice.append(option);
      }
      variantPanel.hidden = state.story || chosen.length === 0;
      if (!chosen.length) {
        variantText.value = '';
        variantStatus.textContent = '';
        variantReset.disabled = true;
        refreshMediaVariantControls();
        return;
      }
      if (chosen.some((account) => account.id === previousChoice)) variantChoice.value = previousChoice;
      const targetId = variantChoice.value;
      const current = state.variantEdits.get(targetId);
      variantText.value = typeof current === 'string' ? current : '';
      variantText.placeholder = 'Общий текст: ' + (text.value.trim().slice(0, 140) || 'Без подписи');
      variantStatus.textContent = typeof current === 'string' && current.trim()
        ? 'Отдельный текст подготовлен для выбранного аккаунта.'
        : 'Используется основной текст (наследование).';
      variantReset.disabled = !state.variantEdits.has(targetId) && !state.variantApplied.has(targetId);
      refreshMediaVariantControls();
    }
    variantChoice.addEventListener('change', refreshVariantControls);
    variantText.addEventListener('input', () => {
      if (state.busy || state.finished || state.uncertainPublish) return;
      const accountId = variantChoice.value;
      if (!accountId || !selectedIds().includes(accountId)) return;
      const value = variantText.value.trim();
      if (value) state.variantEdits.set(accountId, value);
      else if (state.variantApplied.has(accountId)) state.variantEdits.set(accountId, null);
      else state.variantEdits.delete(accountId);
      markDirty();
      // Do not rewrite the live textarea while the operator types: trimming
      // here would erase spaces and move the caret on every keystroke.
      variantStatus.textContent = value
        ? 'Отдельный текст подготовлен для выбранного аккаунта.'
        : 'Используется основной текст (наследование).';
      variantReset.disabled = !state.variantEdits.has(accountId) &&
        !state.variantApplied.has(accountId);
    });
    variantReset.addEventListener('click', () => {
      if (state.busy || state.finished || state.uncertainPublish) return;
      const accountId = variantChoice.value;
      if (!accountId) return;
      if (state.variantApplied.has(accountId)) state.variantEdits.set(accountId, null);
      else state.variantEdits.delete(accountId);
      markDirty();
      refreshVariantControls();
    });
    const previewArea = root.querySelector('#qc-platform-preview');
    const previewChoice = root.querySelector('#qc-platform-preview-choice');
    const previewContent = root.querySelector('#qc-platform-preview-card');
    const previewButton = root.querySelector('#qc-platform-preview-load');
    const previewSource = root.querySelector('#qc-platform-preview-source');
    socialPreview=mountSocialPreview(previewContent);
    previewArea.classList.add('qc-live-preview');
    function updatePreviewButton() {
      if(socialPreview){previewArea.hidden=false;socialPreview.update(state.savedId&&!state.dirty&&state.previewRows.length?state.previewRows:localPreviewRows());}
      const hasContent = Boolean(text.value.trim() || state.pending.length || state.video);
      previewButton.disabled = state.busy || state.finished || state.uncertainPublish ||
        state.previewLoading || selectedIds().length === 0 || !hasContent;
      previewButton.textContent = state.savedId && !state.dirty
        ? 'Посмотреть по площадкам' : 'Предпросмотр до сохранения';
    }
    const FORMAT_NAMES = {
      TEXT_ONLY: 'Только текст', IMAGE: 'Фотография', CAROUSEL: 'Карусель',
      VIDEO: 'Видео', VERTICAL_VIDEO: 'Вертикальное видео',
      STORY_SEQUENCE: 'Истории'
    };
    function clearPlatformPreview() {
      state.previewToken += 1;
      state.previewRows = [];
      previewSource.textContent = '';
      previewArea.hidden = false;
      socialPreview?.update(localPreviewRows());
    }
    function renderPlatformPreview() {
      socialPreview?.update(state.previewRows);
    }
    function presentPreviewRows(rows, message) {
      state.previewRows = rows;
      previewChoice.replaceChildren();
      for (const item of state.previewRows) {
        const option = document.createElement('option');
        option.value = item.targetId;
        option.textContent = (PLATFORM_NAMES[item.platform] || item.platform || 'Площадка') +
          ' · ' + (item.accountName || 'Подключение');
        previewChoice.append(option);
      }
      previewSource.textContent = message;
      previewArea.hidden = false;
      renderPlatformPreview();
      previewArea.scrollIntoView({block:'nearest',behavior:'auto'});

    }
    function localPreviewRows() {
      // This is a visual approximation from operator-selected local files.
      // Never present it as a server-validated rendition or persist it via API.
      const images = state.pending.map((item, index) => ({
        url: item.url,
        mimeType: item.file.type,
        role: 'primary',
        order: index
      }));
      const media = [...images];
      if (state.video) media.splice(Math.min(state.video.position ?? images.length, images.length), 0, { url: state.video.url, mimeType: 'video/mp4', role: 'primary' });
      const contentFormat = media.length > 1 ? 'CAROUSEL' : state.video ? 'VIDEO' : media.length ? 'IMAGE' : 'TEXT_ONLY';
      return checkedAccounts().map((account) => ({
        targetId: 'local:' + account.id,
        accountId: account.id,
        accountName: account.name,
        platform: account.platform,
        enabled: true,
        localDraft: true,
        publicationKind: state.story ? 'STORY' : 'FEED',
        captionPlacement: account.platform === 'vk' ? 'above' : 'below',
        contentFormat: state.story ? 'STORY_SEQUENCE' : Array.isArray(state.mediaEdits.get(account.id))
          ? (state.mediaEdits.get(account.id).length === 1 ? 'IMAGE' : 'CAROUSEL')
          : contentFormat,
        text: state.variantEdits.get(account.id) || text.value.trim(),
        resolvedRichText: state.variantEdits.has(account.id) ? plainTextToRichDocument(state.variantEdits.get(account.id)||text.value) : richEditor.getDocument(),
        media: Array.isArray(state.mediaEdits.get(account.id)) && !state.video
          ? state.mediaEdits.get(account.id).map((id, index) => {
            const source = state.pending.find((item) => item.remoteId === id);
            return source ? {
              url: source.url, mimeType: source.file.type, role: 'primary', order: index
            } : null;
          }).filter(Boolean)
          : media,
        issues: []
      }));
    }
    async function loadPlatformPreview() {
      if (state.busy || state.finished || state.uncertainPublish ||
          state.previewLoading || !selectedIds().length ||
          !(text.value.trim() || state.pending.length || state.video)) return;
      if (!state.savedId || state.dirty) {
        clearPlatformPreview();
        presentPreviewRows(localPreviewRows(),
          state.savedId
            ? 'Несохранённые изменения: локальный приблизительный вид. Для серверного предпросмотра сохраните черновик.'
            : 'До сохранения: локальный приблизительный вид. Сервер ещё не проверил текст, файлы и ограничения площадок.');
        updatePreviewButton();
        return;
      }
      state.previewLoading = true;
      const token = ++state.previewToken;
      previewButton.disabled = true;
      try {
        const response = await request('/api/posts/' + encodeURIComponent(state.savedId) + '/platform-previews');
        if (token !== state.previewToken || !overlay.isConnected || state.busy) return;
        if (!Array.isArray(response?.previews)) throw new Error('Сервер не вернул данные предпросмотра');
        presentPreviewRows(response.previews.filter((item) => item && item.enabled),
          'По сохранённой серверной версии. Это не подтверждение готовности к отправке.');
      } catch (error) {
        if (token === state.previewToken && overlay.isConnected) {
          previewArea.hidden = false;
          previewSource.textContent = '';
          previewContent.textContent = 'Не удалось получить предпросмотр: ' + readableError(error);
        }
      } finally {
        state.previewLoading = false;
        updatePreviewButton();
      }
    }
    previewButton.addEventListener('click', loadPlatformPreview);
    previewChoice.addEventListener('change', renderPlatformPreview);
    function markDirty() {
      if (state.busy || state.finished || state.uncertainPublish) return;
      clearPreflightIssues();
      clearPlatformPreview();
      state.dirty = true;
      updatePreviewButton();
      if (state.savedId || !recovery) return;
      const stored = recovery.saveLocalDraft({
        body: text.value, bodyRich: richEditor.getDocument(), title:root.querySelector('#qc-name').value, scheduleMode:root.querySelector('#qc-mode').value,
        projectId: root.querySelector('#qc-project').value,
        scheduledAtLocal: root.querySelector('#qc-datetime').value,
        scheduleTimezone: state.restoredScheduleTimezone || projectTimezone(root.querySelector('#qc-project').value),
        ambiguousOffset: root.querySelector('#qc-ambiguous').value,
        story: state.story, accountIds: selectedIds(),
        variants: [...state.variantEdits.entries()].filter(([id]) => selectedIds().includes(id))
          .map(([accountId, value]) => ({ accountId, text: value })),
        // Unattached files from a restored draft remain required across text,
        // target and schedule edits, including another tab refresh.
        photoCount: Math.max(state.pending.length, state.recoveryRequiredFiles),
        videoRequired: Boolean(state.video || state.recoveryRequiresVideo)
      });
      root.querySelector('#qc-recovery-note').textContent = stored
        ? 'Текст и настройки временно сохранены в этой вкладке. Файлы после перезагрузки нужно выбрать заново.'
        : 'Локальное восстановление недоступно: сохраните черновик на сервере.';
    }
    function updateMissingFilesNotice() {
      const missing = Math.max(0, state.recoveryRequiredFiles - state.pending.length);
      root.querySelector('#qc-missing-media').classList.toggle('is-visible', missing > 0);
      root.querySelector('#qc-missing-media-detail').textContent =
        'Повторно добавьте ' + missing + ' фото или явно подтвердите отказ от них.';
      root.querySelector('#qc-missing-video').classList.toggle('is-visible',
        state.recoveryRequiresVideo && !state.video);
    }
    function updateRecipientHints() {
      const photoCount = state.pending.length;
      const formats = [];
      if (photoCount) formats.push(photoCount > 1 ? 'CAROUSEL' : 'IMAGE');
      if (state.video) formats.push('VIDEO');
      if (!formats.length) formats.push('TEXT');
      if (state.story) formats.splice(0, formats.length, 'STORY');
      const labels = { STORY:'история', TEXT:'текст', IMAGE:'фото', CAROUSEL:'альбом', VIDEO:'видео' };
      for (const input of root.querySelectorAll('input[name="qc-account"]:not(:disabled)')) {
        const account = state.accounts.find(a => a.id === input.value);
        const profile = account?.capabilityProfile;
        const hint = input.closest('label').querySelector('[data-format-hint]');
        if (!hint) continue;
        const missing = formats.filter(format=>!profile?.profileCurrent || profile.semantic?.publicationReadiness?.[format]?.state !== 'READY');
        hint.textContent = missing.length ? 'Проверить: ' + missing.map(key=>labels[key]).join(', ') : '';
        hint.hidden = !missing.length;
        hint.title = 'Предварительные данные подключения. Перед отправкой выполняется полная проверка.';
      }
    }
    function syncMediaInputs() {
      const locked = state.busy || state.finished || state.uncertainPublish;
      const cannotAddPhotos = locked || state.pending.length + Number(Boolean(state.video)) >= 10;
      const cannotAddVideo = state.story || locked || Boolean(state.video) || state.pending.length >= 10;
      root.querySelector('#qc-files').disabled = cannotAddPhotos;
      root.querySelector('#qc-video-file').disabled = cannotAddVideo;
      root.querySelector('#qc-drop').classList.toggle('is-disabled', cannotAddPhotos);
      root.querySelector('#qc-video-drop').classList.toggle('is-disabled', cannotAddVideo);
      updateRecipientHints();
      updateMediaGuide(root.querySelector('#qc-media'),{images:state.pending.length,video:Boolean(state.video)});
    }
    function updateCaptionPreview() {
      root.querySelector('#qc-preview-text').textContent = text.value.trim() ||
        (state.pending.length || state.video ? 'Без подписи' : 'Текст появится здесь');
    }
    function refreshPreview() {
      updateCaptionPreview();
      const labels = checkedAccounts().map(accountLabel);
      root.querySelector('#qc-counter').textContent = labels.length + ' выбрано';
      if (status.classList.contains('is-error') && !state.busy) setStatus('Проверьте текст и получателей перед сохранением.');
      root.querySelector('#qc-preview-targets').textContent = labels.length
        ? 'Получатели: ' + labels.join(', ') : 'Площадки пока не выбраны';
      refreshVariantControls();
      updatePreviewButton();
    }
    function redrawPhotos() {
      pendingList.replaceChildren();
      updateMissingFilesNotice();
      state.pending.forEach((item, index) => {
        const card = document.createElement('div');
        card.className = 'qc-image';
        const img = document.createElement('img');
        img.addEventListener('load', () => {
          caption.textContent = img.naturalWidth + ' × ' + img.naturalHeight + ' · ' + item.file.name;
          caption.title = item.file.name;
        });
        img.src = item.url;
        img.alt = item.file.name;
        const caption = document.createElement('span');
        caption.textContent = item.file.name;
        const controls = document.createElement('div');
        controls.className = 'qc-image-controls';
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.setAttribute('aria-label', 'Удалить ' + item.file.name);
        remove.textContent = 'Удалить';
        remove.disabled = state.busy || state.finished || state.uncertainPublish;
        remove.addEventListener('click', async () => {
          if (state.busy || state.finished || state.uncertainPublish) return;
          if (item.uploaded && item.remoteId) {
            setBusy(true);
            try {
              const result = await request('/api/media/' + encodeURIComponent(item.remoteId),
                { method: 'DELETE', headers: { 'x-content-version': String(state.version) } });
              state.version = result.contentVersion;
              state.remoteMediaOrder = state.remoteMediaOrder.filter((id) => id !== item.remoteId);
            } catch (error) {
              setStatus(readableError(error), true);
              setBusy(false);
              return;
            }
            setBusy(false);
          }
          URL.revokeObjectURL(item.url);
          const removedIndex = state.pending.indexOf(item);
          if (state.video?.position != null && removedIndex < state.video.position) state.video.position--;
          state.pending.splice(removedIndex, 1);
          markDirty();
          redrawPhotos();
        });
        controls.append(remove);
        const up = document.createElement('button');
        up.type = 'button'; up.textContent = '←'; up.setAttribute('aria-label', 'Переместить раньше');
        up.disabled = index === 0 || state.busy || state.finished || state.uncertainPublish;
        up.addEventListener('click', () => {
          if (state.busy || state.finished || state.uncertainPublish) return;
          [state.pending[index - 1], state.pending[index]] = [state.pending[index], state.pending[index - 1]];
          markDirty();
          redrawPhotos();
        });
        const down = document.createElement('button');
        down.type = 'button'; down.textContent = '→'; down.setAttribute('aria-label', 'Переместить позже');
        down.disabled = index === state.pending.length - 1 || state.busy || state.finished || state.uncertainPublish;
        down.addEventListener('click', () => {
          if (state.busy || state.finished || state.uncertainPublish) return;
          [state.pending[index + 1], state.pending[index]] = [state.pending[index], state.pending[index + 1]];
          markDirty();
          redrawPhotos();
        });
        controls.append(up, down);
        card.append(img, caption, controls);
        pendingList.append(card);
      });
      syncMediaInputs();
      updateCaptionPreview();
      refreshMediaVariantControls();
      if (state.video) redrawVideo();
    }
    function addFiles(files) {
      if (state.busy || state.finished || state.uncertainPublish) return;
      const currentKeys = new Set(state.pending.map((item) => item.file.name + ':' + item.file.size + ':' + item.file.lastModified));
      for (const file of files) {
        if (!file.type.startsWith('image/')) { setStatus('Выберите файлы изображений.', true); continue; }
        if (file.size > MAX_IMAGE_BYTES) { setStatus('Слишком большой файл: ' + file.name + ' (максимум 50 МБ).', true); continue; }
        const key = file.name + ':' + file.size + ':' + file.lastModified;
        if (currentKeys.has(key)) continue;
        if(state.pending.length + Number(Boolean(state.video)) >= 10){setStatus('В публикации уже 10 вложений. Удалите ненужные, чтобы добавить другие.',true);break;}
        currentKeys.add(key);
        state.pending.push({ file, url: URL.createObjectURL(file), uploaded: false, remoteId: null });
        markDirty();
      }
      redrawPhotos();
    }
    function redrawVideo() {
      const host = root.querySelector('#qc-video-preview');
      host.replaceChildren();
      updateMissingFilesNotice();
      if (!state.video) { syncMediaInputs(); updateCaptionPreview(); refreshMediaVariantControls(); return; }
      const item = state.video;
      const card = document.createElement('div');
      card.className = 'qc-video-card';
      const preview = document.createElement('video');
      preview.controls = true;
      preview.muted = true;
      preview.playsInline = true;
      preview.preload = 'metadata';
      preview.src = item.url;
      preview.setAttribute('aria-label', 'Предпросмотр видео ' + item.file.name);
      const meta = document.createElement('div');
      meta.className = 'qc-video-meta';
      const title = document.createElement('strong');
      title.textContent = item.file.name;
      const size = document.createElement('span');
      const readableSize = item.file.size < 1024 * 1024
        ? (item.file.size / 1024).toFixed(1) + ' КБ'
        : (item.file.size / (1024 * 1024)).toFixed(1) + ' МБ';
      size.textContent = readableSize + ' · MP4' +
        (item.uploaded ? ' · загружено на сервер' : ' · ожидает сохранения');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Удалить видео';
      remove.setAttribute('aria-label', 'Удалить видео ' + item.file.name);
      remove.disabled = state.busy || state.finished || state.uncertainPublish;
      remove.addEventListener('click', async () => {
        if (state.busy || state.finished || state.uncertainPublish) return;
        if (item.uploaded && item.remoteId) {
          setBusy(true);
          try {
            const deleted = await request('/api/media/' + encodeURIComponent(item.remoteId), {
              method: 'DELETE', headers: { 'x-content-version': String(state.version) }
            });
            state.version = deleted.contentVersion;
          } catch (error) {
            setStatus(readableError(error), true);
            setBusy(false);
            return;
          }
          setBusy(false);
        }
        URL.revokeObjectURL(item.url);
        state.video = null;
        markDirty();
        redrawVideo();
      });
      const order = document.createElement('div');
      order.className = 'sp-image-order';
      const position = Math.min(item.position ?? state.pending.length, state.pending.length);
      order.innerHTML = '<button type="button" class="secondary" aria-label="Передвинуть видео раньше">←</button><span>' + (position + 1) + ' из ' + (state.pending.length + 1) + '</span><button type="button" class="secondary" aria-label="Передвинуть видео позже">→</button>';
      const moves = order.querySelectorAll('button');
      const locked = state.busy || state.finished || state.uncertainPublish;
      moves[0].disabled = !position || locked; moves[1].disabled = position === state.pending.length || locked;
      moves.forEach((button, index) => button.onclick = () => { if (state.busy || state.finished || state.uncertainPublish) return; item.position = position + (index ? 1 : -1); markDirty(); redrawVideo(); });
      const dimensions = document.createElement('span');
      preview.addEventListener('loadedmetadata', () => {
        if (!preview.videoWidth || !preview.videoHeight) return;
        const seconds = Number.isFinite(preview.duration) ? Math.round(preview.duration) : null;
        const duration = seconds === null ? '' : ' · ' + Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0');
        const ratio = preview.videoWidth / preview.videoHeight;
        const shape = Math.abs(ratio - 1) < .01 ? 'квадратное' : ratio > 1 ? 'горизонтальное' : 'вертикальное';
        dimensions.textContent = preview.videoWidth + ' × ' + preview.videoHeight + duration + ' · ' + shape;
      });
      meta.append(title, size, dimensions, order, remove);
      card.append(preview, meta);
      host.append(card);
      syncMediaInputs();
      updateCaptionPreview();
      refreshMediaVariantControls();
    }
    function addVideo(file) {
      if (state.story) { setStatus('В фотоисторию можно добавлять только изображения.', true); return; }
      if (!file || state.busy || state.finished || state.uncertainPublish) return;
      if (state.pending.length >= 10) { setStatus('Не более 10 вложений вместе с видео.', true); return; }
      if (state.video) {
        setStatus('Сначала удалите ранее выбранное видео.', true);
        return;
      }
      if (file.type !== 'video/mp4' || !file.name.toLowerCase().endsWith('.mp4') || !file.size) {
        setStatus('Выберите видео в формате MP4. Проверьте, что файл не пуст.', true);
        return;
      }
      state.video = { file, url: URL.createObjectURL(file), uploaded: false, remoteId: null };
      markDirty();
      redrawVideo();
      setStatus('Видео MP4 выбрано. Проверьте предпросмотр и сохраните черновик.');
    }
    function addSelection(files){
      if(!files.length)return;
      const movies=files.filter(f=>f.type==='video/mp4'&&/\.mp4$/i.test(f.name));
      const photos=files.filter(f=>f.type.startsWith('image/'));
      if(files.length!==movies.length+photos.length||files.some(f=>!f.size))
        return setStatus('Выберите непустые файлы изображений или видео MP4.',true);
      if(movies.length+Number(Boolean(state.video))>1)
        return setStatus('Можно добавить только одно видео. Выберите один MP4.',true);
      if(photos.some(f=>f.size>MAX_IMAGE_BYTES))
        return setStatus('Каждое фото должно быть не больше 50 МБ.',true);
      if(files.length+state.pending.length+Number(Boolean(state.video))>10)
        return setStatus('Можно выбрать до 10 вложений, включая одно видео MP4.',true);
      if(photos.length)addFiles(photos);
      if(movies.length)addVideo(movies[0]);
      setStatus('Проверьте вложения, выберите получателей и нажмите «Запланировать» или «Опубликовать сейчас».');
    }
    root.querySelector('#qc-video-file').addEventListener('change', (event) => {
      const file=event.currentTarget.files?.[0];
      event.currentTarget.value='';
      addVideo(file);
    });
    root.querySelector('#qc-files').addEventListener('change', (event) => {
      addFiles(Array.from(event.currentTarget.files || []));
      event.currentTarget.value = '';
    });
    const drop = root.querySelector('#qc-media');
    ['dragenter', 'dragover'].forEach((name) => drop.addEventListener(name, (event) => {
      event.preventDefault(); drop.classList.add('is-dragging');
    }));
    ['dragleave', 'drop'].forEach((name) => drop.addEventListener(name, (event) => {
      event.preventDefault(); drop.classList.remove('is-dragging');
      if (name === 'drop') addSelection(Array.from(event.dataTransfer?.files || []));
    }));
    // Paste is handled only while the composer is open. Text-only clipboard
    // data is left to the browser, so normal text editing is unaffected.
    // Do not read navigator.clipboard or request persistent clipboard access.
    root.addEventListener('paste', (event) => {
      const clipboard = event.clipboardData;
      if (!clipboard) return;
      let images = Array.from(clipboard.items || [])
        .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter(Boolean);
      if (!images.length) {
        images = Array.from(clipboard.files || [])
          .filter((file) => file.type.startsWith('image/'));
      }
      if (!images.length) return;
      event.preventDefault();
      event.stopPropagation();
      const before = state.pending.length;
      addFiles(images);
      const added = state.pending.length - before;
      if (added > 0) {
        setStatus('Из буфера обмена добавлено изображений: ' + added +
          '. Проверьте порядок и сохраните публикацию.');
      }
    }, { capture: true });
    root.querySelectorAll('input[name="qc-account"]').forEach((input) => input.addEventListener('change', () => {
      markDirty();
      refreshPreview();
    }));
    root.querySelector('#qc-select-all')?.addEventListener('click', () => {
      if (state.busy || state.finished || state.uncertainPublish) return;
      root.querySelectorAll('input[name="qc-account"]:not(:disabled)').forEach((input) => { input.checked = true; });
      markDirty();
      refreshPreview();
    });
    root.querySelector('#qc-select-none')?.addEventListener('click', () => {
      if (state.busy || state.finished || state.uncertainPublish) return;
      root.querySelectorAll('input[name="qc-account"]').forEach((input) => { input.checked = false; });
      markDirty();
      refreshPreview();
    });

    const reusableTypes={SNIPPET:'Фрагменты',CTA:'CTA',SIGNATURE:'Подписи',HASHTAG_SET:'Хэштеги'};
    function refreshReusableBlocks(){
      const projectId=root.querySelector('#qc-project').value;
      const picker=root.querySelector('#reusable-block-select');
      picker.innerHTML=Object.entries(reusableTypes).map(([type,label])=>{
        const rows=templates.filter(item=>item.projectId===projectId&&item.templateType===type);
        return rows.length?'<optgroup label="'+html(label)+'">'+rows.map(item=>'<option value="'+html(item.id)+'">'+html(item.name)+'</option>').join('')+'</optgroup>':'';
      }).join('')||'<option value="">Нет заготовок для этого проекта</option>';
      root.querySelector('#apply-reusable-block').disabled=!picker.value;
    }
    root.querySelector('#toggle-reusable-blocks').addEventListener('click',()=>{
      const picker=root.querySelector('#reusable-block-picker');picker.hidden=!picker.hidden;refreshReusableBlocks();
    });
    root.querySelector('#apply-reusable-block').addEventListener('click',()=>{
      const block=templates.find(item=>item.id===root.querySelector('#reusable-block-select').value&&item.projectId===root.querySelector('#qc-project').value&&reusableTypes[item.templateType]);
      if(!block||state.busy)return;
      richEditor.insertDocument(block.bodyRich);root.querySelector('#reusable-block-picker').hidden=true;richEditor.focus();
    });
    function syncScheduleField(){
      root.querySelector('#qc-date-field').hidden=root.querySelector('#qc-mode').value!=='AT';
      root.querySelector('#qc-schedule').textContent=root.querySelector('#qc-mode').value==='QUEUE'?'В очередь':'Запланировать';
    }
    root.querySelector('#qc-mode').addEventListener('change',()=>{
      state.scheduleMode=root.querySelector('#qc-mode').value;syncScheduleField();showTimezone();markDirty();
    });
    root.querySelector('#qc-name').addEventListener('input',markDirty);
    root.querySelector('#qc-project-targets')?.addEventListener('click',()=>{
      if(state.busy||state.finished||state.uncertainPublish)return;
      const ids=new Set(state.projects.find(project=>project.id===root.querySelector('#qc-project').value)?.defaultTargetAccountIds||[]);
      root.querySelectorAll('input[name="qc-account"]').forEach(input=>input.checked=!input.disabled&&ids.has(input.value));
      markDirty();refreshPreview();
    });
    refreshReusableBlocks();syncScheduleField();
    root.querySelector('#qc-project').addEventListener('change', () => {
      state.restoredScheduleTimezone = null;
      refreshReusableBlocks();
      markDirty();
      showTimezone();
    });
    root.querySelector('#qc-datetime').addEventListener('change', markDirty);
    root.querySelector('#qc-ambiguous').addEventListener('change', markDirty);
    refreshPreview();
    showTimezone();
    redrawVideo();
    root.querySelector('#qc-close').addEventListener('click', dispose);
    root.querySelector('#qc-skip-recovered-media').addEventListener('click', () => {
      if (state.busy || state.finished || state.uncertainPublish) return;
      if (!window.confirm('Вы больше не хотите добавлять прежние фотографии? Публикация будет без них.')) return;
      state.recoveryRequiredFiles = 0;
      updateMissingFilesNotice();
      markDirty();
      setStatus('Подтверждено: продолжить без фотографий из предыдущей сессии.');
    });
    root.querySelector('#qc-skip-recovered-video').addEventListener('click', () => {
      if (state.busy || state.finished || state.uncertainPublish) return;
      if (!window.confirm('Вы отказываетесь от видео из прежней вкладки? Публикация будет без него.')) return;
      state.recoveryRequiresVideo = false;
      updateMissingFilesNotice();
      markDirty();
      syncMediaInputs();
      setStatus('Подтверждено: продолжить без видео из предыдущей сессии.');
    });
    root.querySelector('#qc-connect')?.addEventListener('click', (event) => {
      event.preventDefault();
      if (state.busy) return;
      if (state.dirty && !window.confirm('Есть несохранённые изменения. Перейти к подключению соцсетей и потерять их?')) return;
      window.location.assign('/socials');
    });

    function snapshotOperation(action, chosen) {
      const projectId = root.querySelector('#qc-project').value;
      const mode = action === 'schedule' ? (state.scheduleMode==='QUEUE'?'QUEUE':'AT') : action === 'save' ? state.scheduleMode : 'MANUAL';
      const scheduledAtLocal = root.querySelector('#qc-datetime').value;
      const ambiguousOffset = root.querySelector('#qc-ambiguous').value;
      return Object.freeze({
        exactScheduledAt: options.scheduledAt && scheduledAtLocal === state.prefilledLocal ? options.scheduledAt : null,
        action, mode, projectId, scheduledAtLocal, ambiguousOffset, story: state.story,
        title:root.querySelector('#qc-name').value.trim(),
        requiresQueueToAt:Boolean(state.savedId&&state.savedScheduleMode==='QUEUE'&&mode==='AT'),
        scheduleTimezone: mode === 'AT'
          ? (state.savedId && state.savedScheduleMode === 'AT' && state.scheduleTimezone
            ? state.scheduleTimezone : (state.restoredScheduleTimezone || projectTimezone(projectId)))
          : null,
        body: text.value.trim(), bodyRich: richEditor.getDocument(),
        accountIds: Object.freeze(chosen.map((account) => account.id)),
        variants: Object.freeze(chosen.filter((account) => state.variantEdits.has(account.id))
          .map((account) => Object.freeze({
            accountId: account.id, text: state.variantEdits.get(account.id)
          }))),
        mediaPlans: Object.freeze(chosen.filter((account) => state.mediaEdits.has(account.id))
          .map((account) => Object.freeze({
            accountId: account.id,
            mediaIds: Array.isArray(state.mediaEdits.get(account.id))
              ? Object.freeze([...state.mediaEdits.get(account.id)]) : null
          }))),
        images: Object.freeze([...state.pending]),
        video: state.video
      });
    }

    function createPayload(projectId, operation) {
      const payload = {
        projectId, title: operation.title || (operation.story ? 'Фотоистория VK' : titleFromText(operation.body)), body: operation.body,
        bodyRich: operation.bodyRich,
        ...(operation.story ? { targetAccountIds: operation.accountIds } : {}),
        contentFormat: operation.story ? 'VK_STORY' : operation.images.length || operation.video ? 'MEDIA' : 'TEXT_ONLY',
        scheduleMode: operation.mode
      };
      if(operation.requiresQueueToAt)payload.confirmQueueToAt=true;
      if (operation.mode === 'AT') {
        if (!operation.scheduledAtLocal) throw new Error('Укажите дату и время публикации.');
        if(operation.exactScheduledAt)payload.scheduledAt=operation.exactScheduledAt;
        else payload.scheduledAtLocal = operation.scheduledAtLocal;
        payload.scheduleTimezone = operation.scheduleTimezone || 'UTC';
        if (operation.ambiguousOffset) payload.ambiguousOffset = operation.ambiguousOffset;
      }
      return payload;
    }

    async function ensureProject(operation) {
      if (operation.projectId) return operation.projectId;
      const created = await request('/api/projects', {
        method: 'POST', body: JSON.stringify({ name: 'Мои публикации', slug: 'my-publications' })
      });
      state.projects.push(created);
      // The project is an internal scope; never ask the operator to create it manually.
      const select = root.querySelector('#qc-project');
      select.innerHTML = '<option value="' + html(created.id) + '">Мои публикации</option>';
      showTimezone();
      return created.id;
    }

    async function persistDraft(operation) {
      const projectId = await ensureProject(operation);
      const payload = createPayload(projectId, operation);
      if (!state.savedId) {
        // If the create response is lost, do not repeat blindly: the server may
        // have committed the draft. The operator can inspect /content safely.
        // Session marker must be durable before the network operation starts.
        // A reload while POST is still pending may leave a committed server draft.
        if (!recovery?.saveUncertain()) {
          throw new Error('Временное хранилище браузера недоступно. Отправка остановлена для защиты от дублирования.');
        }
        let created;
        try {
          created = await request('/api/posts', { method: 'POST', body: JSON.stringify(payload) });
        } catch (error) {
          const rejected = Number.isInteger(error?.httpStatus) &&
            error.httpStatus >= 400 && error.httpStatus < 500 && ![408, 429].includes(error.httpStatus);
          state.uncertainPublish = !rejected;
          if (rejected) {
            recovery.saveLocalDraft({
              body: operation.body, bodyRich:operation.bodyRich, title:operation.title,scheduleMode:operation.mode, projectId: operation.projectId,
              scheduledAtLocal: operation.scheduledAtLocal,
              scheduleTimezone: operation.scheduleTimezone,
              ambiguousOffset: operation.ambiguousOffset,
              story: operation.story, accountIds: operation.accountIds, photoCount: operation.images.length,
              variants: operation.variants,
              videoRequired: Boolean(operation.video || state.recoveryRequiresVideo)
            });
          } else {
            recovery.saveUncertain();
          }
          throw new Error('Не удалось подтвердить создание черновика. Проверьте список публикаций, чтобы избежать дубля. ' + readableError(error));
        }
        state.savedId = created.id;
        state.version = created.content_version;
        recovery?.saveServerDraft(created.id);
      } else {
        const updated = await request('/api/posts/' + encodeURIComponent(state.savedId), {
          method: 'PATCH', body: JSON.stringify({ ...payload, expectedContentVersion: state.version })
        });
        state.version = updated.contentVersion;
      }
      state.scheduleMode = operation.mode;
      state.savedScheduleMode=operation.mode;
      state.scheduleTimezone = operation.scheduleTimezone;
      const updatedTargets = await request('/api/posts/' + encodeURIComponent(state.savedId) + '/targets', {
        method: 'PUT',
        body: JSON.stringify({ accountIds: operation.accountIds, expectedContentVersion: state.version })
      });
      state.version = updatedTargets.contentVersion;
      const appliedIds = Array.isArray(updatedTargets.targets)
        ? updatedTargets.targets.filter((target) => target.enabled).map((target) => target.account_id)
        : null;
      if (!appliedIds || appliedIds.length !== operation.accountIds.length ||
          appliedIds.some((id) => !operation.accountIds.includes(id))) {
        throw new Error('Сохранённые получатели отличаются от подтверждённых. Отправка остановлена.');
      }

      const nextOrder = [];
      state.lastDeduplicatedCount = 0;
      for (const item of operation.images) {
        if (!item.uploaded) {
          setStatus('Загружаю: ' + item.file.name);
          const data = new FormData();
          data.set('file', item.file);
          const saved = await request('/api/posts/' + encodeURIComponent(state.savedId) + '/media', {
            method: 'POST', body: data, headers: { 'x-content-version': String(state.version) }
          });
          item.remoteId = saved.id;
          item.uploaded = true;
          state.version = saved.contentVersion;
        }
        if (!item.remoteId) throw new Error('Не удалось подтвердить загрузку изображения.');
        if (nextOrder.includes(item.remoteId)) {
          // A confirmed duplicate consumes one of the original lost-file slots.
          // If a later media upload fails, a retry must remain possible even
          // though the server has normalized two files into a single media ID.
          state.recoveryRequiredFiles = Math.max(0, state.recoveryRequiredFiles - 1);
          // The server deduplicates identical normalized image bytes, not file names.
          // Keep one local card per persisted media ID so order/delete stay consistent.
          const index = state.pending.indexOf(item);
          if (index !== -1) state.pending.splice(index, 1);
          URL.revokeObjectURL(item.url);
          state.lastDeduplicatedCount += 1;
          continue;
        }
        nextOrder.push(item.remoteId);
      }
      if (operation.video && !operation.video.uploaded) {
        // A completed MP4 POST may have a lost response; never retry it blindly.
        if (!recovery?.saveServerDraft(state.savedId)) {
          throw new Error('Не удалось сохранить защитную запись загрузки MP4. Операция остановлена.');
        }
        setStatus('Загружаю видео: ' + operation.video.file.name);
        const data = new FormData();
        data.set('file', operation.video.file);
        let uploaded;
        try {
          uploaded = await request('/api/posts/' + encodeURIComponent(state.savedId) + '/video', {
            method: 'POST', body: data, headers: { 'x-content-version': String(state.version) }
          });
        } catch (error) {
          if (!Number.isInteger(error?.httpStatus) || error.httpStatus >= 500 ||
              [408, 429].includes(error.httpStatus)) {
            state.uncertainPublish = true;
            throw new Error('Результат загрузки MP4 неизвестен. Проверьте публикацию и вложения перед повтором: ' +
              readableError(error));
          }
          throw error;
        }
        operation.video.remoteId = uploaded.id;
        operation.video.uploaded = true;
        state.version = uploaded.contentVersion;
        redrawVideo();
      }
      if (operation.video?.remoteId) nextOrder.splice(Math.min(operation.video.position ?? nextOrder.length, nextOrder.length), 0, operation.video.remoteId);
      if (nextOrder.join('\u0000') !== state.remoteMediaOrder.join('\u0000')) {
        const reordered = await request('/api/posts/' + encodeURIComponent(state.savedId) + '/media-order', {
          method: 'PUT',
          body: JSON.stringify({ mediaIds: nextOrder, expectedContentVersion: state.version })
        });
        state.version = reordered.contentVersion;
        state.remoteMediaOrder = [...nextOrder];
      }
      state.recoveryRequiresVideo = false;
      // The transient recovery requirement protects only the initial rebuild
      // of a lost local media selection. Once all files are persisted, any
      // server deduplication or later explicit deletion must not revive it.
      state.recoveryRequiredFiles = 0;
      updateMissingFilesNotice();
      // Apply staged target-specific text to the exact selected account IDs.
      // Only the existing versioned target-override API may change renditions;
      // the main text remains canonical, other recipients inherit it.
      for (const variant of operation.variants) {
        const target = updatedTargets.targets.find((item) =>
          item.enabled && item.account_id === variant.accountId);
        if (!target?.id) throw new Error('Не удалось сопоставить аккаунт с целью публикации.');
        const applied = state.variantApplied.get(variant.accountId);
        if ((!applied && variant.text === null) ||
            (applied && applied.targetId === target.id && applied.text === variant.text)) continue;
        const update = await request('/api/posts/' + encodeURIComponent(state.savedId) +
          '/targets/' + encodeURIComponent(target.id) + '/text', {
          method: 'PATCH', body: JSON.stringify({
            text: variant.text,
            expectedContentVersion: state.version
          })
        });
        state.version = update.contentVersion;
        state.variantApplied.set(variant.accountId, { text: variant.text, targetId: target.id });
      }

      // D3b1b: patch only the exact selected recipient's canonical media IDs.
      // The endpoint handles content version, READY invalidation and role
      // validation; unmodified accounts inherit the original order.
      for (const plan of operation.mediaPlans) {
        const target = updatedTargets.targets.find((item) =>
          item.enabled && item.account_id === plan.accountId);
        if (!target?.id) throw new Error('Не удалось сопоставить аккаунт для медиаплана.');
        const current = state.mediaApplied.get(plan.accountId);
        const same = current && current.targetId === target.id &&
          JSON.stringify(current.mediaIds) === JSON.stringify(plan.mediaIds);
        if (same || (!current && plan.mediaIds === null)) continue;
        const result = await request('/api/posts/' + encodeURIComponent(state.savedId) +
          '/targets/' + encodeURIComponent(target.id) + '/media-plan', {
          method: 'PATCH', body: JSON.stringify({
            mediaIds: plan.mediaIds,
            expectedContentVersion: state.version
          })
        });
        state.version = result.contentVersion;
        state.mediaApplied.set(plan.accountId, { targetId: target.id,
          mediaIds: plan.mediaIds === null ? null : [...plan.mediaIds] });
      }
      return state.savedId;
    }

    async function execute(action) {
      if (state.busy || state.uncertainPublish || state.finished) return;
      const chosen = checkedAccounts();
      const operation = snapshotOperation(action, chosen);
      if (operation.story && (!chosen.length || !chosen.every(allowsStory) || !operation.images.length ||
          operation.video || operation.body || operation.mediaPlans.length || operation.variants.length)) {
        setStatus('Выберите сообщество VK и добавьте кадры истории без видео и подписи.', true);
        return;
      }
      // Prevent stale plans after a global photo deletion before any mutation.
      const availableMediaIds = new Set(operation.images.map((item) => item.remoteId).filter(Boolean));
      for (const plan of operation.mediaPlans) {
        if (plan.mediaIds !== null &&
            (!plan.mediaIds.length || plan.mediaIds.some((id) => !availableMediaIds.has(id)))) {
          setStatus('Для одного из аккаунтов изменился набор фотографий. Уточните его выбор или верните общий порядок.', true);
          return;
        }
      }
      if (state.recoveryRequiredFiles > state.pending.length) {
        updateMissingFilesNotice();
        setStatus('Снова приложите фотографии или подтвердите продолжение без них.', true);
        return;
      }
      if (state.recoveryRequiresVideo && !operation.video) {
        updateMissingFilesNotice();
        setStatus('Снова выберите MP4 или явно подтвердите отказ от прежнего видео.', true);
        return;
      }
      if (!operation.body && !operation.images.length && !operation.video) {
        setStatus('Добавьте текст, фотографии или MP4.', true);
        text.focus();
        return;
      }
      if (action !== 'save' && !operation.accountIds.length) {
        setStatus('Выберите хотя бы одно подключение.', true); return;
      }
      if (action === 'schedule' && operation.mode==='AT' && !operation.scheduledAtLocal) {
        root.querySelector('#qc-mode').value='AT';state.scheduleMode='AT';syncScheduleField();
        root.querySelector('.qc-advanced').open = true;
        setStatus('Чтобы запланировать, укажите дату и время в дополнительных настройках.', true);
        root.querySelector('#qc-datetime').focus();
        return;
      }
      if(operation.requiresQueueToAt&&!window.confirm('Преобразовать публикацию из очереди в точное время?'))return;
      if (action !== 'save') {
        const what = action === 'send' ? 'Опубликовать сейчас' : operation.mode==='QUEUE' ? 'Подготовить публикацию для автоматической очереди' : 'Запланировать публикацию';
        if (!window.confirm(what + (operation.story ? ' · История VK, кадров ' + operation.images.length : '') + ' в ' + chosen.length + ' выбранных подключениях?\n\n' +
          chosen.map(accountLabel).join('\n') + '\n\nПроверьте текст и фотографии.')) return;
      }
      clearPreflightIssues();
      clearPlatformPreview();
      setBusy(true);
      let phase = 'persist';
      try {
        setStatus('Сохраняю публикацию…');
        const id = await persistDraft(operation);
        // All draft, target and media mutations are confirmed at this point.
        // A later READY rejection must not pretend these changes were lost.
        state.dirty = false;
        if (action !== 'save') {
          // A preceding Save clears its old recovery record. Restore the
          // durable server-draft guard before READY/schedule/publish operations.
          // A tab refresh or lost /publish-now response cannot silently bypass
          // reconciliation and cause a duplicate public post.
          if (!recovery?.saveServerDraft(id)) {
            throw new Error('Не удалось сохранить защитную запись операции. Публикация остановлена во избежание дублирования.');
          }
          setStatus('Проверяю права и форматы для выбранных площадок…');
          phase = 'ready';
          const ready = await request('/api/posts/' + encodeURIComponent(id) + '/ready', {
            method: 'POST', body: JSON.stringify({ expectedContentVersion: state.version })
          });
          state.version = ready.contentVersion;
          if (action === 'send') {
            phase = 'publish';
            setStatus('Отправляю на выбранные площадки…');
            // Once POST starts, an HTTP timeout is ambiguous. Never send twice automatically.
            state.uncertainPublish = true;
            const sent = await request('/api/posts/' + encodeURIComponent(id) + '/publish-now', { method: 'POST' });
            state.uncertainPublish = false;
            state.dirty = false;
            state.finished = true;
            setStatus('Публикация обработана: ' + (sent.post?.status || 'статус уточняется') +
              '. Откройте список публикаций для результатов по каждой площадке.');
          } else {
            state.dirty = false;
            state.finished = true;
            setStatus(operation.mode==='QUEUE'?'Публикация готова для автоматических правил очереди.':'Публикация запланирована. Её статус можно проверить в списке публикаций.');
          }
        } else {
          state.dirty = false;
          setStatus('Черновик сохранён со всеми выбранными медиафайлами и получателями.' +
            (state.lastDeduplicatedCount ? ' Одинаковые изображения объединены: ' + state.lastDeduplicatedCount + '.' : ''));
        }
        recovery?.clear();
        root.querySelector('#qc-recovery-note').textContent = '';
        root.querySelector('#qc-close').textContent = '×';
        root.querySelector('#qc-close').setAttribute('aria-label', 'Закрыть редактор');
        refreshMediaVariantControls();
      } catch (error) {
        // Only an explicit per-account preflight 409 with structured ERROR
        // issues proves READY refused before any external publish attempt.
        // A bare 409 can also mean PUBLISHING/PUBLISHED or version conflict,
        // and must NOT retire a recovery marker without reconciliation.
        // Keep the marker for HTTP 5xx, 408/429, transport failures, media
        // ambiguity and every publish-now request.
        if (phase === 'ready' && !state.uncertainPublish &&
            error?.httpStatus === 409 && Array.isArray(error?.preflightIssues) &&
            error.preflightIssues.some((issue) => issue?.severity === 'error')) {
          recovery?.clear();
        }
        if (state.uncertainPublish && !state.savedId) {
          root.querySelector('#qc-recovery-warning').classList.add('is-visible');
        }
        const hasTargetFailures = showPreflightIssues(error?.preflightIssues);
        const explanation = hasTargetFailures
          ? 'Проверка готовности не пройдена. Исправьте ошибки аккаунтов ниже.'
          : readableError(error);
        setStatus(explanation + (state.savedId ? ' Черновик сохранён: откройте список публикаций при необходимости.' : ''), true);
      } finally {
        setBusy(false);
      }
    }

    root.querySelector('#qc-save').addEventListener('click', () => execute('save'));
    root.querySelector('#qc-schedule').addEventListener('click', () => execute('schedule'));
    root.querySelector('#qc-send').addEventListener('click', () => execute('send'));

    root.querySelector('#qc-start-new').addEventListener('click', () => {
      if (!state.uncertainPublish || state.busy) return;
      if (!window.confirm('Вы проверили список публикаций и убедились, что новый материал не дублирует уже сохранённый? Начать новый материал?')) return;
      recovery?.clear();
      state.uncertainPublish = false;
      root.querySelector('#qc-recovery-warning').classList.remove('is-visible');
      setBusy(false);
      setStatus('Начат новый материал. Предыдущий черновик не изменён.');
      text.focus();
    });
    if(options.scheduleMode === 'AT' && options.scheduledAt){
      const zone=projectTimezone(root.querySelector('#qc-project').value);
      const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(options.scheduledAt));
      const part=type=>parts.find(item=>item.type===type)?.value;
      const local=part('year')+'-'+part('month')+'-'+part('day')+'T'+part('hour')+':'+part('minute');
      root.querySelector('#qc-datetime').value=local;
      state.prefilledLocal=local;state.scheduleMode='AT';state.restoredScheduleTimezone=zone;
      root.querySelector('#qc-mode').value='AT';syncScheduleField();root.querySelector('.qc-dialog').dataset.exactScheduledAt=options.scheduledAt;
      root.querySelector('.qc-advanced').open=true;showTimezone();
    }
    const previous = recovery?.read();
    if (previous?.kind === 'local') {
      if (window.confirm('Есть незавершённая публикация в этой вкладке. Восстановить текст и получателей?' +
          (previous.photoCount ? '\\nФотографии потребуется добавить заново.' : '') +
          (previous.videoRequired ? '\\nMP4 потребуется выбрать заново.' : ''))) {
        if(previous.bodyRich)richEditor.setDocument(previous.bodyRich);
        else text.value = typeof previous.body === 'string' ? previous.body : '';
        const project = root.querySelector('#qc-project');
        if ([...project.options].some((option) => option.value === previous.projectId)) project.value = previous.projectId;
        const datetime = root.querySelector('#qc-datetime');
        if (typeof previous.scheduledAtLocal === 'string') datetime.value = previous.scheduledAtLocal;
        if (['earlier', 'later'].includes(previous.ambiguousOffset)) {
          root.querySelector('#qc-ambiguous').value = previous.ambiguousOffset;
        }
        state.story = previous.story === true;
        showKind();
        const validIds = new Set(Array.isArray(previous.accountIds) ? previous.accountIds : []);
        root.querySelectorAll('input[name="qc-account"]').forEach((input) => {
          input.checked = !input.disabled && validIds.has(input.value);
        });
        root.querySelector('#qc-name').value=typeof previous.title==='string'?previous.title:'';
        state.scheduleMode=['MANUAL','AT','QUEUE'].includes(previous.scheduleMode)?previous.scheduleMode:(previous.scheduledAtLocal?'AT':'MANUAL');
        root.querySelector('#qc-mode').value=state.scheduleMode;syncScheduleField();refreshReusableBlocks();
        state.dirty = true;
        if (typeof previous.scheduleTimezone === 'string' && previous.scheduleTimezone) {
          try {
            new Intl.DateTimeFormat('en-US', { timeZone: previous.scheduleTimezone });
            state.restoredScheduleTimezone = previous.scheduleTimezone;
          } catch {
            root.querySelector('#qc-recovery-note').textContent =
              'Часовой пояс не удалось восстановить. Проверьте расписание перед отправкой.';
          }
        }
        state.recoveryRequiredFiles = Math.max(0, Number(previous.photoCount) || 0);
        state.recoveryRequiresVideo = Boolean(previous.videoRequired);
        state.variantEdits.clear();
        if (Array.isArray(previous.variants)) {
          for (const variant of previous.variants) {
            if (validIds.has(variant.accountId) &&
                (variant.text === null || typeof variant.text === 'string')) {
              state.variantEdits.set(variant.accountId, variant.text);
            }
          }
        }
        updateMissingFilesNotice();
        syncMediaInputs();
        refreshPreview();
        showTimezone();
        setStatus(previous.photoCount
          ? 'Текст и получатели восстановлены. Добавьте фотографии заново перед публикацией.'
          : previous.videoRequired
            ? 'Текст и получатели восстановлены. Снова выберите MP4 перед публикацией.'
            : 'Восстановлены текст, получатели и настройки времени.');
      } else {
        recovery.clear();
      }
    } else if (previous?.kind === 'server-draft' || previous?.kind === 'uncertain') {
      state.uncertainPublish = true;
      root.querySelector('#qc-recovery-warning').classList.add('is-visible');
      setBusy(false);
      setStatus('Обнаружена незавершённая серверная операция. Сначала проверьте список публикаций.', true);
    }
    mountComposerAi({
      host:textHost, request, getText:()=>text.value,
      locked:()=>state.busy || state.finished || state.uncertainPublish,
      append(value) {
        const before = richEditor.getDocument();
        const extra = plainTextToRichDocument(value);
        richEditor.setDocument(text.value.trim()
          ? {...before,content:[...before.content,...extra.content]} : extra);
        richEditor.focus();
      }
    });
    showKind();
    textReady=true;
    if(options.assistantMaterial && !previous && !state.savedId && !text.value && !state.dirty){
      const {text:copy,file}=options.assistantMaterial;
      if(copy)richEditor.setDocument(plainTextToRichDocument(copy));
      if(file?.type==='video/mp4' && file.size && file.name.endsWith('.mp4')){
        state.video={file,url:URL.createObjectURL(file),uploaded:false,remoteId:null};
        redrawVideo();
      }else if(file)addFiles([file]);
      markDirty();refreshPreview();
      setStatus('Материал из чата. Проверьте вложения, выберите получателей и время.');
    } else if(options.assistantMaterial) {
      setStatus('В редакторе уже есть материал. Передача из чата отменена, чтобы сохранить вашу работу.',true);
    }
    if(options.initialFiles?.length){
      if(previous||state.savedId||state.dirty||state.uncertainPublish){
        setStatus('Восстановлен прежний материал. Файлы не добавлены. Проверьте его и выберите файлы заново.',true);
      }else addSelection(options.initialFiles);
    }
    text.focus();
  } catch (error) {
    if (overlay.isConnected) {
      const message = overlay.querySelector('.qc-loading');
      if (message) {
        message.textContent = 'Не удалось открыть редактор: ' + readableError(error);
        message.classList.add('is-error');
      }
    }
  }
}

document.addEventListener('click', (event) => {
  const button = event.target instanceof Element
    ? event.target.closest('#quick-compose-nav, #quick-new-post, #dashboard-quick-new-post') : null;
  if (!button) return;
  event.preventDefault();
  openQuickComposer();
});

window.PublikatorQuickComposer = { open: openQuickComposer };
