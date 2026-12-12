// A proposal never enters composer state or recovery until the owner inserts it.
export function mountComposerAi({host,request,locked,append,getText}) {
  const panel = document.createElement('details');
  panel.className = 'qc-ai';
  panel.innerHTML = `
    <summary>Написать с ИИ</summary>
    <div class="qc-ai-fields">
      <div><a href="/assistant.html" target="_blank" rel="noopener">Настроить модели в чате</a></div>
      <label>Модель<select id="qc-ai-model"></select></label>
      <label>Тема и пожелания<input id="qc-ai-topic" maxlength="500" placeholder="Например, короткий анонс мастерской"></label>
      <button type="button" class="qc-subtle" id="qc-ai-use-text">Взять за основу текст публикации</button>
      <label>Материал из статьи или таблицы<textarea id="qc-ai-material" maxlength="20000" rows="4" placeholder="Вставьте текст или факты. Ссылки не открываются."></textarea></label>
      <small>Можно скопировать две соседние ячейки «Тема» и «Материал» и вставить их в поле темы. Модель получит только эти два поля. Облачный запрос может быть платным.</small>
      <div class="qc-buttons"><button type="button" class="qc-subtle" id="qc-ai-generate">Подготовить текст</button></div>
      <div role="status" id="qc-ai-status"></div>
      <div id="qc-ai-result" hidden>
        <label>Проверьте и поправьте вариант<textarea rows="6" maxlength="20000" id="qc-ai-proposal"></textarea></label>
        <div class="qc-buttons"><button type="button" class="qc-primary" id="qc-ai-apply">Добавить в конец публикации</button></div>
      </div>
    </div>`;
  host.after(panel);
  const el = key => panel.querySelector('#qc-ai-' + key);
  const models = el('model'), topic = el('topic'), material = el('material');
  const status = el('status'), result = el('result'), proposal = el('proposal');
  let loading = false, generating = false;
  panel.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target === topic) event.preventDefault();
  });
  el('use-text').onclick = () => {
    if (generating || locked()) return;
    const source = getText?.().trim();
    if (!source) { status.textContent='Сначала введите текст публикации.'; return; }
    if (source.length > material.maxLength) { status.textContent='Скопируйте нужную часть поста в поле материала.'; return; }
    if (material.value && material.value !== source && !window.confirm('Заменить исходный материал текстом публикации?')) return;
    material.value = source;
    if (!topic.value) topic.value = 'Предложи короткую версию поста, сохрани факты и тон автора.';
    status.textContent = 'Проверьте материал и выберите модель. Запрос ещё не отправлен.';
    topic.focus();
  };
  panel.addEventListener('toggle',async () => {
    if (!panel.open || loading || generating || locked()) return;
    loading = true;
    const previous = models.value;
    models.replaceChildren();
    status.textContent = 'Загружаем подключения…';
    try {
      const {connections} = await request('/api/assistant/connections');
      for (const c of connections.filter(row => row.enabled)) {
        const label = c.name + ' · ' + c.model + ' (' + c.provider + ')';
        const option = new Option(label,c.id);
        option.dataset.revision = String(c.revision);
        models.add(option);
      }
      if (previous || models.length > 1 || connections.some(c=>c.enabled && !['llamacpp','ollama'].includes(c.provider))) {
        models.prepend(new Option('Выберите модель',''));
        models.value = [...models.options].some(o=>o.value===previous) ? previous : '';
      }
      status.textContent = models.length ? '' : 'Подключите модель в настройках чата, затем закройте и снова откройте этот блок.';
    } catch (error) { status.textContent = error.message; }
    finally { loading = false; }
  });
  topic.addEventListener('paste',event => {
    const row = event.clipboardData?.getData('text/plain')?.replace(/\r?\n$/,'');
    if (!row?.includes('\t')) return;
    event.preventDefault();
    const cells = row.split('\t');
    if (cells.length !== 2 || /[\r\n]/.test(row) || cells[0].length > 500 || cells[1].length > 20000) {
      status.textContent = 'Скопируйте одну строку из двух ячеек или вставьте тему и материал по отдельности.';
      return;
    }
    if ((topic.value || material.value) && !window.confirm('Заменить тему и материал данными из таблицы?')) return;
    [topic.value,material.value] = cells;
    status.textContent = 'Тема и материал вставлены. Проверьте их перед запросом.';
  });
  el('generate').addEventListener('click',async () => {
    if (generating || loading || locked()) return;
    if (!models.value) { status.textContent = 'Выберите подключённую модель.'; models.focus(); return; }
    if (!topic.value.trim()) { status.textContent = 'Укажите тему публикации.'; topic.focus(); return; }
    if (!result.hidden && proposal.value && !window.confirm('Получить новый вариант вместо текущего?')) return;
    const input = {topic:topic.value.trim(), material:material.value.trim(),
      connectionId:models.value, expectedRevision:Number(models.selectedOptions[0].dataset.revision)};
    generating = true;
    status.textContent = 'Модель готовит текст…';
    const fields = [topic,material,models,proposal,el('generate'),el('apply')];
    for (const field of fields) field.disabled = true;
    try {
      const response = await request('/api/assistant/compose-text',{method:'POST',body:JSON.stringify(input)});
      if (!panel.isConnected) return;
      proposal.value = response.text;
      result.hidden = false;
      status.textContent = 'Вариант готов. Текст публикации пока не изменён.';
      if (panel.open) proposal.focus();
    } catch (error) { status.textContent = error.message; }
    finally {
      generating = false;
      if (!locked()) for (const field of fields) field.disabled = false;
    }
  });
  el('apply').addEventListener('click',() => {
    if (locked() || generating || result.hidden || !proposal.value.trim()) return;
    append(proposal.value.trim());
    proposal.value = '';
    result.hidden = true;
    panel.open = false;
  });
}
