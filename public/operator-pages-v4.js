import { statusLabel } from './presentation-labels.js';
import { mountRichTextEditor, plainTextToRichDocument } from './rich-text-editor-v1.js';
import { socialCredentialFields, socialCredentialsFromForm, syncVkDestinationFields, verifiedSocialCredentialsFromTest, verifiedVkCommunityKeyFromInspection, vkCommunityTokenNotice } from './social-credentials.js';

const operatorView = document.querySelector('#view');
const operatorTitle = document.querySelector('#page-title');
const operatorApp = document.querySelector('#app');
let operatorRouting = false;
let operatorInitialRouted = false;
let operatorSourceFile = null;
let operatorSourcePreview = null;
let operatorSourcePreviewId = '';

async function operatorApi(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body === undefined || options.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      ...(options.headers || {})
    }
  });
  const payload = response.status === 204 ? null : await response.json().catch(() => ({}));
  if (response.status === 401) {
    window.location.reload();
    throw new Error('Требуется вход');
  }
  if (!response.ok) {
    const error = new Error(payload?.error || `HTTP ${response.status}`);
    error.diagnosticId = typeof payload?.diagnosticId === 'string' ? payload.diagnosticId : null;
    error.diagnosticCode = typeof payload?.diagnosticCode === 'string' ? payload.diagnosticCode : null;
    error.httpStatus = response.status;
    throw error;
  }
  return payload;
}

function operatorEsc(value = '') {
  return String(value).replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
}

// Displays a useful error without copying credentials into HTML, URLs or the journal.
// The server stores only the diagnostic ID, classification and operation metadata.
function showSocialConnectionError(target, error, platform, operation) {
  const serverId = typeof error?.diagnosticId === 'string' ? error.diagnosticId : '';
  // No server diagnostic ID means the exception may have come from local form
  // validation or transport code. Never copy an arbitrary exception string,
  // since a library can include the entered token or request URL in it.
  const receivedHttpResponse = Number.isInteger(error?.httpStatus);
  const message = serverId
    ? (error instanceof Error ? error.message : String(error))
    : receivedHttpResponse
      ? 'Сервер ответил ошибкой, но не предоставил безопасную диагностику. Повторите проверку и сообщите время ошибки разработчику.'
      : 'Сервер не ответил. Проверьте соединение с Publikator и повторите попытку.';
  const code = serverId
    ? (typeof error?.diagnosticCode === 'string' ? error.diagnosticCode : 'UNCLASSIFIED_SERVER_ERROR')
    : receivedHttpResponse ? 'HTTP_ERROR_WITHOUT_DIAGNOSTIC_ID' : 'NO_HTTP_RESPONSE';
  const missingIdText = receivedHttpResponse
    ? 'не предоставлен сервером'
    : 'не создан — HTTP-ответ не получен';
  const status = Number.isInteger(error?.httpStatus) ? `HTTP ${error.httpStatus}` : 'Нет HTTP-ответа';
  const at = new Date().toISOString();
  const report = [
    `Время: ${at}`, `Площадка: ${platform}`, `Операция: ${operation}`,
    `Статус: ${status}`, `Код: ${code}`,
    `ID диагностики: ${serverId || missingIdText}`,
    `Сообщение: ${message}`
  ].join('\n');
  const hint = platform === 'vk'
    ? 'Если проверка не прошла, ключ VK можно сохранить выключенным. Это не разрешает публикацию.'
    : 'В установленной версии сохранение требует успешной проверки. Ошибка серверного запроса фиксируется в журнале событий.';
  target.innerHTML = `<div class="operator-result error" role="alert">
    <strong>Не удалось выполнить ${operatorEsc(operation)}.</strong>
    <div>${operatorEsc(message)}</div>
    <div class="small">Код: <strong>${operatorEsc(code)}</strong> · ${operatorEsc(status)}</div>
    <div class="small">ID диагностики: <strong>${operatorEsc(serverId || missingIdText)}</strong></div>
    <div class="small muted">${operatorEsc(hint)}</div>
    <button class="secondary operator-copy-social-diagnostic" type="button">Копировать диагностику без ключей</button>
  </div>`;
  const copy = target.querySelector('.operator-copy-social-diagnostic');
  copy?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(report);
      copy.textContent = 'Диагностика скопирована';
    } catch {
      copy.textContent = 'Копирование недоступно — используйте ID диагностики';
    }
  });
}

const OPERATOR_PLATFORM = {
  telegram: { label: 'Telegram', note: 'Бот публикует в конкретный канал или чат.' },
  vk: { label: 'VK', note: 'Публикация идёт на личную страницу или в сообщество.' },
  max: { label: 'MAX', note: 'Бот публикует в конкретный чат или канал.' },
  instagram: { label: 'Instagram', note: 'Публикация в профессиональный аккаунт Instagram.' }
};

const VK_METHOD_STATE_LABEL = {
  CONFIRMED: 'Подтверждено',
  DENIED: 'Метод отказал',
  UNAVAILABLE: 'Не удалось проверить',
  NOT_CHECKED: 'Не проверялось',
  NOT_IMPLEMENTED: 'Не реализовано в Publikator'
};

function vkCapabilityCard(checked) {
  const details = checked?.details || {};
  const methods = Array.isArray(details.methods) ? details.methods : [];
  const permissions = Array.isArray(details.permissions) ? details.permissions : [];
  const owner = String(details.authenticatedUserName || (details.authKind === 'COMMUNITY' ? checked?.identity || '' : '')).trim();
  const destinationParts = [
    details.destinationKind ? `Тип: ${details.destinationKind}` : '',
    details.destinationName ? `Название: ${details.destinationName}` : '',
    details.destinationId ? `ID: ${details.destinationId}` : '',
    details.destinationStatus ? `Статус: ${details.destinationStatus}` : ''
  ].filter(Boolean);
  const ownershipNote = details.destinationKind === 'COMMUNITY' && details.destinationOwnershipConfirmed === false
    ? '<div class="small muted">Чтение данных группы не доказывает владение ею и не подтверждает право публикации.</div>'
    : '';
  const methodRows = methods.length
    ? `<ul>${methods.map((item) => `<li><strong>${operatorEsc(item.method)}</strong> — ${operatorEsc(VK_METHOD_STATE_LABEL[item.state] || item.state)}<div class="small muted">${operatorEsc(item.reason || '')}</div></li>`).join('')}</ul>`
    : '<div class="small muted">Отдельные методы ещё не проверялись.</div>';
  const keyState = details.keyValidity === 'CONFIRMED' ? 'Действительность ключа подтверждена' : 'Действительность ключа не подтверждена';
  const publishState = details.textPublishReady === true
    ? details.photoPublishReady === true
      ? 'Текст, фото и карусель: доступны. Фото загружает пользовательский ключ, пост отправляет ключ сообщества.'
      : `Текст: доступен для сообщества. Фото и карусель: ${details.photoSetupError || 'добавьте пользовательский ключ загрузки'}.`
    : details.publishReady === true
    ? 'Текущий wall-photo путь Publikator готов к сохранению как активное подключение.'
    : 'Публикация не включается: ключ можно сохранить выключенным и повторить проверку позже.';
  const permissionText = permissions.length
    ? permissions.join(', ')
    : details.authKind === 'USER'
      ? 'VK не вернул отдельный подтверждённый список permissions для USER key в этой проверке.'
      : 'Permissions не подтверждены.';
  return `<div class="operator-result ${details.publishReady === true ? 'ok' : ''}">
    <strong>${operatorEsc(keyState)}</strong><br>
    Тип ключа: <strong>${operatorEsc(details.authKind || 'не определён')}</strong>
    ${owner ? `<br>Владелец / identity: <strong>${operatorEsc(owner)}</strong>` : ''}
    <br>Permissions: <strong>${operatorEsc(permissionText)}</strong>
    <hr>
    <strong>Адресат</strong><br>${operatorEsc(destinationParts.join(' · ') || checked?.destination || 'не подтверждён')}
    ${ownershipNote}
    <hr>
    <strong>Методы</strong>
    ${methodRows}
    <div><strong>${operatorEsc(publishState)}</strong></div>
  </div>`;
}

function maxCapabilityCard(profile) {
  const semantic = profile?.semantic || {};
  const credential = semantic.credential || {};
  const destination = semantic.destination || {};
  const readiness = semantic.publicationReadiness || {};
  const validity = { CONFIRMED: 'действителен', INVALID: 'недействителен', UNAVAILABLE: 'проверка недоступна', UNKNOWN: 'не подтверждён' };
  const ready = ['TEXT', 'IMAGE', 'CAROUSEL'].some((format) => readiness[format]?.state === 'READY');
  const formats = [['TEXT', 'Текст'], ['IMAGE', 'Фото'], ['CAROUSEL', 'Альбом']]
    .map(([format, label]) => `${label}: ${readiness[format]?.state === 'READY' ? 'доступно' : 'не подтверждено'}`).join(' · ');
  const remedies = (semantic.remediation || []).map((item) =>
    `<p><strong>${operatorEsc(item.title)}</strong><br>${operatorEsc(item.explanation)}</p>`).join('');
  const methods = (semantic.methods || []).map((item) =>
    `<li>${operatorEsc(item.method)}: ${operatorEsc(item.state)}${item.machineCode ? ' · ' + operatorEsc(item.machineCode) : ''} — ${operatorEsc(item.reason)}</li>`).join('');
  return `<div class="operator-result ${ready ? 'ok' : ''}" role="status">
    <strong>Ключ сохранён. Публикация ${ready ? 'доступна' : 'пока недоступна'}.</strong><br>
    Токен: ${operatorEsc(validity[credential.validity] || 'не проверен')}${credential.identity ? ' · ' + operatorEsc(credential.identity) : ''}<br>
    Чат: ${operatorEsc(destination.id || 'не подтверждён')} · ${operatorEsc(destination.role || 'роль не подтверждена')}<br>
    ${operatorEsc(formats)}${remedies}
    <details><summary>Подробности проверки</summary><ul>${methods}</ul>${profile?.lastCheckMessage ? '<p>' + operatorEsc(profile.lastCheckMessage) + '</p>' : ''}</details>
  </div>`;
}

function mountVkIdSetup(button) {
  const setup = document.createElement('details');
  setup.className = 'full operator-vk-id-setup';
  setup.innerHTML = `<summary>Настроить вход через своё приложение VK ID</summary>
    <p>В <a href="https://id.vk.com/about/business/go" target="_blank" rel="noopener noreferrer">кабинете VK ID</a> выберите своё веб-приложение или создайте его. Укажите адрес возврата</p>
    <code></code>
    <label>ID приложения VK ID<input type="text" inputmode="numeric" autocomplete="off" maxlength="15" placeholder="Числовой ID приложения"></label>
    <label class="target-check"><input type="checkbox"> Запросить также доступ к видео</label>
    <p class="operator-field-help">Укажите только публичный номер приложения. Нажмите «Подключить через VK» и разрешите доступ в VK. Публикатор отдельно проверит загрузку фото.</p>`;
  setup.querySelector('code').textContent = location.origin + '/api/vk/oauth/callback';
  try {
    const remembered = localStorage.getItem('publikator.vkId.client');
    if (/^[1-9]\d{0,14}$/.test(remembered || '')) {
      setup.querySelector('input').value = remembered;
      setup.open = true;
    }
  } catch { /* The app ID may also be entered for this login only. */ }
  button.before(setup);
  setup.configLoaded = operatorApi('/api/vk/id/config').then(({ clientId }) => {
    if (clientId) {
      const field = setup.querySelector('input');
      field.value = clientId;
      field.readOnly = true;
      setup.querySelector('summary').textContent = 'Приложение VK ID №' + clientId + ' · параметры входа';
      setup.querySelector('.operator-field-help').textContent = 'Приложение задано на сервере. Установите флажок, если хотите загружать видео.';
    }
    return true;
  }).catch(() => false);
  return setup;
}

