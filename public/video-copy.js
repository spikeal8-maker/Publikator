// Processing is explicitly requested. A generated clip is never auto-attached.
export function mountVideoCopy(host, note) {
  const panel = document.createElement('details');
  panel.className = 'video-copy';
  panel.innerHTML = `<summary>Подготовить копию MP4</summary>
    <div class="clip-body">
      <p>Публикатор обработает короткий ролик на вашем сервере. Исходный файл не изменится. Для публикации нажмите «Добавить копию» и отдельно сохраните пост.</p>
      <p data-clip="limits"></p>
      <label>Исходный MP4<input type="file" accept="video/mp4" data-clip="source"></label>
      <div class="clip-options">
        <label>Пропорции<select data-clip="preset"></select></label>
        <label>Кадр<select data-clip="fit"><option value="contain">Целиком с полями</option><option value="crop">Обрезать по центру</option></select></label>
      </div>
      <button type="button" class="secondary" data-clip="run" disabled>Подготовить видео</button>
      <div role="status" aria-live="polite"></div>
      <div data-clip="result" hidden><video controls playsinline preload="metadata" aria-label="Просмотр копии"></video>
        <button type="button" class="primary" data-clip="attach">Добавить копию</button>
        <a data-clip="download" download>Скачать MP4</a>
      </div>
    </div>`;
  note.after(panel);
  const control = key => panel.querySelector('[data-clip="' + key + '"]');
  const status = panel.querySelector('[role=status]');
  const video = panel.querySelector('video');
  const picker = control('source');
  video.addEventListener('error',()=>{
    if (url && video.getAttribute('src')===url) status.textContent = 'Браузер не открыл MP4. Скачайте копию и проверьте её перед добавлением.';
  });
  const run = control('run');
  const endpoint = '/api/video/copy';
  const abort = new AbortController();
  let active = false, limits, output, url;
  function reset() {
    status.textContent = '';
    if (url) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      control('download').removeAttribute('href');
      URL.revokeObjectURL(url);
    }
    output = url = null;
    control('result').hidden = true;
  }
  const removal = new MutationObserver(()=>{
    if (panel.isConnected) return;
    abort.abort();
    removal.disconnect();
    reset();
  });
  removal.observe(document.body,{childList:true});
  const names = {square:'1:1',portrait:'4:5',vertical:'9:16',wide:'16:9'};
  panel.addEventListener('toggle',async()=>{
    if (!panel.open) { video.pause(); return; }
    if (active || limits) return;
    active = true;
    try {
      const response = await fetch(endpoint,{signal:abort.signal});
      if (!response.ok) throw new Error();
      const data = await response.json();
      for (const {key,width,height} of data.frames)
        control('preset').add(new Option(names[key] + ' · ' + width + ' × ' + height,key));
      limits = data;
      control('limits').textContent = 'MP4 · H.264 · AAC или без звука · до ' + limits.maxSeconds + ' с · до ' +
        (limits.maxBytes/1048576).toLocaleString('ru-RU') + ' МБ. Вертикальное видео остаётся вложением обычного поста.';
      run.disabled = false;
    } catch { status.textContent = 'Не удалось получить форматы. Проверьте вход владельца и откройте блок снова.'; }
    finally { active = false; }
  });
  for (const el of [picker,control('preset'),control('fit')]) el.addEventListener('change',reset);
  run.onclick = async () => {
    if (active || !limits) return;
    const input = picker.files[0];
    reset();
    if (!input || input.type !== 'video/mp4' || !input.size || input.size > limits.maxBytes) {
      status.textContent = 'Выберите файл MP4 в пределах указанного размера.';
      return;
    }
    const controls = [run,picker,control('preset'),control('fit')];
    active = true;
    controls.forEach(el=>el.disabled=true);
    status.textContent = 'Готовим видео…';
    try {
      const form = new FormData();
      form.set('file',input);
      const preset = control('preset').value;
      const params = new URLSearchParams({preset,fit:control('fit').value});
      const response = await fetch(endpoint+'?'+params,{method:'POST',body:form,signal:abort.signal});
      if (!response.ok) {
        const problem = await response.json();
        status.textContent = problem.error || 'Проверьте параметры MP4.';
        return;
      }
      const blob = await response.blob();
      if (blob.type !== 'video/mp4' || !blob.size || !panel.isConnected) throw new Error();
      output = new File([blob],'clip-'+preset+'.mp4',{type:'video/mp4'});
      url = URL.createObjectURL(output);
      video.src = control('download').href = url;
      control('download').download = output.name;
      control('result').hidden = false;
      status.textContent = 'Проверьте кадр и звук. Копия ещё не добавлена.';
    } catch { status.textContent = 'Не удалось подготовить копию. Проверьте соединение и формат файла.'; }
    finally {
      active = false;
      controls.forEach(el=>el.disabled=false);
    }
  };
  control('attach').onclick = () => {
    if (active || !output || !panel.isConnected) return;
    const editor = host.closest('form');
    const input = host.querySelector('#qc-video-file');
    if (input) {
      if (input.disabled) { status.textContent = 'Удалите ранее выбранный ролик или освободите место для видео.'; return; }
      const transfer = new DataTransfer();
      transfer.items.add(output);
      input.files = transfer.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
      panel.open = false;
      reset();
    } else if (editor?.uploadPublicationFiles && editor.dataset.mediaBusy !== '1' && !editor.querySelector('#media-file').disabled) {
      video.pause();
      editor.uploadPublicationFiles([output]);
    } else status.textContent = 'Сейчас добавить копию нельзя. Проверьте доступность загрузки и число вложений.';
  };
}
