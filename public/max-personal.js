function panel(title, content) {
  const box=document.createElement('dialog');
  box.className='max-personal';
  box.innerHTML='<header><strong></strong><button type="button" class="secondary" aria-label="Закрыть">×</button></header>'+content+
    '<p role="status" aria-live="polite"></p>';
  box.querySelector('strong').textContent=title;
  box.querySelector('header button').onclick=()=>box.close();
  box.onclose=()=>box.remove();
  document.body.append(box);
  box.showModal();
  return box;
}

async function request(path,body) {
  const response=await fetch(path,{credentials:'same-origin',cache:'no-store',
    ...(body instanceof FormData ? {method:'POST',body} : body ?
      {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})});
  const data=await response.json().catch(()=>null);
  if(!response.ok || !data) throw Error(data?.error || 'Нет ответа от Публикатора.');
  return data;
}

export function personalLogin(){
  const box=panel('Личный профиль MAX',`
    <p data-guide>Проверяем подключение…</p>
    <img hidden width="232" height="232" alt="QR-код входа в MAX">
    <button hidden data-start>Получить QR-код</button>
    <button hidden data-forget class="secondary">Удалить сессию с сервера</button>
    <a href="/calendar">Открыть календарь</a>`);
  const guide=box.querySelector('[data-guide]'), qr=box.querySelector('img');
  const start=box.querySelector('[data-start]'), forget=box.querySelector('[data-forget]');
  const call=action=>request('/api/max-personal/login',{action});
  let timer, pending=false;
  box.addEventListener('close',()=>{
    clearTimeout(timer);
    qr.removeAttribute('src');
    if(pending) call('cancel').catch(()=>{});
  });
  async function update(action){
    start.hidden=forget.hidden=true;
    if(action==='start') pending=true;
    try {
      const result=await call(action);
      if(!box.open) return;
      pending=result.state==='waiting';
      qr.hidden=!pending;
      if(pending){
        guide.textContent='Отсканируйте код в MAX и подтвердите вход на своём телефоне.';
        qr.src='data:image/png;base64,'+result.image;
        timer=setTimeout(()=>update('poll'),2000);
        return;
      }
      qr.removeAttribute('src');
      start.hidden=Boolean(result.saved)||!['available','expired'].includes(result.state);
      forget.hidden=!result.saved;
      guide.textContent=({
        connected:'Вход подтверждён. Сессия зашифрована. Автопубликация пока отключена.',
        available:result.saved?'Сессия устарела. Удалите её для повторного входа.':'Войдите через приложение MAX на телефоне.',
        expired:'Срок действия кода истёк. Запросите новый.',
        unavailable:'Вход по QR-коду пока недоступен. В календаре уже можно сохранить личную историю с датой и временем. Она останется черновиком.'
      })[result.state] || 'Вход не подтверждён.';
    } catch(e) { qr.hidden=true; qr.removeAttribute('src'); guide.textContent=e.message; }
  }
  start.onclick=()=>update('start');
  forget.onclick=()=>{if(confirm('Удалить сохранённую сессию MAX с этого сервера?'))update('forget');};
  update('status');
}

export async function storyDraft(day, saved){
  const box=panel('История MAX · личный профиль',`
    <form>
      <label>Проект<select name="projectId" required></select></label>
      <label>Название в календаре<input name="title" maxlength="100" placeholder="Личная история"></label>
      <label>Дата и время<input name="local" type="datetime-local" required></label>
      <small data-zone></small>
      <label>Фото или видео<input type="file" name="media" accept="image/jpeg,image/png,image/webp,video/mp4" required></label>
      <small>Фото впишем в кадр 9:16. Видео — вертикальный MP4 9:16, H.264.</small>
      <div data-preview></div>
      <small>Черновик останется в календаре. В указанное время отправки не будет.</small>
      <button disabled type="submit">Сохранить в календаре</button>
    </form>`);
  const form=box.querySelector('form'), fields=form.elements, send=form.querySelector('button');
  const preview=form.querySelector('[data-preview]'), status=box.querySelector('[role=status]');
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  fields.local.value=day+'T12:00';
  form.querySelector('[data-zone]').textContent='Часовой пояс устройства · '+zone;
  let url;
  box.addEventListener('close',()=>{if(url)URL.revokeObjectURL(url);});
  fields.media.onchange=()=>{
    if(url)URL.revokeObjectURL(url);
    preview.replaceChildren();
    const file=fields.media.files[0];
    if(!file)return;
    const video=file.type==='video/mp4';
    const node=document.createElement(video?'video':'img');
    if(video){node.controls=true;node.playsInline=true;}
    else node.alt='Предпросмотр истории';
    node.src=url=URL.createObjectURL(file);
    preview.append(node);
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if(send.disabled)return;
    send.disabled=true;
    status.textContent='Сохраняем…';
    const body=new FormData();
    for(const key of ['projectId','title','local'])body.append(key,fields.namedItem(key).value);
    body.append('timezone',zone);
    body.append('media',fields.media.files[0]);
    try {
      const data=await request('/api/max-personal/stories',body);
      box.close();
      saved(data.scheduledAtUtc);
    } catch(e){status.textContent=e.message;send.disabled=false;}
  };
  try{
    const projects=await request('/api/projects');
    for(const p of projects)fields.projectId.add(new Option(p.name,p.id));
    if(!projects.length)status.textContent='Сначала создайте проект.';
    else send.disabled=false;
  }catch(e){status.textContent=e.message;}
}