async function startVkAuthorization(name, destinationKind, groupId, setup, uploaderId) {
  const params = new URLSearchParams({ name, destinationKind });
  if (destinationKind === 'COMMUNITY') params.set('groupId', groupId);
  if (!await setup.configLoaded) throw new Error('VK: сервер не предоставил настройки входа.');
  const clientId = setup.querySelector('input').value.trim();
  const video = setup.querySelector('input[type=checkbox]').checked;
  if ((clientId || setup.open) && !/^[1-9]\d{0,14}$/.test(clientId)) {
    setup.open = true;
    throw new Error('Укажите числовой ID приложения VK ID.');
  }
  const started = clientId
    ? await operatorApi('/api/vk/id/start', { method: 'POST', body: JSON.stringify({
        clientId, name, destinationKind, groupId: params.get('groupId') || undefined, video, uploaderId
      }) })
    : await operatorApi(`/api/vk/oauth/start?${params}`);
  const url = typeof started?.authorizationUrl === 'string' ? new URL(started.authorizationUrl) : null;
  const expected = clientId ? 'https://id.vk.ru' : 'https://oauth.vk.com';
  if (!url || url.origin !== expected || url.username || url.password || url.pathname !== '/authorize'
    || (clientId && (url.searchParams.get('client_id') !== clientId ||
        url.searchParams.get('redirect_uri') !== location.origin + '/api/vk/oauth/callback' ||
        url.searchParams.get('code_challenge_method') !== 'S256' || !url.searchParams.get('code_challenge')))) {
    throw new Error('VK: сервер не предоставил правильную ссылку авторизации.');
  }
  try {
    if (clientId && !setup.querySelector('input').readOnly) localStorage.setItem('publikator.vkId.client', clientId);
    else localStorage.removeItem('publikator.vkId.client');
  } catch { /* Storage is optional. */ }
  window.location.assign(url.href);
}

function chooseMiniPhotoApp(row, account) {
  const out = row.querySelector('.operator-account-result');
  out.innerHTML = `<form class="operator-mini-choice operator-form" autocomplete="off">
    <h4 class="full">Подключить фото для стены группы</h4>
    <div class="full">
      <p>Ключ группы позволяет опубликовать текст. Для новых фото VK должен дать доступ администратору.</p>
      <p>В <a href="https://dev.vk.ru/" target="_blank" rel="noopener noreferrer">кабинете разработчика VK ↗</a> выберите своё приложение типа «Мини-приложение». Если его ещё нет, создайте его там. Приложение Web из VK ID не подходит.</p>
      <label>ID мини-приложения VK<input class="mini-client" inputmode="numeric" pattern="[1-9][0-9]{0,14}" maxlength="15" required placeholder="Только цифры"></label>
      <p class="muted">Укажите публичный номер. На следующем шаге проверьте название приложения в VK. Согласие запрашивается только для фото.</p>
    </div>
    <div class="row-actions full"><button type="submit" class="primary">Продолжить</button>
      <button type="button" class="secondary mini-close">Отмена</button></div>
  </form>`;
  const form = out.querySelector('.operator-mini-choice');
  const input = form.querySelector('.mini-client');
  form.querySelector('.mini-close').onclick = () => out.replaceChildren();
  form.onsubmit = event => {
    event.preventDefault();
    if (form.isConnected && form.reportValidity()) void openMiniPhotoForm(row, account, input.value);
  };
  input.focus();
}

async function openMiniPhotoForm(row, account, selectedId) {
  const out = row.querySelector('.operator-account-result');
  out.innerHTML = '<div role="status">Проверяю подключение группы…</div>';
  const placeholder = out.firstChild;
  try {
    const start = await operatorApi('/api/vk/mini/start', { method: 'POST', body: JSON.stringify({
      accountId: account.id, groupId: String(account.destination_id), clientId: selectedId,
      expectedCredentialVersion: account.capabilityProfile?.credentialVersion
    }) });
    if (!placeholder.isConnected) return;
    const url = new URL(start.authorizationUrl);
    if (url.origin !== 'https://oauth.vk.com' || url.pathname !== '/authorize' ||
        (selectedId && start.clientId !== selectedId) || url.searchParams.get('client_id') !== start.clientId ||
        url.searchParams.get('scope') !== 'photos' || url.searchParams.get('response_type') !== 'code' ||
        url.searchParams.get('redirect_uri') !== 'https://oauth.vk.com/blank.html') throw new Error();
    out.innerHTML = `<form class="operator-mini-photo operator-form" autocomplete="off">
      <h4 class="full">Фото через мини-приложение №<span class="mini-id"></span></h4>
      <div class="full">
        <p>1. Разрешите доступ к фото от имени администратора группы. Откроется новая вкладка.</p>
        <a class="mini-authorize" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Открыть VK и разрешить фото ↗</a>
      </div>
      <div class="full">
        <p>2. После согласия страница VK может быть пустой. Скопируйте её адрес целиком и вернитесь сюда. Ответ действует 10 минут.</p>
        <label>Адрес страницы после согласия VK<input class="mini-response" type="password" autocomplete="off" maxlength="8192" spellcheck="false" required placeholder="https://oauth.vk.com/blank.html…"></label>
      </div>
      <div class="full">
        <p>3. В настройках этого мини-приложения скопируйте «Защищённый ключ».</p>
        <label>Защищённый ключ мини-приложения<input class="mini-secret" type="password" autocomplete="new-password" minlength="8" maxlength="256" required></label>
        <p class="muted">Вставляйте эти данные только сюда. Ключ приложения используется один раз. Публикатор сохранит зашифрованный доступ к фото после проверки. Постов и загрузок при проверке нет.</p>
      </div>
      <div class="row-actions full"><button type="submit" class="primary">Проверить и подключить фото</button>
        <button type="button" class="secondary mini-close">Отмена</button></div>
      <div class="full mini-status" role="status" aria-live="polite"></div>
    </form>`;
    const form = out.querySelector('.operator-mini-photo');
    form.querySelector('.mini-id').textContent = start.clientId;
    const link = form.querySelector('.mini-authorize');
    link.href = url.href;
    link.focus();
    const secret = form.querySelector('.mini-secret');
    const response = form.querySelector('.mini-response');
    const status = form.querySelector('.mini-status');
    const submit = form.querySelector('[type=submit]');
    const close = form.querySelector('.mini-close');
    close.onclick = () => { form.reset(); out.replaceChildren(); };
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const address = response.value.trim();
      if (!/^https:\/\/oauth\.vk\.(?:com|ru)\/blank\.html[?#]/.test(address) || /(?:access_token|refresh_token|client_secret)=/i.test(address)) {
        response.value = '';
        response.focus();
        status.textContent = 'Нужен адрес страницы VK с одноразовым кодом. Не вставляйте ключ пользователя.';
        return;
      }
      const body = JSON.stringify({ accountId: account.id, authorizationResponse: address, clientSecret: secret.value.trim() });
      form.reset();
      submit.disabled = close.disabled = true;
      link.removeAttribute('href');
      status.textContent = 'Проверяю доступ к фотографиям…';
      let saved;
      try {
        saved = await operatorApi('/api/vk/mini/finish', { method: 'POST', body });
      } catch (error) {
        if (!form.isConnected) return;
        form.replaceChildren(status);
        status.classList.add('error');
        status.textContent = error?.diagnosticCode?.startsWith('VK_MINI_') ? error.message :
          'Не удалось получить подтверждение. Перед повтором обновите страницу и проверьте группу.';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'secondary';
        retry.textContent = 'Начать заново';
        retry.onclick = () => openMiniPhotoForm(row, account, selectedId);
        form.append(retry);
        return;
      }
      if (!form.isConnected) return;
      await renderSocialsPage();
      const target = [...operatorView.querySelectorAll('.operator-connection')].find(r => r.dataset.accountId === account.id);
      if (target) {
        target.querySelector('.operator-account-result').textContent = 'VK подтвердил подготовку фото до ' +
          new Date(saved.expiresAt).toLocaleString('ru-RU') + '. Файлы и посты не отправлялись.';
        target.scrollIntoView({ block: 'nearest' });
      }
    };
  } catch (error) {
    if (placeholder.isConnected) placeholder.textContent = error?.httpStatus === 400 || error?.httpStatus === 409
      ? error.message : 'Не удалось открыть подключение. Проверьте настройки мини-приложения и адрес Публикатора.';
  }
}

async function mountMiniPhotoActions(accounts) {
  const rows = [...operatorView.querySelectorAll('.operator-connection[data-platform="vk"]')];
  if (!rows.length) return;
  const settings = await operatorApi('/api/vk/mini/config').catch(() => null);
  if (!settings?.clientId && !settings?.allowSelection) return;
  for (const row of rows) {
    const account = accounts.find(a => a.id === row.dataset.accountId);
    const manual = row.querySelector('.operator-vk-upload-key');
    if (!row.isConnected || !manual || account?.destination_kind !== 'COMMUNITY' ||
        account.video_publish_ready || (account.photo_publish_ready && !account.mini_photo_expires_at)) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'primary operator-mini-open';
    button.textContent = 'Фото через мини-приложение';
    button.onclick = () => settings.allowSelection ? chooseMiniPhotoApp(row, account) : openMiniPhotoForm(row, account);
    manual.before(button);
  }
}

