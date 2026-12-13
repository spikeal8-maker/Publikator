const by=id=>document.getElementById(id);
const field=name=>by('portrait-'+name);
const normalize=s=>s.toLowerCase().replace(/ё/g,'е').replace(/[^a-zа-я0-9]+/g,' ').trim();
const includes=(q,what)=>(' '+normalize(q)+' ').includes(' '+normalize(what)+' ');
export function wantsPortrait(q){
  return !/без (?:моего )?(?:фото|лица|референса)|^как |^где |^можно ли /iu.test(q)&&
    /(?:сделай|нарисуй|изобрази|сгенерируй|создай|помести|покажи|добавь|перенеси|представь|поставь)[^.!?\n]{0,80}(?:меня|со мной|моим лицом|где я|как я)|(?:по|используй|возьми|на основе|на основании) (?:мо[её](?:го|му)?|мой) (?:фото|сним|лиц|референс)|\/портрет/iu.test(q);
}
function formatOf(q){
  if(/шортс|shorts|рилс|reels|коротк.{0,4} ролик/iu.test(q))return 'short';
  if(/сторис|сториз|историю|для истории/iu.test(q))return 'story';
  if(/только фото|без поста|только картинк/iu.test(q))return 'image';
  if(/(?:^|[^а-я])(?:пост|публикаци|черновик)/iu.test(q))return 'post';
  return '';
}
function timeOf(q){
  const day=q.match(/послезавтра|завтра|сегодня|\d{1,2}\.\d{1,2}\.20\d\d|20\d\d-\d\d-\d\d/giu)?.at(-1);
  const clock=q.replace(/\d{1,2}\.\d{1,2}\.20\d\d/gu,'').match(/(?:^|[^\d.])([01]?\d|2[0-3])[:.]([0-5]\d)(?!\d)/u);
  const hour=q.match(/(?:^|\s)в\s+([01]?\d|2[0-3])(?:\s*(?:часа?|часов|утра|вечера))?(?:\s|[.,!]|$)/iu);
  if(!day||(!clock&&!hour))return '';
  let h=Number(clock?.[1]||hour[1]);
  if(/вечера/iu.test(q)&&h<12)h+=12;
  return day+' в '+String(h).padStart(2,'0')+':'+(clock?.[2]||'00');
}
function action(text,fn){
  const b=document.createElement('button');b.type='button';b.textContent=text;b.onclick=fn;
  by('studio-actions').prepend(b);
}
function microphone(api){
  const box=by('dictation'),toggle=by('dictation-toggle'),status=by('dictation-state');
  let stream,record,timer,receiver,epoch=0;
  function release(){
    clearTimeout(timer);
    if(record?.state==='recording')record.stop();
    stream?.getTracks().forEach(t=>t.stop());
    stream=record=null;
  }
  box.onclose=()=>{epoch++;release();};
  by('dictation-close').onclick=by('dictation-cancel').onclick=()=>box.close();
  window.addEventListener('pagehide',()=>{epoch++;release();});
  const failed=e=>{
    release();toggle.disabled=false;toggle.textContent='Начать запись';
    status.textContent=e.name==='NotAllowedError'?'Нет доступа к микрофону. Разрешите его в браузере или введите текст.':e.message||'Запись недоступна.';
  };
  toggle.onclick=async()=>{
    if(record?.state==='recording'){toggle.disabled=true;record.stop();return;}
    const run=++epoch;
    toggle.disabled=true;
    try{
      if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder)throw Error('Для записи нужен браузер с микрофоном и HTTPS.');
      const mic=await navigator.mediaDevices.getUserMedia({audio:true});
      if(!box.open||run!==epoch){mic.getTracks().forEach(t=>t.stop());return;}
      stream=mic;
      const mimeType=['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'].find(t=>MediaRecorder.isTypeSupported(t));
      if(!mimeType)throw Error('Формат записи этого браузера не поддерживается.');
      const chunks=[];
      record=new MediaRecorder(stream,{mimeType,audioBitsPerSecond:64000});
      record.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      record.onerror=()=>{if(run===epoch){epoch++;failed(Error('Ошибка записи.'));}};
      record.onstop=async()=>{
        if(run!==epoch)return;
        release();
        if(!box.open)return;
        status.textContent='Распознаю речь…';toggle.disabled=true;
        try{
          const body=new FormData(),type=mimeType.split(';')[0];
          const blob=new Blob(chunks,{type});
          if(!blob.size||blob.size>4194304)throw Error('Запишите ответ ещё раз, до 4 МБ.');
          body.append('file',blob,'voice.'+(type==='audio/mp4'?'m4a':type.split('/')[1]));
          const data=await api('/api/assistant/dictate',{method:'POST',headers:{'x-dictate-consent':'polza'},body});
          if(run!==epoch||!box.open)return;
          box.close();receiver(data.text);
        }catch(e){if(run===epoch)failed(e);}
      };
      record.start();toggle.disabled=false;toggle.textContent='Остановить и распознать';
      status.textContent='Идёт запись. «Отмена» удалит её без отправки.';
      timer=setTimeout(()=>{if(record?.state==='recording')record.stop();},60000);
    }catch(e){if(run===epoch)failed(e);}
  };
  return target=>{
    receiver=text=>{
      target.value=(target.value.trim()+' '+text).trim().slice(0,target.maxLength);
      target.dispatchEvent(new Event('input',{bubbles:true}));target.focus();
    };
    status.textContent='Нажмите «Начать запись» и говорите.';
    toggle.textContent='Начать запись';toggle.disabled=false;box.showModal();
  };
}
export function createPortrait({api,toast,submit,hasAttachments}){
  const modal=by('portrait'),input=by('message-input'),mic=microphone(api);
  let profile,format='',loading=false,submitting=false;
  const endpoint='/api/assistant/portrait';
  const checked=()=>[...field('accounts').querySelectorAll('input:checked')].map(e=>e.value);
  const modes={
    post:'Пост с фото сохранится как черновик. Для календаря выберите получателя и время.',
    short:'Вертикальный MP4 из фото с озвучкой. Сохранится в чате без отправки на YouTube.',
    story:'Вертикальное фото 9:16 для истории. Сохранится в чате без отправки.',
    image:'Готовое фото появится в этом чате без публикации.'
  };
  function render(){
    field('post').hidden=format!=='post';
    for(const b of field('formats').children)b.setAttribute('aria-pressed',String(format===b.dataset.kind));
    field('detail').textContent=modes[format]||'Выберите формат или ответьте голосом.';
    const ids=checked();
    const names=(profile?.accounts||[]).filter(a=>ids.includes(a.id)).map(a=>a.name);
    field('choice').textContent=format==='post'?(names.join(', ')||'Без получателя')+' · '+(field('time').value.trim()||'Без даты'):'';
    field('submit').disabled=loading||submitting||!format||!profile?.available||!profile?.photo||!field('text').value.trim();
    field('remove').disabled=field('pick').disabled=loading||submitting;
  }
  function understand(q){
    const kind=formatOf(q);
    if(kind)format=kind;
    const time=timeOf(q);
    if(time)field('time').value=time;
    if(/без даты|без времени/iu.test(q))field('time').value='';
    const accounts=profile?.accounts||[];
    const names=accounts.filter(a=>includes(q,a.name));
    for(const [key,words] of Object.entries({telegram:['telegram','телеграм','телеграме','тг'],max:['max','макс','максе'],vk:['vk','вк','вконтакте']})){
      if(!words.some(word=>includes(q,word))||names.some(a=>a.platform===key))continue;
      const group=accounts.filter(a=>a.platform===key);
      if(group.length===1)names.push(group[0]);
    }
    const ids=new Set(names.filter(a=>accounts.filter(b=>normalize(a.name)===normalize(b.name)).length===1).map(a=>a.id));
    if(ids.size||/без получателя|без канала/iu.test(q)){
      for(const box of field('accounts').querySelectorAll('input'))box.checked=ids.has(box.value);
    }
    render();
  }
  function show(state){
    profile=state;
    const photo=field('preview');
    if(state.photo)photo.src='data:image/jpeg;base64,'+state.photo;else photo.removeAttribute('src');
    photo.hidden=field('remove').hidden=!state.photo;
    field('empty').hidden=!!state.photo;
    field('pick').textContent=state.photo?'Заменить фото':'Выбрать фото';
    field('note').textContent=!state.available?'Добавьте Polza AI с правами действий в настройках.':state.photo?'Снимок сохранён.':'Загрузите чёткое фото лица без других людей. JPG, PNG или WebP до 8 МБ.';
    field('accounts').replaceChildren(...state.accounts.map(a=>{
      const label=document.createElement('label'),box=document.createElement('input');
      box.type='checkbox';box.value=a.id;box.onchange=render;
      label.append(box,a.name+' · '+a.platform.toUpperCase());return label;
    }));
    field('agree').checked=false;
    understand(field('text').value);understand(field('answer').value);
  }
  async function update(opts){
    if(loading)return;
    loading=true;field('error').textContent='';render();
    try{const state=await api(endpoint,opts);if(modal.open)show(state);}
    catch(e){field('error').textContent=e.message;}
    finally{loading=false;render();}
  }
  function open(){
    if(hasAttachments())return toast('Уберите обычные вложения и выберите снимок через «Моё фото».',true);
    if(loading||modal.open)return;
    field('form').reset();profile=null;format='';
    field('text').value=input.value;field('note').textContent='Открываю профиль…';
    field('accounts').replaceChildren();field('remove').hidden=true;
    modal.showModal();void update();
  }
  field('settings').onclick=()=>{by('settings').close();open();};
  field('close').onclick=()=>modal.close();
  modal.onclose=()=>{profile=null;field('preview').removeAttribute('src');field('preview').hidden=true;};
  field('pick').onclick=()=>field('file').click();
  field('file').onchange=()=>{
    const file=field('file').files[0];field('file').value='';
    if(!file||!profile)return;
    if(file.size>8388608){field('error').textContent='Максимум 8 МБ.';return;}
    const body=new FormData();body.append('file',file);
    void update({method:'PUT',body,headers:{'x-portrait-revision':profile.revision}});
  };
  field('remove').onclick=()=>{
    if(confirm('Удалить личное фото с сервера? Созданные материалы останутся.'))
      void update({method:'DELETE',body:'{}',headers:{'x-portrait-revision':profile.revision}});
  };
  for(const b of field('formats').children)b.onclick=()=>{format=b.dataset.kind;render();};
  field('text').oninput=e=>understand(e.target.value);
  field('time').oninput=render;
  field('answer').oninput=e=>understand(e.target.value);
  field('mic').onclick=()=>mic(field('answer'));
  field('form').onsubmit=async e=>{
    e.preventDefault();
    if(field('submit').disabled||!field('agree').checked)return;
    const portrait={revision:profile.revision,consent:true,format,
      accounts:format==='post'?checked():[],time:format==='post'?field('time').value.trim():''};
    if(portrait.time&&!portrait.accounts.length){field('error').textContent='Для календаря выберите хотя бы один канал.';return;}
    const message=[field('text').value.trim(),field('answer').value.trim()].filter(Boolean).join('\n');
    submitting=true;render();field('error').textContent='';
    try{await submit(message,portrait);modal.close();}
    catch(error){field('error').textContent=error.message;}
    finally{submitting=false;render();}
  };
  by('dictate-message').onclick=()=>mic(input);
  action('Моё фото',open);
  return {open};
}
