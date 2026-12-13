/**
 * Live provider model picker. A successful model-list request proves only that
 * discovery works. Tool-use readiness is verified separately by the saved
 * connection's harmless publikator_connection_probe.
 */
export function createModelPicker({api, getConnections, getEditId, onDiscoveryFailure, onModelsChange}) {
  const $ = id => document.getElementById(id);
  let serial = 0, timer = null, last = [], currentModel = '';
  const kind = () => $('provider-kind').value;
  const rawUrl = () => $('provider-url').value.trim();
  const address = () => {
    const value = rawUrl();
    if (!isLocal() || !value || value.includes('://')) return value;
    const server = new URL('http://' + value);
    if (!server.port && !/:(?:80)$/.test(value.split('/')[0])) server.port = kind() === 'ollama' ? '11434' : '8080';
    return server.href;
  };
  const url = () => { try { return address(); } catch { return ''; } };
  const isLocal = () => ['ollama','llamacpp'].includes(kind());
  const key = () => kind() === 'ollama' ? '' : $('provider-key').value.trim();
  const oldConnection = () => getConnections().find(x => x.id === getEditId());
  const message = (text, level='') => {
    $('models-status').textContent = text;
    $('models-status').className = 'models-status ' + level;
  };
  function setOptions(models, selected = '') {
    const select = $('provider-model');
    select.replaceChildren(new Option('Выберите модель', ''));
    for (const m of models) {
      const description = isLocal() ? m.id : [
        m.label && m.label !== m.id ? m.label : m.id,
        m.parameterSize,
        m.cloud ? 'облачная модель Ollama' : null,
        m.contextWindow ? 'контекст ' + Intl.NumberFormat('ru-RU').format(m.contextWindow) : null
      ].filter(Boolean).join(' · ');
      select.add(new Option(description, m.id));
    }
    if (!isLocal() && selected && !models.some(m => m.id === selected)) {
      select.add(new Option(selected + ' (сохранённая модель, не обнаружена)', selected));
    }
    select.value = selected || '';
    last = models;
    $('provider-model-row').hidden = isLocal() && !models.length;
    onModelsChange();
  }
  function compatibleSavedKey() {
    const existing = oldConnection();
    if (kind() === 'llamacpp' && existing?.provider === 'llamacpp' && existing.hasKey) {
      try {
        const endpoint = new URL(url());
        return !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash &&
          ['/', '/v1', '/v1/'].includes(endpoint.pathname) && endpoint.origin + '/v1' === existing.baseUrl;
      } catch { return false; }
    }
    return Boolean(existing?.hasKey && existing.provider === kind() &&
      existing.baseUrl.replace(/\/$/, '') === url().replace(/\/$/, ''));
  }
  function canQuery(showReason = true) {
    if (!url()) { if (showReason) message(rawUrl() ? 'Проверьте адрес сервера.' : (isLocal() ? '' : 'Введите адрес сервера.'), 'info'); return false; }
    if (!isLocal() && !key() && !compatibleSavedKey()) {
      if (showReason) message('Для ' + $('provider-kind').selectedOptions[0].text +
        ' нужен API-ключ. Укажите его, и список моделей загрузится автоматически.', 'info');
      return false;
    }
    return true;
  }
  function selected() {
    return (isLocal() ? '' : $('provider-manual-model').value.trim()) || $('provider-model').value || '';
  }
  function providerHint() {
    const p=kind();
    const hostHint=p === 'ollama'
      ? 'Пример для соседнего компьютера: http://192.168.1.50:11434. Проверьте, что Ollama принимает подключения из сети сервера Publikator.'
      : p === 'llamacpp' ? 'Введите адрес запущенного llama-server. Для работы с Publikator модель должна поддерживать вызовы инструментов.'
      : p === 'polza' ? 'Создайте API-ключ в кабинете polza.ai. Выберите текстовую модель для чата. При сохранении будет отправлен короткий тест, который может тарифицироваться. Медиа выбираются отдельно.'
      : p === 'deepseek' ? 'DeepSeek: используется ваш ключ API. Доступные именно ему модели определяются запросом к DeepSeek.'
      : p === 'openai' ? 'OpenAI: введите API-ключ аккаунта OpenAI Platform. Список моделей определяется по этому ключу.'
      : 'Совместимый HTTPS API: провайдер должен поддерживать GET /models и вызов инструментов.';
    $('provider-guide').textContent = hostHint;
    $('provider-key').required = !isLocal() && !compatibleSavedKey();
    $('provider-key-row').hidden = p === 'ollama';
    $('provider-key-label').textContent = p === 'llamacpp' ? 'API-ключ (если требуется)' : 'API-ключ';
    const placeholder = compatibleSavedKey() ? 'Ключ сохранён' : '';
    $('provider-key').placeholder = placeholder || (p === 'llamacpp' ? 'Без ключа оставьте пустым' : 'Введите API-ключ');
  }
  async function discover({quiet = false} = {}) {
    const id = ++serial;
    if (timer) { clearTimeout(timer); timer = null; }
    if (!canQuery(true)) { setOptions([], currentModel); return []; }
    const existing = oldConnection();
    const body = {
      provider:kind(), baseUrl:url(), apiKey:key(),
      ...(existing?.id ? {id:existing.id} : {})
    };
    message('Получаю установленные и доступные модели…', 'pending');
    try {
      const response = await api('/api/assistant/discover-models',
        {method:'POST', body:JSON.stringify(body)});
      if (id !== serial) return [];
      const details = Array.isArray(response.modelDetails) ? response.modelDetails :
        response.models.map(name=>({id:name,label:name,cloud:false}));
      const previouslySelected = selected() || currentModel;
      const candidate = details.some(x=>x.id === previouslySelected) ?
        previouslySelected : (isLocal() && details.length !== 1 ? '' : (response.suggestedModel || details[0]?.id || ''));
      setOptions(details, candidate);
      message(details.length && isLocal() ? '' : (details.length ? 'Найдено моделей: '+details.length+'.' : 'На сервере нет моделей.'), details.length ? 'ok' : 'info');
      if (!quiet && !details.length) throw new Error('Провайдер не вернул доступных моделей.');
      return details;
    } catch(error) {
      if (id === serial) {
        if (isLocal()) setOptions([], '');
        const reason = error instanceof Error ? error.message : 'Ошибка соединения';
        message('Не удалось получить список: ' + reason, 'error');
        if (existing?.baseUrl.replace(/\/$/, '') === body.baseUrl.replace(/\/$/, '')) onDiscoveryFailure(existing.id);
        if (!quiet) throw error;
      }
      return [];
    }
  }
  function cancel() { ++serial; if (timer) clearTimeout(timer); timer = null; }
  function schedule() {
    cancel();
    if (!canQuery(true)) return;
    timer = setTimeout(() => { timer=null; void discover({quiet:true}); }, 400);
  }
  function selectExisting(c, {discoverModels = true, models = []} = {}) {
    cancel();
    $('provider-manual-model').value = '';
    currentModel = c?.model || '';
    setOptions(models, currentModel);
    providerHint();
    if (discoverModels) schedule();

  }
  function onEndpointChange({addressChanged = false} = {}) {
    if (addressChanged && kind() === 'llamacpp') {
      // A typed credential belongs only to the server the owner entered it for.
      $('provider-key').value = '';
      providerHint();
    }
    cancel();
    $('provider-manual-model').value = '';
    currentModel = '';
    setOptions([], '');
    message('Загружаем модели…', 'pending');
    schedule();
  }
  return {discover, schedule, cancel, selectExisting, onEndpointChange,
    selected, message, key, address, models:()=>last};
}