function mountVkUploaderHelp(form, account, accounts) {
  const groupId = String(account.destination_id || '');
  if (account.destination_kind !== 'COMMUNITY' || !/^\d+$/.test(groupId)) return;
  const panel = document.createElement('div');
  panel.className = 'full';
  const single = accounts.filter(item => item.platform === 'vk' && item.destination_kind === 'COMMUNITY'
    && String(item.destination_id) === groupId).length === 1;
  panel.innerHTML = `
    ${single ? '<button type="button" class="secondary">Подключить через VK</button>' :
      '<p>Для этой стены найдено несколько подключений. Введите личный ключ ниже для выбранной записи.</p>'}
    <div role="status" aria-live="polite"></div>
    <details>
      <summary>Где получить личный ключ?</summary>
      <p>Подтвердите доступ от имени пользователя, который управляет сообществом ${groupId}. Ключ из настроек сообщества не даёт загружать фото на стену.</p>
      <p>Если вход не настроен, уточните у разработчиков VK, какое приложение может получить эти права. Адрес для вопросов по интеграции VK ID — devsupport@corp.vk.com.</p>
      <p>Текст для обращения без ключей и паролей</p>
      <blockquote>Для своего сервиса хочу загружать фото и видео и публиковать записи на стене сообщества ${groupId}. Как получить пользовательский доступ к photos.getWallUploadServer, photos.saveWallPhoto, video.save и wall.post? Какой тип приложения и способ авторизации разрешены?</blockquote>
      <p>Адрес возврата для настройки приложения</p><code></code>
      <p>После допуска администратор настраивает приложение на сервере. Вход через VK ID сам по себе не подтверждает права на фото и видео.</p>
    </details>`;
  panel.querySelector('code').textContent = location.origin + '/api/vk/oauth/callback';
  const button = panel.querySelector('button');
  const setup = button ? mountVkIdSetup(button) : null;
  if (button) button.onclick = async () => {
    const status = panel.querySelector('[role="status"]');
    status.textContent = 'Открываю авторизацию VK…';
    button.disabled = true;
    try {
      await startVkAuthorization('VK ' + groupId, 'COMMUNITY', groupId, setup, account.id);
    } catch (error) {
      setup.open = true;
      status.textContent = error?.httpStatus === 503
        ? 'Вход через VK пока не настроен. Укажите ID приложения выше. Ключ сообщества сохранён.'
        : 'Проверьте ID приложения, адрес возврата и выбранное сообщество.';
      panel.querySelector('details:not(.operator-vk-id-setup)').open = true;
    } finally {
      button.disabled = false;
    }
  };
  form.querySelector('label').before(panel);
}

function renderSocialConnectForm(platform) {
  const host = document.querySelector('#operator-social-connect');
  if (!host) return;
  const meta = OPERATOR_PLATFORM[platform];
  host.innerHTML = `<div class="operator-section">
    <div class="operator-page-head"><div><h3>Подключить ${meta.label}</h3><p>${meta.note}</p></div><button id="operator-close-connect" class="secondary" type="button">Закрыть</button></div>
    <form id="operator-social-form" class="operator-form">
      <label class="full">Название подключения<input name="name" autocomplete="off" required placeholder="Например: Основной канал"><span class="operator-field-help">Это название будет видно при выборе площадки у публикации.</span></label>
      ${socialCredentialFields(platform)}
      <div class="operator-secret-note">Секреты вводятся только здесь, на вашем Publikator. В интерфейсе они обратно не показываются.</div>
      <div id="operator-connect-result" class="operator-test-result"></div>
      <div class="row-actions full"><button id="operator-test-connect" class="secondary" type="button" ${platform === 'max' ? 'hidden' : ''}>Проверить подключение</button><button id="operator-save-connect" class="primary" type="submit" disabled>Сохранить подключение</button></div>
    </form>
  </div>`;
  const form = host.querySelector('#operator-social-form');
  const result = host.querySelector('#operator-connect-result');
  const save = host.querySelector('#operator-save-connect');
  const syncVkFields = syncVkDestinationFields(form);
  if (platform === 'vk') form.querySelector('input[name="name"]').required = false;
  let verifiedFingerprint = '';
  let verifiedMode = '';
  const invalidate = () => {
    verifiedFingerprint = '';
    verifiedMode = '';
    save.disabled = platform === 'max'
      ? !['name', 'accessToken', 'chatId'].every((name) => form.querySelector(`input[name="${name}"]`).value.trim())
      : platform === 'vk' ? !form.querySelector('input[name="accessToken"]').value.trim() : true;
    save.textContent = platform === 'max' ? 'Сохранить и проверить' : platform === 'vk' ? 'Сохранить ключ VK' : 'Сохранить подключение';
    result.innerHTML = '';
  };
  form.querySelectorAll('input').forEach((input) => {
    input.addEventListener('input', invalidate);
    input.addEventListener('change', invalidate);
  });
  invalidate();
  const oauthButton = host.querySelector('#operator-vk-oauth');
  if (oauthButton) {
    const setup = mountVkIdSetup(oauthButton);
    // The form result lives below the credential fields. OAuth feedback must
    // appear next to the pressed button or the action looks unresponsive.
    const oauthFeedback = document.createElement('div');
    oauthFeedback.id = 'operator-vk-oauth-feedback';
    oauthFeedback.className = 'operator-result hidden';
    oauthFeedback.setAttribute('role', 'status');
    oauthFeedback.setAttribute('aria-live', 'polite');
    oauthButton.insertAdjacentElement('afterend', oauthFeedback);
    oauthButton.addEventListener('click', async () => {
      oauthButton.disabled = true;
      oauthFeedback.className = 'operator-result';
      oauthFeedback.setAttribute('role', 'status');
      oauthFeedback.textContent = 'Открываю авторизацию VK…';
      try {
        const data = new FormData(form);
        const name = String(data.get('name') || '').trim();
        const destinationKind = String(data.get('destinationKind') || 'PERSONAL');
        const groupId = String(data.get('groupId') || '').trim();
        if (!name) throw new Error('Укажите название подключения.');
        if (destinationKind === 'COMMUNITY' && !groupId) throw new Error('Укажите ID или ссылку сообщества.');
        await startVkAuthorization(name, destinationKind, groupId, setup);
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        // Accept only known application-owned OAuth errors, never echo an
        // arbitrary network/provider exception or a credential-like string.
        if (error?.httpStatus === 503 || setup.querySelector('input').value) setup.open = true;
        const safe = /^(Укажите числовой ID приложения VK ID\.$|VK OAuth не настроен:|VK OAuth настроен некорректно$|Укажите название подключения\.$|Укажите ID или ссылку сообщества\.$|VK: сервер не предоставил)/.test(message)
          ? message : 'Не удалось открыть авторизацию VK. Проверьте настройки VK OAuth и доступность сервера.';
        oauthFeedback.className = 'operator-result error';
        oauthFeedback.setAttribute('role', 'alert');
        oauthFeedback.textContent = safe;
        result.innerHTML = `<div class="operator-result error">${operatorEsc(safe)}</div>`;
        oauthFeedback.scrollIntoView({ block: 'nearest' });
      } finally {
        oauthButton.disabled = false;
      }
    });
  }
  host.querySelector('#operator-close-connect').onclick = () => { host.innerHTML = ''; };
  host.querySelector('#operator-test-connect').onclick = async () => {
    result.innerHTML = '<div class="operator-result">Проверяю токен и назначение через API…</div>';
    save.disabled = true;
    try {
      let credentials = socialCredentialsFromForm(platform, form);
      if (platform === 'vk') {
        const inspection = await operatorApi('/api/vk/token/inspect', {
          method: 'POST', body: JSON.stringify({ credentials })
        });
        const notice = vkCommunityTokenNotice(inspection);
        if (notice) {
          form.querySelector('input[name="destinationKind"][value="COMMUNITY"]').checked = true;
          syncVkFields();
          const groupInput = form.querySelector('input[name="groupId"]');
          if (!groupInput.value && inspection.groupId) groupInput.value = inspection.groupId;
          credentials = socialCredentialsFromForm('vk', form);
        }

        const checked = await operatorApi('/api/accounts/test', {
          method: 'POST', body: JSON.stringify({ platform, credentials })
        });
        const details = checked?.details || {};
        result.innerHTML = vkCapabilityCard(checked);

        if (details.authKind === 'COMMUNITY' && details.destinationId) {
          verifiedFingerprint = JSON.stringify(credentials);
          verifiedMode = 'COMMUNITY_KEY';
          save.textContent = 'Сохранить ключ VK';
          save.disabled = false;
          return;
        }
        if (details.publishReady === true) {
          verifiedFingerprint = JSON.stringify(credentials);
          verifiedMode = 'PUBLISH_READY';
          save.textContent = 'Сохранить подключение';
          save.disabled = false;
          return;
        }

        verifiedFingerprint = '';
        verifiedMode = 'PARTIAL';
        save.textContent = 'Сохранить ключ VK';
        save.disabled = !credentials.accessToken;
        return;
      }

      const checked = await operatorApi('/api/accounts/test', { method: 'POST', body: JSON.stringify({ platform, credentials }) });
      verifiedFingerprint = JSON.stringify(credentials);
      verifiedMode = 'PUBLISH_READY';
      save.textContent = 'Сохранить подключение';
      result.innerHTML = `<div class="operator-result ok"><strong>Подключение работает.</strong><br>${operatorEsc(checked.identity)} → <strong>${operatorEsc(checked.destination)}</strong></div>`;
      save.disabled = false;
    } catch (error) {
      verifiedFingerprint = '';
      if (platform === 'vk') {
        save.disabled = !form.querySelector('input[name="accessToken"]').value.trim();
        save.textContent = 'Сохранить ключ VK';
      }
      showSocialConnectionError(result, error, platform, 'проверку подключения');
    }
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    try {
      const credentials = socialCredentialsFromForm(platform, form);
      if (platform === 'max') {
        const name = String(new FormData(form).get('name') || '').trim();
        save.disabled = true;
        result.innerHTML = '<div class="operator-result">Сохраняю ключ и проверяю доступ к чату…</div>';
        const saved = await operatorApi('/api/accounts/save-and-check', {
          method: 'POST', body: JSON.stringify({ platform, name, credentials })
        });
        form.querySelector('input[name="accessToken"]').value = '';
        await renderSocialsPage();
        const row = [...operatorView.querySelectorAll('.operator-connection')]
          .find((item) => item.dataset.accountId === saved.account.id);
        if (row) row.querySelector('.operator-account-result').innerHTML = maxCapabilityCard(saved.capabilityProfile);
        return;
      }
      const verified = verifiedFingerprint && verifiedFingerprint === JSON.stringify(credentials);
      if (platform !== 'vk' && !verified) throw new Error('Сначала нажмите «Проверить подключение» после последнего изменения полей.');
      const data = new FormData(form);
      const name = String(data.get('name') || '').trim()
        || (platform === 'vk' ? `VK ${credentials.groupId || 'ключ'}` : '');
      if (platform === 'vk' && !verified) {
        if (!credentials.accessToken) throw new Error('Введите ключ VK.');
        result.innerHTML = '<div class="operator-result">Сохраняю ключ зашифрованным и выключенным…</div>';
        await operatorApi('/api/accounts', {
          method: 'POST', body: JSON.stringify({ platform, name,
            credentials: { ...credentials, authKind: 'PENDING' } })
        });
        result.innerHTML = '<div class="operator-result ok">Ключ VK сохранён. Проверка и публикация пока выключены. Повторить проверку можно в списке ниже.</div>';
        setTimeout(() => renderSocialsPage(), 250);
        return;
      }
      result.innerHTML = '<div class="operator-result">Повторно проверяю доступ перед сохранением…</div>';
      if (platform === 'vk' && verifiedMode === 'COMMUNITY_KEY') {
        const inspection = await operatorApi('/api/vk/token/inspect', {
          method: 'POST', body: JSON.stringify({ credentials })
        });
        const verifiedCredentials = verifiedVkCommunityKeyFromInspection(form, inspection);
        await operatorApi('/api/accounts', {
          method: 'POST', body: JSON.stringify({ platform, name, credentials: verifiedCredentials })
        });
        result.innerHTML = '<div class="operator-result ok">Ключ VK сохранён. Доступность текста показана в списке. Для загрузки фото нужен пользовательский ключ.</div>';
      } else {
        const checked = await operatorApi('/api/accounts/test', { method: 'POST', body: JSON.stringify({ platform, credentials }) });
        const verifiedCredentials = verifiedSocialCredentialsFromTest(platform, form, checked);
        await operatorApi('/api/accounts', { method: 'POST', body: JSON.stringify({ platform, name, credentials: verifiedCredentials }) });
        result.innerHTML = `<div class="operator-result ok">Сохранено: ${operatorEsc(checked.identity)} → ${operatorEsc(checked.destination)}</div>`;
      }
      setTimeout(() => renderSocialsPage(), 250);
    } catch (error) {
      if (platform === 'vk') {
        verifiedFingerprint = '';
        verifiedMode = '';
        save.disabled = !form.querySelector('input[name="accessToken"]').value.trim();
        save.textContent = 'Сохранить ключ VK';
      }
      if (platform === 'max') save.disabled = false;
      showSocialConnectionError(result, error, platform, 'сохранение подключения');
    }
  };
  host.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function offerVkPhotoHelp(banner, outcome) {
  const issues = {
    VK_ID_PHOTOS_SCOPE: 'У пользовательского ключа отсутствует право photos по результату account.getAppPermissions. До запроса сервера загрузки дело не дошло.',
    VK_ID_API_PROFILE: 'После входа VK API возвращает ошибку 1051 при проверке доступа для этого типа профиля.',
    VK_ID_PERMISSIONS: 'Не удалось проверить права пользователя через account.getAppPermissions.',
    VK_ID_GROUP_ACCESS: 'Не удаётся проверить сообщество через groups.getById.',
    VK_ID_UPLOAD_DENIED: 'VK отклонил вызов photos.getWallUploadServer для выбранной стены.',
    VK_ID_PHOTOS: 'Приложение не смогло подтвердить загрузку фотографии на выбранную стену.',
    VK_ID_WALL: 'Приложение не получило право wall.'
  };
  if (!Object.hasOwn(issues, outcome.diagnosticCode)) return;
  let appId = '';
  try {
    const settings = await operatorApi('/api/vk/id/config');
    appId = settings.clientId || localStorage.getItem('publikator.vkId.client') || '';
  } catch { /* The help text does not require an app ID. */ }
  const app = /^[1-9]\d{0,14}$/.test(appId) ? ' №' + appId : '';
  const text = 'Здравствуйте! В своём веб-приложении VK ID' + app + ' на ' + location.origin +
    ' мы подключаем публикацию новых фотографий с текстом на собственной стене или на стене управляемого сообщества. ' +
    issues[outcome.diagnosticCode] +
    ' Подскажите, как для этого приложения получить пользовательские права на фото и доступ к photos.getWallUploadServer, photos.saveWallPhoto и wall.post? Если требуется отдельный допуск, куда направить заявку?';
  const details = document.createElement('details');
  details.innerHTML = '<summary>Что делать дальше</summary><p>Покажите этот текст поддержке VK. «Фото профиля» в настройках входа относится к аватару. Для публикации нужен доступ к фото на стене.</p>' +
    '<textarea class="full" rows="6" aria-label="Текст обращения в VK" readonly></textarea>' +
    '<button type="button" class="secondary">Скопировать обращение</button><span role="status"></span>';
  const field = details.querySelector('textarea');
  field.value = text;
  details.querySelector('button').onclick = async () => {
    const status = details.querySelector('[role=status]');
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = ' Текст скопирован.';
    } catch {
      field.focus();
      field.select();
      status.textContent = ' Скопируйте выделенный текст.';
    }
  };
  banner.append(details);
}

async function renderSocialsPage() {
  operatorTitle.textContent = 'Соцсети';
  operatorView.innerHTML = '<div class="muted">Загрузка подключений…</div>';
  try {
    const accounts = await operatorApi('/api/accounts');
    operatorView.innerHTML = `<div class="operator-page">
      <div class="operator-page-head"><div><h2>Соцсети</h2><p>Подключите площадку, проверьте токен и укажите конкретный канал, группу или чат. Для VK неполностью проверенный ключ можно сохранить только выключенным.</p></div></div>
      <div id="operator-oauth-banner"></div>
      <div class="operator-platform-grid">${Object.entries(OPERATOR_PLATFORM).map(([key, meta]) => `<div class="operator-platform-card" data-platform="${key}"><strong>${meta.label}</strong><span>${meta.note}</span><button class="secondary operator-add-platform" type="button" data-platform="${key}">Подключить</button>${key==='max'?'<button type="button" class="secondary" id="max-profile-login">Личный профиль · QR</button>':''}</div>`).join('')}</div>
      <div id="operator-social-connect"></div>
      <section class="operator-section"><h3>Подключённые площадки</h3><p>«Проверить» ничего не публикует: только подтверждает учётную запись и назначение.</p>
        <div class="operator-connection-list">${accounts.length ? accounts.map((account) => {
          const credentialOnly = account.platform === 'vk' && account.credential_only === true;
          const pendingKey = account.platform === 'vk' && account.verification_status === 'PENDING';
          const canAddVkCommunity = account.platform === 'vk' && !pendingKey && !credentialOnly && account.destination_kind === 'PERSONAL';
          return `<div class="operator-connection" data-account-id="${operatorEsc(account.id)}" data-platform="${operatorEsc(account.platform)}" data-credential-version="${operatorEsc(account.capabilityProfile?.credentialVersion || '')}"><span class="operator-platform-badge">${operatorEsc(account.platform)}</span><div class="operator-connection-main"><strong>${operatorEsc(account.name)}</strong><span>${pendingKey ? 'Ключ сохранён · проверка не завершена · публикация выключена' : credentialOnly ? `Ключ сообщества · текст: ${account.enabled && account.text_publish_ready ? 'включён' : 'выключен'} · фото: ${account.photo_publish_ready ? 'доступны' : account.photo_key_present ? 'проверка ключа загрузки не пройдена' : 'добавьте пользовательский ключ загрузки'}` : account.enabled ? 'Включено · назначение можно подтвердить кнопкой «Проверить»' : 'Отключено · назначение можно подтвердить кнопкой «Проверить»'}</span>${credentialOnly && account.capabilityProfile?.profileCurrent ? `<div class="small">Доступ: ${account.capabilityProfile.accessLevel === 'FULL' ? 'полный' : account.capabilityProfile.accessLevel === 'PARTIAL' ? 'частичный' : 'ограниченный'} · текст: ${account.capabilityProfile.semantic?.publicationReadiness?.TEXT?.state === 'READY' ? 'доступен' : 'не подтверждён'} · фото и карусель: ${!account.mini_photo_expired && account.capabilityProfile.semantic?.publicationReadiness?.IMAGE?.state === 'READY' ? 'доступны' : 'нужен рабочий ключ загрузки'}</div> ${account.mini_photo_expires_at && !account.mini_photo_expired ? '<div class="small">Фото доступны до ' + operatorEsc(new Date(account.mini_photo_expires_at).toLocaleString('ru-RU')) + '. Для продления снова разрешите фото.</div>' : ''}<div class="small" data-vk-story-readiness>Фотоистории VK: ${account.enabled && account.capabilityProfile.lastCheckStatus === 'SUCCESS' && account.capabilityProfile.semantic?.publicationReadiness?.STORY?.state === 'READY' ? 'доступны' : 'нажмите «Проверить» для проверки права stories'}</div><div class="small">Видео: ${account.video_publish_ready ? 'доступно' : operatorEsc(account.video_setup_error || 'нужен личный ключ с правом video')}</div>${account.photo_setup_error ? `<div class="small error">${operatorEsc(account.photo_setup_error)}</div>` : ''}` : ''}<div class="operator-account-result">${account.platform === 'max' ? maxCapabilityCard(account.capabilityProfile) : ''}</div></div><div class="operator-connection-actions"><button class="secondary operator-test-account" type="button">Проверить</button>${account.platform === 'max' ? '<button class="secondary operator-max-destination" type="button" data-mode="replace">Изменить чат</button><button class="secondary operator-max-destination" type="button" data-mode="add">Добавить чат</button>' : ''}${credentialOnly ? '<button class="secondary operator-vk-upload-key" type="button">Ключ для фото и видео</button>' : ''}${canAddVkCommunity ? '<button class="secondary operator-add-vk-community" type="button">Добавить сообщество</button>' : ''}${pendingKey ? '<button class="secondary operator-activate-account" type="button">Завершить проверку</button>' : ''}${pendingKey ? '' : `<button class="secondary operator-toggle-account" type="button" data-enabled="${account.enabled ? '1' : '0'}">${account.enabled ? 'Отключить' : 'Включить'}</button>`}</div></div>`;
        }).join('') : '<div class="operator-empty">Пока нет ни одного подключения. Выберите площадку выше.</div>'}</div>
      </section>
    </div>`;
    void mountMiniPhotoActions(accounts);
    const oauthTicket = new URLSearchParams(window.location.search).get('vk_oauth_result');
    if (oauthTicket) {
      const banner = operatorView.querySelector('#operator-oauth-banner');
      try {
        const outcome = await operatorApi(`/api/vk/oauth/result?ticket=${encodeURIComponent(oauthTicket)}`);
        banner.innerHTML = `<div class="operator-result ${outcome.ok ? 'ok' : 'error'}">${operatorEsc(outcome.message)}</div>`;
        if (!outcome.ok) await offerVkPhotoHelp(banner, outcome);
      } catch (error) {
        banner.innerHTML = `<div class="operator-result error">${operatorEsc(error instanceof Error ? error.message : String(error))}</div>`;
      }
      history.replaceState({}, '', '/socials');
    }
    operatorView.querySelector('#max-profile-login')?.addEventListener('click',async()=> (await import('./max-personal.js')).personalLogin());
    operatorView.querySelectorAll('.operator-add-platform').forEach((button) => button.addEventListener('click', () => renderSocialConnectForm(button.dataset.platform)));
    operatorView.querySelectorAll('.operator-test-account').forEach((button) => button.addEventListener('click', async () => {
      const row = button.closest('.operator-connection');
      const out = row.querySelector('.operator-account-result');
      out.innerHTML = '<div class="operator-result">Проверяю…</div>';
      try {
        if (row.dataset.platform === 'max') {
          const checked = await operatorApi(`/api/accounts/${encodeURIComponent(row.dataset.accountId)}/recheck`, { method: 'POST' });
          out.innerHTML = maxCapabilityCard(checked.capabilityProfile);
          return;
        }
        const story = row.querySelector('[data-vk-story-readiness]');
        if (story && accounts.find(item => item.id === row.dataset.accountId)?.capabilityProfile?.semantic?.credential?.declaredPermissions?.includes('stories')) {
          const result = await operatorApi(`/api/accounts/${encodeURIComponent(row.dataset.accountId)}/recheck`, { method: 'POST' });
          const profile = result.capabilityProfile;
          story.textContent = profile?.profileCurrent && profile.lastCheckStatus === 'SUCCESS' &&
            profile.semantic?.publicationReadiness?.STORY?.state === 'READY'
            ? 'Фотоистории VK: доступны' : 'Фотоистории VK: доступ не подтверждён. Проверьте право stories у ключа группы.';
        }
        const checked = await operatorApi(`/api/accounts/${encodeURIComponent(row.dataset.accountId)}/test`, { method: 'POST' });
        out.innerHTML = checked?.platform === 'vk' && checked?.details?.keyValidity
          ? vkCapabilityCard(checked)
          : `<div class="operator-result ok">${operatorEsc(checked.identity)} → <strong>${operatorEsc(checked.destination)}</strong></div>`;
      } catch (error) {
        showSocialConnectionError(out, error, row.dataset.platform || 'unknown', 'проверку сохранённого подключения');
      }
    }));
    operatorView.querySelectorAll('.operator-vk-upload-key').forEach(button=>button.addEventListener('click',()=>{
      const row=button.closest('.operator-connection');
      const account=accounts.find(item=>item.id===row.dataset.accountId);
      const out=row.querySelector('.operator-account-result');
      out.innerHTML='<form class="operator-vk-upload-form operator-form"><h4>Личный ключ для фото и видео</h4><p class="full">Ключ сообщества и адресат сохраняются. Личный ключ загружает вложения, пост отправляется от сообщества.</p><label class="full">Пользовательский ключ VK<input name="uploadAccessToken" type="password" autocomplete="off" required></label><details class="full"><summary>Какие права нужны?</summary><p>Для видео — право video и управление выбранным сообществом. Для фото — доступ к загрузке фотографий сообщества. Это личный ключ пользователя, а не ключ сообщества. Он хранится зашифрованно и не показывается после сохранения.</p></details><div class="row-actions full"><button type="submit" class="primary">Сохранить и проверить</button><button type="button" class="secondary operator-vk-upload-cancel">Отмена</button></div><div class="full operator-vk-upload-result"></div></form>';
      const form=out.querySelector('form');
      mountVkUploaderHelp(form, account, accounts);
      form.querySelector('.operator-vk-upload-cancel').onclick=()=>out.replaceChildren();
      form.onsubmit=async event=>{
        event.preventDefault();
        const submit=form.querySelector('button[type="submit"]'),result=form.querySelector('.operator-vk-upload-result');
        submit.disabled=true;
        try {
          const saved=await operatorApi('/api/accounts/'+encodeURIComponent(account.id)+'/vk-upload-key',{method:'POST',body:JSON.stringify({uploadAccessToken:form.elements.uploadAccessToken.value.trim(),expectedCredentialVersion:account.capabilityProfile?.credentialVersion})});
          form.elements.uploadAccessToken.value='';
          await renderSocialsPage();
          const target=[...operatorView.querySelectorAll('.operator-connection')].find(item=>item.dataset.accountId===account.id);
          if(target){const readiness=saved.capabilityProfile?.semantic?.publicationReadiness?.VIDEO;target.querySelector('.operator-account-result').textContent=readiness?.state==='READY'?'Видео: личный ключ проверен, можно публиковать.':'Ключ сохранён. Видео: '+(readiness?.reason||'права не подтверждены');target.scrollIntoView({block:'nearest'});}
        } catch(error){showSocialConnectionError(result,error,'vk','подключение личного ключа загрузки');}
        finally{if(form.isConnected)submit.disabled=false;}
      };
    }));
    operatorView.querySelectorAll('.operator-max-destination').forEach((button) => button.addEventListener('click', () => {
      const row = button.closest('.operator-connection');
      const account = accounts.find((item) => item.id === row.dataset.accountId);
      const mode = button.dataset.mode;
      const out = row.querySelector('.operator-account-result');
      out.innerHTML = `<form class="operator-max-destination-form operator-form">
        <h4>${mode === 'add' ? 'Добавить чат этого бота' : 'Изменить чат'}</h4>
        <p class="full">Используется сохранённый ключ бота. Доступ к чату проверяется отдельно.</p>
        <label class="full">Название<input name="name" autocomplete="off" required value="${operatorEsc(account.name)}"></label>
        <label class="full">ID чата MAX<input name="chatId" required inputmode="text" placeholder="-123456789" value="${mode === 'replace' ? operatorEsc(account.capabilityProfile?.semantic?.destination?.id || '') : ''}"><span class="operator-field-help">Числовой ID из MAX. Знак минус — часть ID.</span></label>
        <div class="row-actions full"><button class="primary" type="submit">Сохранить и проверить</button><button class="secondary operator-cancel-max-destination" type="button">Отмена</button></div>
        <div class="operator-max-destination-result full"></div>
      </form>`;
      const form = out.querySelector('form');
      form.querySelector('.operator-cancel-max-destination').onclick = () => { out.innerHTML = maxCapabilityCard(account.capabilityProfile); };
      form.onsubmit = async (event) => {
        event.preventDefault();
        const submit = form.querySelector('button[type="submit"]');
        const result = form.querySelector('.operator-max-destination-result');
        submit.disabled = true;
        try {
          const data = new FormData(form);
          const saved = await operatorApi(`/api/accounts/${encodeURIComponent(account.id)}/max-destination`, {
            method: 'POST', body: JSON.stringify({
              mode, name: String(data.get('name') || '').trim(),
              chatId: String(data.get('chatId') || '').trim(),
              expectedCredentialVersion: account.capabilityProfile?.credentialVersion
            })
          });
          await renderSocialsPage();
          const changed = [...operatorView.querySelectorAll('.operator-connection')]
            .find((item) => item.dataset.accountId === saved.account.id);
          if (changed) {
            changed.querySelector('.operator-account-result').innerHTML = maxCapabilityCard(saved.capabilityProfile);
            changed.scrollIntoView({ block: 'nearest' });
          }
        } catch (error) {
          showSocialConnectionError(result, error, 'max', mode === 'add' ? 'добавление чата' : 'смену чата');
          submit.disabled = false;
        }
      };
    }));
    operatorView.querySelectorAll('.operator-activate-account').forEach((button) => button.addEventListener('click', async () => {
      const row = button.closest('.operator-connection');
      const accountId = row.dataset.accountId;
      const out = row.querySelector('.operator-account-result');
      out.innerHTML = '<div class="operator-result">Проверяю ключ и права VK…</div>';
      try {
        const activated = await operatorApi(`/api/accounts/${encodeURIComponent(accountId)}/activate`, { method: 'POST' });
        await renderSocialsPage();
        const updatedRow = [...operatorView.querySelectorAll('.operator-connection')]
          .find((item) => item.dataset.accountId === accountId);
        const updated = updatedRow?.querySelector('.operator-account-result');
        if (updated) updated.innerHTML = `<div class="operator-result ok">${operatorEsc(activated.authKind === 'USER'
          ? 'Подключение VK проверено и включено.'
          : 'Ключ сообщества проверен и сохранён. Публикация с фото выключена.')}</div>`;
      } catch (error) {
        out.innerHTML = `<div class="operator-result error">${operatorEsc(error instanceof Error ? error.message : String(error))}<br>Ключ остаётся сохранённым.</div>`;
      }
    }));
    operatorView.querySelectorAll('.operator-add-vk-community').forEach((button) => button.addEventListener('click', () => {
      const row = button.closest('.operator-connection');
      const out = row.querySelector('.operator-account-result');
      out.innerHTML = `<form class="operator-vk-community-test-form operator-form">
        <h4>Добавить сообщество</h4>
        <label class="full">Сообщество / ID:<input name="groupId" required></label>
        <div class="row-actions full"><button class="secondary operator-test-vk-community" type="submit">Проверить</button></div>
        <div class="operator-vk-community-test-result full"></div>
      </form>`;
      const form = out.querySelector('.operator-vk-community-test-form');
      const result = out.querySelector('.operator-vk-community-test-result');
      form.querySelector('input[name="groupId"]').addEventListener('input', () => {
        result.innerHTML = '';
      });
      form.onsubmit = async (event) => {
        event.preventDefault();
        const groupId = String(new FormData(form).get('groupId') || '').trim();
        result.innerHTML = '<div class="operator-result">Проверяю сообщество…</div>';
        try {
          const checked = await operatorApi(`/api/accounts/${encodeURIComponent(row.dataset.accountId)}/vk-community/test`, {
            method: 'POST',
            body: JSON.stringify({ groupId })
          });
          const details = checked?.details || {};
          const destinationName = String(details.destinationName || '').trim();
          const destinationId = String(details.destinationId || '').trim();
          const screenName = String(details.destinationScreenName || '').trim();
          const vkUrl = screenName ? `https://vk.com/${screenName}` : '';
          result.innerHTML = `<div class="operator-result ok"><strong>Сообщество найдено</strong><br>Название: <strong>${operatorEsc(destinationName)}</strong><br>ID: <strong>${operatorEsc(destinationId)}</strong><br>VK: <strong>${operatorEsc(vkUrl)}</strong><br>Изображения на стену: <strong>${details.wallPhotoReady === true ? 'Готово' : 'Не готово'}</strong><div class="row-actions"><button class="primary operator-save-vk-community" type="button">Сохранить</button></div></div>`;
          result.querySelector('.operator-save-vk-community').onclick = async () => {
            try {
              await operatorApi(`/api/accounts/${encodeURIComponent(row.dataset.accountId)}/vk-community`, {
                method: 'POST',
                body: JSON.stringify({ name: destinationName, groupId: destinationId })
              });
              await renderSocialsPage();
            } catch (error) {
              result.innerHTML = `<div class="operator-result error">${operatorEsc(error instanceof Error ? error.message : String(error))}</div>`;
            }
          };
        } catch (error) {
          result.innerHTML = `<div class="operator-result error">${operatorEsc(error instanceof Error ? error.message : String(error))}</div>`;
        }
      };
    }));
    operatorView.querySelectorAll('.operator-toggle-account').forEach((button) => button.addEventListener('click', async () => {
      const row = button.closest('.operator-connection');
      await operatorApi(`/api/accounts/${encodeURIComponent(row.dataset.accountId)}`, { method: 'PATCH', body: JSON.stringify({ enabled: button.dataset.enabled !== '1' }) });
      await renderSocialsPage();
    }));
  } catch (error) {
    operatorView.innerHTML = `<div class="card error">${operatorEsc(error instanceof Error ? error.message : String(error))}</div>`;
  }
}

function sourceSummary(summary = {}) {
  const items = [
    ['Всего', summary.totalRows], ['Новые', summary.newRows], ['Обновления', summary.updateRows],
    ['Без изменений', summary.unchangedRows], ['Конфликты', summary.conflicts], ['Ошибки', summary.errors]
  ];
  return `<div class="operator-source-summary">${items.map(([label, value]) => `<div class="operator-source-metric"><strong>${Number(value || 0)}</strong><span>${label}</span></div>`).join('')}</div>`;
}

function sourcePreviewRows(validation) {
  const rows = (validation.rows || []).slice(0, 100);
  if (!rows.length) return '';
  return `<div class="operator-preview-table"><table class="table"><thead><tr><th>Строка</th><th>Результат</th><th>Материал</th><th>Проект</th><th>Площадки</th><th>Что исправить</th></tr></thead><tbody>${rows.map((row) => {
    const normalized = row.normalized;
    return `<tr><td>${Number(row.rowNumber || 0)}</td><td><span class="operator-classification ${operatorEsc(row.classification)}" data-raw-classification="${operatorEsc(row.classification)}">${operatorEsc(statusLabel(row.classification))}</span></td><td>${normalized ? operatorEsc(normalized.title) : '—'}</td><td>${normalized ? operatorEsc(normalized.project) : '—'}</td><td>${normalized ? operatorEsc((normalized.targets || []).map((target) => `${target.platform}: ${target.name}`).join(', ') || '—') : '—'}</td><td class="small error">${operatorEsc((row.errors || []).join('; '))}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}

async function previewSourceFile() {
  const sourceId = String(document.querySelector('#operator-source-id')?.value || '').trim();
  const result = document.querySelector('#operator-source-result');
  const apply = document.querySelector('#operator-source-apply');
  if (!sourceId) { result.innerHTML = '<div class="operator-result error">Задайте ID источника.</div>'; return; }
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(sourceId)) { result.innerHTML = '<div class="operator-result error">ID источника: только A-Z, a-z, 0-9, точка, подчёркивание, двоеточие или дефис.</div>'; return; }
  if (!operatorSourceFile) { result.innerHTML = '<div class="operator-result error">Выберите CSV или XLSX.</div>'; return; }
  operatorSourcePreview = null;
  operatorSourcePreviewId = '';
  apply.disabled = true;
  result.innerHTML = '<div class="operator-result">Проверяю таблицу без изменения базы…</div>';
  try {
    const data = new FormData();
    data.set('file', operatorSourceFile);
    const validation = await operatorApi(`/api/content-plan/v3/import/preview?sourceId=${encodeURIComponent(sourceId)}`, { method: 'POST', body: data });
    operatorSourcePreview = validation;
    operatorSourcePreviewId = sourceId;
    localStorage.setItem('publikator.operator.sourceId', sourceId);
    result.innerHTML = `<div class="operator-result ${validation.canApply ? 'ok' : 'error'}"><strong>${validation.canApply ? 'Таблица готова к применению.' : 'Применение заблокировано.'}</strong> Preview ничего не публикует наружу.</div>${sourceSummary(validation.summary)}${sourcePreviewRows(validation)}`;
    apply.disabled = !validation.canApply;
  } catch (error) {
    result.innerHTML = `<div class="operator-result error">${operatorEsc(error instanceof Error ? error.message : String(error))}</div>`;
  }
}

async function applySourceFile() {
  const sourceId = String(document.querySelector('#operator-source-id')?.value || '').trim();
  const result = document.querySelector('#operator-source-result');
  const apply = document.querySelector('#operator-source-apply');
  if (!operatorSourceFile || !operatorSourcePreview?.canApply || operatorSourcePreviewId !== sourceId) {
    result.innerHTML = '<div class="operator-result error">После изменения файла или ID источника выполните preview заново.</div>';
    return;
  }
  if (!window.confirm('Применить проверенную таблицу? Новые записи сохранятся как черновики, автоматической публикации наружу не будет.')) return;
  apply.disabled = true;
  result.innerHTML = '<div class="operator-result">Применяю проверенный источник…</div>';
  try {
    const data = new FormData();
    data.set('file', operatorSourceFile);
    const applied = await operatorApi(`/api/content-plan/v3/import/apply?sourceId=${encodeURIComponent(sourceId)}`, {
      method: 'POST', body: data,
      headers: { 'x-publikator-content-plan': 'IMPORT', 'x-content-plan-sha256': operatorSourcePreview.fileSha256 }
    });
    result.innerHTML = `<div class="operator-result ok"><strong>Источник применён.</strong> Создано: ${Number(applied.created || 0)}, обновлено: ${Number(applied.updated || 0)}, без изменений: ${Number(applied.unchanged || 0)}, архивировано: ${Number(applied.archived || 0)}, в корзину: ${Number(applied.trashed || 0)}.</div><div class="row-actions" style="margin-top:10px"><button id="operator-open-content-after-import" class="primary" type="button">Открыть контент</button></div>`;
    document.querySelector('#operator-open-content-after-import').onclick = () => operatorGo('/content');
    operatorSourcePreview = null;
    operatorSourcePreviewId = '';
  } catch (error) {
    apply.disabled = false;
    result.innerHTML = `<div class="operator-result error">${operatorEsc(error instanceof Error ? error.message : String(error))}</div>`;
  }
}


const INTEGRATION_API_UI_SCOPES = [
  ['content:draft:write', 'Создание и редактирование черновиков'],
  ['content:read', 'Чтение Integration API публикаций'],
  ['schedule:write', 'Изменение расписания'],
  ['approval:request', 'Отправка на проверку']
];

function integrationTokenModal(token) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay integration-token-modal';
  overlay.innerHTML = `<div class="modal-card">
    <h2>Скопируйте ключ сейчас</h2>
    <p>После закрытия он больше не будет показан.</p>
    <label>API token<input class="integration-token-once" type="text" readonly value="${operatorEsc(token)}"></label>
    <div class="row-actions">
      <button class="primary integration-token-copy" type="button">Копировать</button>
      <button class="secondary integration-token-close" type="button">Закрыть</button>
    </div>
  </div>`;
  const input = overlay.querySelector('.integration-token-once');
  const close = () => {
    input.value = '';
    overlay.remove();
  };
  overlay.querySelector('.integration-token-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(input.value);
      overlay.querySelector('.integration-token-copy').textContent = 'Скопировано';
    } catch {
      input.select();
    }
  };
  overlay.querySelector('.integration-token-close').onclick = close;
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
  (document.querySelector('.sources-api-modal[open]') || document.body).append(overlay);
}

function integrationKeyForm() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay integration-key-form-modal';
  overlay.innerHTML = `<div class="modal-card">
    <h2>Новый API-ключ</h2>
    <form class="operator-form integration-key-form">
      <label class="full">Название<input name="name" required maxlength="120" placeholder="AI publisher bot"></label>
      <div class="full"><span class="rich-text-label">Scopes</span>
        <div class="target-picker">${INTEGRATION_API_UI_SCOPES.map(([scope, label]) =>
          `<label class="target-check"><input type="checkbox" name="scope" value="${operatorEsc(scope)}"> ${operatorEsc(label)} <code>${operatorEsc(scope)}</code></label>`
        ).join('')}</div>
      </div>
      <div class="integration-key-form-error error full"></div>
      <div class="row-actions full">
        <button class="primary" type="submit">Создать</button>
        <button class="secondary integration-key-form-close" type="button">Отмена</button>
      </div>
    </form>
  </div>`;
  const form = overlay.querySelector('.integration-key-form');
  const close = () => overlay.remove();
  overlay.querySelector('.integration-key-form-close').onclick = close;
  form.onsubmit = async (event) => {
    event.preventDefault();
    const error = overlay.querySelector('.integration-key-form-error');
    error.textContent = '';
    try {
      const data = new FormData(form);
      const scopes = [...form.querySelectorAll('input[name="scope"]:checked')].map((input) => input.value);
      const created = await operatorApi('/api/integration-keys', {
        method: 'POST',
        body: JSON.stringify({ name: String(data.get('name') || '').trim(), scopes })
      });
      const token = String(created.token || '');
      close();
      await loadIntegrationApiKeys();
      integrationTokenModal(token);
    } catch (failure) {
      error.textContent = failure instanceof Error ? failure.message : String(failure);
    }
  };
  (document.querySelector('.sources-api-modal[open]') || document.body).append(overlay);
}

function integrationKeyRows(keys) {
  if (!keys.length) return '<tr><td colspan="7">API-ключей пока нет</td></tr>';
  return keys.map((key) => `<tr data-api-key-id="${operatorEsc(key.id)}">
    <td><strong>${operatorEsc(key.name)}</strong></td>
    <td><code>${operatorEsc(key.prefix)}</code></td>
    <td class="small">${operatorEsc((key.scopes || []).join(', '))}</td>
    <td class="small">${operatorEsc(new Date(key.createdAt).toLocaleString())}</td>
    <td class="small">${key.lastUsedAt ? operatorEsc(new Date(key.lastUsedAt).toLocaleString()) : '—'}</td>
    <td>${key.revokedAt ? '<span class="badge">Отозван</span>' : '<span class="badge ok">Активен</span>'}</td>
    <td><div class="row-actions">
      ${key.revokedAt ? '' : '<button class="secondary integration-key-rotate" type="button">Rotate</button><button class="secondary danger integration-key-revoke" type="button">Revoke</button>'}
    </div></td>
  </tr>`).join('');
}

async function loadIntegrationApiKeys() {
  const host = document.querySelector('#operator-integration-api');
  if (!host) return;
  const body = host.querySelector('tbody');
  const result = host.querySelector('.integration-api-result');
  try {
    const response = await operatorApi('/api/integration-keys');
    const keys = response.keys || [];
    body.innerHTML = integrationKeyRows(keys);
    body.querySelectorAll('.integration-key-rotate').forEach((button) => {
      button.onclick = async () => {
        const row = button.closest('[data-api-key-id]');
        if (!window.confirm('Rotate API-ключ? Старый token сразу перестанет работать.')) return;
        try {
          const rotated = await operatorApi(`/api/integration-keys/${encodeURIComponent(row.dataset.apiKeyId)}/rotate`, { method: 'POST', body: '{}' });
          const token = String(rotated.token || '');
          await loadIntegrationApiKeys();
          integrationTokenModal(token);
        } catch (failure) {
          result.textContent = failure instanceof Error ? failure.message : String(failure);
        }
      };
    });
    body.querySelectorAll('.integration-key-revoke').forEach((button) => {
      button.onclick = async () => {
        const row = button.closest('[data-api-key-id]');
        if (!window.confirm('Отозвать API-ключ?')) return;
        try {
          await operatorApi(`/api/integration-keys/${encodeURIComponent(row.dataset.apiKeyId)}/revoke`, { method: 'POST', body: '{}' });
          await loadIntegrationApiKeys();
        } catch (failure) {
          result.textContent = failure instanceof Error ? failure.message : String(failure);
        }
      };
    });
  } catch (failure) {
    result.textContent = failure instanceof Error ? failure.message : String(failure);
  }
}

async function renderSourcesPage() {
  operatorTitle.textContent = 'Источники / Интеграции';
  operatorView.innerHTML = '<div class="muted">Загрузка источников…</div>';
  try {
    const schema = await operatorApi('/api/content-plan/v3/schema');
    const savedSourceId = localStorage.getItem('publikator.operator.sourceId') || 'content-plan';
    operatorSourceFile = null;
    operatorSourcePreview = null;
    operatorSourcePreviewId = '';
    operatorView.innerHTML = `<div class="operator-page sources-compact">
      <div id="operator-source-connected-slot"></div>
      <section class="operator-source-layout sources-file-panel" aria-label="Импорт файла">
        <div class="sources-file-head"><h3>Импорт файла</h3><a href="/api/content-plan/v3/template.xlsx" download>Шаблон XLSX ↓</a></div>
        <div class="sources-file-tools">
          <label>Набор<input id="operator-source-id" value="${operatorEsc(savedSourceId)}" pattern="[A-Za-z0-9._:-]{1,128}" required aria-label="Название набора"></label>
          <label class="sources-file-pick"><input id="operator-source-file" type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"><span id="operator-source-file-name">CSV / XLSX</span></label>
          <button id="operator-source-preview" class="primary" type="button" disabled>Проверить файл</button><button id="operator-source-apply" class="secondary" type="button" disabled>Импортировать</button>
        </div><div id="operator-source-result"></div>
      </section>
      <div class="sources-api-entry"><button id="sources-open-api" class="secondary" type="button">Ключи для ботов / API</button></div>
      <dialog class="gs-dialog sources-api-modal" aria-label="Ключи для ботов и API"><section id="operator-integration-api">
        <div class="operator-page-head"><h3>Ключи для ботов / API</h3><button type="button" id="sources-close-api" class="secondary">Закрыть</button></div>
        <button id="operator-new-api-key" class="primary" type="button">+ Новый API-ключ</button>
        <div class="operator-preview-table"><table class="table"><thead><tr><th>Название</th><th>Prefix</th><th>Scopes</th><th>Создан</th><th>Последнее использование</th><th>Статус</th><th>Действия</th></tr></thead><tbody><tr><td colspan="7">Загрузка…</td></tr></tbody></table></div>
        <div class="integration-api-result error"></div>
      </section></dialog>
    </div>`;
    const apiDialog = document.querySelector('.sources-api-modal');
    document.querySelector('#sources-open-api').onclick = () => apiDialog.showModal();
    document.querySelector('#sources-close-api').onclick = () => apiDialog.close();
    apiDialog.addEventListener('cancel', event => {
      if (apiDialog.querySelector('.integration-key-form-modal,.integration-token-modal')) event.preventDefault();
    });
    const file = document.querySelector('#operator-source-file');
    const preview = document.querySelector('#operator-source-preview');
    const apply = document.querySelector('#operator-source-apply');
    const sourceIdInput = document.querySelector('#operator-source-id');
    const invalidate = () => { operatorSourcePreview = null; operatorSourcePreviewId = ''; apply.disabled = true; document.querySelector('#operator-source-result').innerHTML = ''; };
    sourceIdInput.addEventListener('input', invalidate);
    file.addEventListener('change', () => {
      operatorSourceFile = file.files?.[0] || null;
      invalidate();
      document.querySelector('#operator-source-file-name').textContent = operatorSourceFile ? `${operatorSourceFile.name} · ${(operatorSourceFile.size / 1024).toFixed(1)} КБ` : 'Файл не выбран';
      preview.disabled = !operatorSourceFile;
    });
    preview.onclick = previewSourceFile;
    apply.onclick = applySourceFile;
    document.querySelector('#operator-new-api-key').onclick = integrationKeyForm;
    await loadIntegrationApiKeys();
  } catch (error) {
    operatorView.innerHTML = `<div class="card error">${operatorEsc(error instanceof Error ? error.message : String(error))}</div>`;
  }
}


const REUSABLE_TEMPLATE_TYPES = ['SNIPPET','CTA','SIGNATURE','HASHTAG_SET'];
const REUSABLE_TEMPLATE_META = {
  SNIPPET: { label: 'Фрагмент', plural: 'Фрагменты' },
  CTA: { label: 'CTA', plural: 'CTA' },
  SIGNATURE: { label: 'Подпись', plural: 'Подписи' },
  HASHTAG_SET: { label: 'Набор хэштегов', plural: 'Хэштеги' }
};

function isReusableTemplateType(value) {
  return REUSABLE_TEMPLATE_TYPES.includes(String(value || ''));
}

function templateTargetSummary(template, accountsById) {
  if (template.targetAccountIds === null) return 'По умолчанию проекта';
  if (!template.targetAccountIds.length) return 'Не выбраны';
  return template.targetAccountIds.map((accountId) => {
    const account = accountsById.get(accountId);
    return account ? `${OPERATOR_PLATFORM[account.platform]?.label || account.platform} / ${account.name}` : `Недоступен / ${accountId}`;
  }).join(', ');
}

async function renderTemplateEditor(templateId = null) {
  operatorTitle.textContent = 'Шаблоны';
  operatorView.innerHTML = '<div class="muted">Загрузка шаблона…</div>';
  try {
    const [templates, projects, accounts] = await Promise.all([
      operatorApi('/api/templates'),
      operatorApi('/api/projects'),
      operatorApi('/api/accounts')
    ]);
    const template = templateId ? templates.find((item) => item.id === templateId) : null;
    if (templateId && !template) throw new Error('Шаблон не найден');
    const selectedTargets = new Set(template?.targetAccountIds || []);
    const useProjectDefaults = template?.targetAccountIds === null || !template;
    operatorView.innerHTML = `<div class="operator-page">
      <div class="operator-page-head"><div><h2>${template ? 'Редактировать шаблон' : 'Новый шаблон'}</h2><p>Редактирование шаблона не меняет уже созданные публикации.</p></div><button id="operator-template-back" class="secondary" type="button">К шаблонам</button></div>
      <form id="operator-template-form" class="operator-form">
        <label>Название<input name="name" required value="${operatorEsc(template?.name || '')}" placeholder="Например: Анонс урока"></label>
        <label>Код шаблона<input name="key" required pattern="[A-Za-z0-9._:-]{1,128}" value="${operatorEsc(template?.key || '')}" placeholder="lesson-announcement"><span class="operator-field-help">Стабильный ключ для будущих интеграций.</span></label>
        <label>Проект<select name="projectId">${projects.map((project) => `<option value="${operatorEsc(project.id)}" ${template?.projectId === project.id ? 'selected' : ''}>${operatorEsc(project.name)}</option>`).join('')}</select></label>
        <label>Тип публикации<select name="publicationKind"><option value="FEED">Пост / FEED</option><option value="SHORT" ${template?.publicationKind === 'SHORT' ? 'selected' : ''}>Короткое видео / SHORT</option><option value="STORY" ${template?.publicationKind === 'STORY' ? 'selected' : ''}>История / STORY</option></select></label>
        <label>Формат<select name="contentFormat"><option value="TEXT_ONLY">Только текст</option><option value="IMAGE" ${!template || template?.contentFormat === 'IMAGE' ? 'selected' : ''}>Изображение</option><option value="CAROUSEL" ${template?.contentFormat === 'CAROUSEL' ? 'selected' : ''}>Карусель</option><option value="VIDEO" ${template?.contentFormat === 'VIDEO' ? 'selected' : ''}>Видео</option><option value="VERTICAL_VIDEO" ${template?.contentFormat === 'VERTICAL_VIDEO' ? 'selected' : ''}>Вертикальное видео</option><option value="STORY_SEQUENCE" ${template?.contentFormat === 'STORY_SEQUENCE' ? 'selected' : ''}>Серия историй</option></select></label>
        <label>Режим публикации<select name="scheduleMode"><option value="MANUAL">Вручную</option><option value="QUEUE" ${template?.scheduleMode === 'QUEUE' ? 'selected' : ''}>Очередь</option><option value="AT" ${template?.scheduleMode === 'AT' ? 'selected' : ''}>Указать время после создания</option></select><span class="operator-field-help">Шаблон не хранит абсолютную будущую дату.</span></label>
        <div class="full rich-text-field"><span class="rich-text-label">Текст</span><div id="operator-template-rich" data-template-rich-editor></div></div>
        <div class="full"><label class="target-check"><input id="operator-template-project-defaults" type="checkbox" ${useProjectDefaults ? 'checked' : ''}> Использовать площадки проекта по умолчанию</label>
          <div class="target-picker" id="operator-template-targets">${accounts.map((account) => `<label class="target-check"><input type="checkbox" name="templateTarget" value="${operatorEsc(account.id)}" ${selectedTargets.has(account.id) ? 'checked' : ''}> ${operatorEsc(OPERATOR_PLATFORM[account.platform]?.label || account.platform)} — ${operatorEsc(account.name)}${account.enabled ? '' : ' · отключено'}</label>`).join('') || '<span class="muted">Нет подключённых соцсетей</span>'}</div>
        </div>
        <div id="operator-template-error" class="error full"></div>
        <div class="row-actions full"><button class="primary" type="submit">Сохранить</button><button id="operator-template-cancel" class="secondary" type="button">Отмена</button></div>
      </form>
    </div>`;
    const form = operatorView.querySelector('#operator-template-form');
    const richEditor = mountRichTextEditor(form.querySelector('[data-template-rich-editor]'), {
      document: template?.bodyRich || plainTextToRichDocument('')
    });
    const defaults = form.querySelector('#operator-template-project-defaults');
    const syncTargetMode = () => form.querySelectorAll('input[name="templateTarget"]').forEach((input) => { input.disabled = defaults.checked; });
    defaults.addEventListener('change', syncTargetMode);
    syncTargetMode();
    operatorView.querySelector('#operator-template-back').onclick = renderTemplatesPage;
    operatorView.querySelector('#operator-template-cancel').onclick = renderTemplatesPage;
    form.onsubmit = async (event) => {
      event.preventDefault();
      const error = form.querySelector('#operator-template-error');
      error.textContent = '';
      try {
        const data = new FormData(form);
        const payload = {
          name: String(data.get('name') || '').trim(),
          key: String(data.get('key') || '').trim(),
          projectId: String(data.get('projectId') || ''),
          bodyRich: richEditor.getDocument(),
          publicationKind: String(data.get('publicationKind') || 'FEED'),
          contentFormat: String(data.get('contentFormat') || 'IMAGE'),
          scheduleMode: String(data.get('scheduleMode') || 'MANUAL'),
          targetAccountIds: defaults.checked ? null : [...form.querySelectorAll('input[name="templateTarget"]:checked')].map((input) => input.value)
        };
        await operatorApi(template ? `/api/templates/${encodeURIComponent(template.id)}` : '/api/templates', {
          method: template ? 'PATCH' : 'POST',
          body: JSON.stringify(payload)
        });
        await renderTemplatesPage();
      } catch (failure) {
        error.textContent = failure instanceof Error ? failure.message : String(failure);
      }
    };
  } catch (error) {
    operatorView.innerHTML = `<div class="card error">${operatorEsc(error instanceof Error ? error.message : String(error))}</div>`;
  }
}


async function renderReusableBlockEditor(templateId = null, requestedType = 'SNIPPET') {
  operatorTitle.textContent = 'Шаблоны';
  operatorView.innerHTML = '<div class="muted">Загрузка заготовки…</div>';
  try {
    const [templates, projects] = await Promise.all([
      operatorApi('/api/templates'),
      operatorApi('/api/projects')
    ]);
    const template = templateId ? templates.find((item) => item.id === templateId) : null;
    if (templateId && !template) throw new Error('Заготовка не найдена');
    const templateType = template?.templateType || requestedType;
    if (!isReusableTemplateType(templateType)) throw new Error('Неверный тип заготовки');
    const meta = REUSABLE_TEMPLATE_META[templateType];

    operatorView.innerHTML = `<div class="operator-page">
      <div class="operator-page-head"><div><h2>${template ? 'Редактировать' : 'Новая'}: ${operatorEsc(meta.label)}</h2><p>Текст и форматирование скопируются в пост. Изменения в посте не затронут заготовку.</p></div><button id="operator-template-back" class="secondary" type="button">К шаблонам</button></div>
      <form id="operator-reusable-form" class="operator-form">
        <label>Название<input name="name" required value="${operatorEsc(template?.name || '')}" placeholder="Например: Записаться на курс"></label>
        <label>Код шаблона<input name="key" required pattern="[A-Za-z0-9._:-]{1,128}" value="${operatorEsc(template?.key || '')}" placeholder="course-cta"></label>
        <label>Проект<select name="projectId">${projects.map((project) => `<option value="${operatorEsc(project.id)}" ${template?.projectId === project.id ? 'selected' : ''}>${operatorEsc(project.name)}</option>`).join('')}</select></label>
        <label>Тип<input value="${operatorEsc(meta.label)}" disabled></label>
        <div class="full rich-text-field"><span class="rich-text-label">Текст</span><div data-reusable-rich-editor></div></div>
        <div id="operator-template-error" class="error full"></div>
        <div class="row-actions full"><button class="primary" type="submit">Сохранить</button><button id="operator-template-cancel" class="secondary" type="button">Отмена</button></div>
      </form>
    </div>`;

    const form = operatorView.querySelector('#operator-reusable-form');
    const richEditor = mountRichTextEditor(form.querySelector('[data-reusable-rich-editor]'), {
      document: template?.bodyRich || plainTextToRichDocument('')
    });
    operatorView.querySelector('#operator-template-back').onclick = renderTemplatesPage;
    operatorView.querySelector('#operator-template-cancel').onclick = renderTemplatesPage;
    form.onsubmit = async (event) => {
      event.preventDefault();
      const error = form.querySelector('#operator-template-error');
      error.textContent = '';
      try {
        const data = new FormData(form);
        const payload = {
          name: String(data.get('name') || '').trim(),
          key: String(data.get('key') || '').trim(),
          projectId: String(data.get('projectId') || ''),
          bodyRich: richEditor.getDocument(),
          ...(template ? {} : { templateType })
        };
        await operatorApi(template ? `/api/templates/${encodeURIComponent(template.id)}` : '/api/templates', {
          method: template ? 'PATCH' : 'POST',
          body: JSON.stringify(payload)
        });
        await renderTemplatesPage();
      } catch (failure) {
        error.textContent = failure instanceof Error ? failure.message : String(failure);
      }
    };
  } catch (error) {
    operatorView.innerHTML = `<div class="card error">${operatorEsc(error instanceof Error ? error.message : String(error))}</div>`;
  }
}

async function renderTemplatesPage() {
  operatorTitle.textContent = 'Шаблоны';
  operatorView.innerHTML = '<div class="muted">Загрузка шаблонов…</div>';
  try {
    const [templates, accounts] = await Promise.all([operatorApi('/api/templates'), operatorApi('/api/accounts')]);
    const accountsById = new Map(accounts.map((account) => [account.id, account]));
    const postTemplates = templates.filter((template) => template.templateType === 'POST');
    const reusableBlocks = templates.filter((template) => isReusableTemplateType(template.templateType));

    operatorView.innerHTML = `<div class="operator-page">
      <div class="operator-page-head"><div><h2>Шаблоны</h2><p>Сохраните текст и настройки для похожих публикаций.</p></div></div>

      <section class="operator-section" data-template-section="post-templates">
        <div class="operator-page-head"><div><h3>Шаблоны публикаций</h3><p>Выберите шаблон, чтобы создать черновик с готовым текстом и настройками.</p></div><button id="operator-new-template" class="primary" type="button">+ Новый шаблон</button></div>
        <table class="table"><thead><tr><th>Название</th><th>Код шаблона</th><th>Проект</th><th>Тип</th><th>Площадки</th><th>Изменён</th><th>Действия</th></tr></thead>
        <tbody>${postTemplates.map((template) => `<tr data-template-id="${operatorEsc(template.id)}"><td><strong>${operatorEsc(template.name)}</strong></td><td>${operatorEsc(template.key)}</td><td>${operatorEsc(template.projectName || template.projectId)}</td><td>Публикация</td><td class="small">${operatorEsc(templateTargetSummary(template, accountsById))}</td><td class="small">${operatorEsc(new Date(template.updatedAt).toLocaleString())}</td><td><div class="row-actions"><button class="primary operator-template-create-post" type="button">Создать публикацию</button><button class="secondary operator-template-edit" type="button">Редактировать</button><button class="secondary danger operator-template-delete" type="button">Удалить</button></div></td></tr>`).join('') || '<tr><td colspan="7">Шаблонов пока нет</td></tr>'}</tbody></table>
      </section>

      <section class="operator-section" data-template-section="reusable-blocks">
        <div class="operator-page-head"><div><h3>Заготовки</h3><p>Вставляйте сохранённые подписи, хэштеги и фрагменты текста в редакторе.</p></div><div class="row-actions">
          <button class="secondary operator-new-block" data-template-type="SNIPPET" type="button">+ Фрагмент</button>
          <button class="secondary operator-new-block" data-template-type="CTA" type="button">+ CTA</button>
          <button class="secondary operator-new-block" data-template-type="SIGNATURE" type="button">+ Подпись</button>
          <button class="secondary operator-new-block" data-template-type="HASHTAG_SET" type="button">+ Хэштеги</button>
        </div></div>
        <table class="table"><thead><tr><th>Название</th><th>Код шаблона</th><th>Проект</th><th>Тип</th><th>Превью текста</th><th>Изменён</th><th>Действия</th></tr></thead>
        <tbody>${reusableBlocks.map((template) => `<tr data-template-id="${operatorEsc(template.id)}"><td><strong>${operatorEsc(template.name)}</strong></td><td>${operatorEsc(template.key)}</td><td>${operatorEsc(template.projectName || template.projectId)}</td><td>${operatorEsc(REUSABLE_TEMPLATE_META[template.templateType]?.label || template.templateType)}</td><td class="small">${operatorEsc(String(template.bodyPlain || '').slice(0, 160))}</td><td class="small">${operatorEsc(new Date(template.updatedAt).toLocaleString())}</td><td><div class="row-actions"><button class="secondary operator-template-edit" type="button">Редактировать</button><button class="secondary danger operator-template-delete" type="button">Удалить</button></div></td></tr>`).join('') || '<tr><td colspan="7">Заготовок пока нет</td></tr>'}</tbody></table>
      </section>

      <div id="operator-template-result"></div>
    </div>`;

    operatorView.querySelector('#operator-new-template').onclick = () => renderTemplateEditor();
    operatorView.querySelectorAll('.operator-new-block').forEach((button) => {
      button.onclick = () => renderReusableBlockEditor(null, button.dataset.templateType);
    });
    operatorView.querySelectorAll('.operator-template-edit').forEach((button) => {
      button.onclick = () => {
        const templateId = button.closest('tr').dataset.templateId;
        const template = templates.find((item) => item.id === templateId);
        if (isReusableTemplateType(template?.templateType)) renderReusableBlockEditor(templateId);
        else renderTemplateEditor(templateId);
      };
    });
    operatorView.querySelectorAll('.operator-template-delete').forEach((button) => button.onclick = async () => {
      const row = button.closest('tr');
      const template = templates.find((item) => item.id === row.dataset.templateId);
      const noun = isReusableTemplateType(template?.templateType) ? 'заготовку' : 'шаблон';
      if (!window.confirm(`Удалить ${noun} «${template?.name || ''}»?`)) return;
      await operatorApi(`/api/templates/${encodeURIComponent(row.dataset.templateId)}`, { method: 'DELETE' });
      await renderTemplatesPage();
    });
    operatorView.querySelectorAll('.operator-template-create-post').forEach((button) => button.onclick = async () => {
      const row = button.closest('tr');
      button.disabled = true;
      try {
        const created = await operatorApi(`/api/templates/${encodeURIComponent(row.dataset.templateId)}/create-post`, { method: 'POST', body: '{}' });
        if (created.warnings?.length) {
          window.alert(`Публикация создана. Недоступные площадки пропущены: ${created.warnings.map((warning) => warning.accountId).join(', ')}`);
        }
        operatorGo('/content');
      } catch (error) {
        button.disabled = false;
        operatorView.querySelector('#operator-template-result').innerHTML = `<div class="operator-result error">${operatorEsc(error instanceof Error ? error.message : String(error))}</div>`;
      }
    });
  } catch (error) {
    operatorView.innerHTML = `<div class="card error">${operatorEsc(error instanceof Error ? error.message : String(error))}</div>`;
  }
}

const CUSTOM_ROUTES = new Map([
  ['/socials', renderSocialsPage],
  ['/sources', renderSourcesPage],
  ['/templates', renderTemplatesPage]
]);
const LEGACY_ROUTES = new Map([
  ['/overview', '.nav[data-view="dashboard"]'],
  ['/calendar', '#calendar-nav'],
  ['/content', '.nav[data-view="posts"]'],
  ['/library', '#content-library-nav'],
  ['/projects', '.nav[data-view="projects"]'],
  ['/schedule', '.nav[data-view="schedules"]'],
  ['/journal', '.nav[data-view="events"]'],
  ['/backups', '.nav[data-view="backups"]'],
  ['/diagnostics', '#diagnostics-nav']
]);

function operatorSetActive(path) {
  document.querySelectorAll('.nav').forEach((item) => item.classList.toggle('active', item.dataset.route === path));
}
function operatorNormalizePath(path) {
  return CUSTOM_ROUTES.has(path) || LEGACY_ROUTES.has(path) ? path : '/overview';
}
async function operatorRenderCustom(path, updateHistory = true) {
  if (updateHistory && window.location.pathname !== path) history.pushState({}, '', path);
  operatorSetActive(path);
  operatorView.innerHTML = '<div class="muted">Загрузка…</div>';
  await CUSTOM_ROUTES.get(path)();
  window.dispatchEvent(new CustomEvent('publikator:operator-route-rendered', { detail: { path } }));
}
function operatorGo(path, replace = false) {
  const normalized = operatorNormalizePath(path);
  if (CUSTOM_ROUTES.has(normalized)) {
    if (replace) history.replaceState({}, '', normalized + (window.location.pathname === normalized ? window.location.search : ''));
    operatorRenderCustom(normalized, !replace);
    return;
  }
  if (replace) history.replaceState({}, '', normalized);
  else if (window.location.pathname !== normalized) history.pushState({}, '', normalized);
  const button = document.querySelector(LEGACY_ROUTES.get(normalized));
  if (!button) return;
  operatorRouting = true;
  button.click();
  operatorRouting = false;
  operatorSetActive(normalized);
}

document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const button = target?.closest('.nav[data-route]');
  if (!button || operatorRouting) return;
  const path = operatorNormalizePath(button.dataset.route || '/overview');
  if (CUSTOM_ROUTES.has(path)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    operatorRenderCustom(path, true);
  } else {
    if (window.location.pathname !== path) history.pushState({}, '', path);
    setTimeout(() => operatorSetActive(path), 0);
  }
}, true);

window.addEventListener('popstate', () => {
  if (!operatorApp?.classList.contains('hidden')) operatorGo(window.location.pathname, true);
});

function operatorRouteWhenVisible() {
  if (!operatorApp || operatorApp.classList.contains('hidden')) { operatorInitialRouted = false; return; }
  if (operatorInitialRouted) return;
  operatorInitialRouted = true;
  const normalized = operatorNormalizePath(window.location.pathname);
  operatorGo(normalized, true);
}
const operatorAppObserver = new MutationObserver(operatorRouteWhenVisible);
if (operatorApp) operatorAppObserver.observe(operatorApp, { attributes: true, attributeFilter: ['class'] });
setTimeout(operatorRouteWhenVisible, 0);
