import {defaults,preferredMedia} from './assistant-media.js';
const labels={image:'Картинка',search:'Поиск',rewrite:'Обработка',speech:'Озвучка',video:'Видео',file:'Файл'};
const el=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
const button=(text,action)=>{
  const b=el('button',text);b.type='button';b.onclick=action;return b;
};
const modes={
  image:'Укажите, что нарисовать. В облако уйдёт только описание. Результат можно передать в обычный пост.',
  search:'Polza AI найдёт материалы в интернете и вернёт ссылки. История и данные Публикатора в поиск не попадут.',
  rewrite:'Выберите любую подключённую модель. Ей будут переданы текст и задание без истории и инструментов.',
  speech:'Озвучка в MP3 через Polza AI · голос Alloy.',
  video:'Короткий ролик через Polza AI · Wan 2.6 или Veo Lite · 720p. Скопируйте номер после заказа.',
  file:'Текст можно отредактировать и сохранить на этом устройстве. Для таблицы разделяйте столбцы табуляцией.'
};
function fileFrom(text,format){
  let body=text;
  if(format==='csv')body='\uFEFF'+text.split(/\r?\n/).map(row=>row.split('\t').map(cell=>{
    const safe=/^[\s\u0000-\u001f]*[=+@-]/.test(cell)?"'"+cell:cell;
    return '"'+safe.replaceAll('"','""')+'"';
  }).join(';')).join('\r\n');
  return new File([body],'publikator.'+format,{type:format==='csv'?'text/csv;charset=utf-8':'text/plain;charset=utf-8'});
}
function download(file){
  const a=el('a','');a.href=URL.createObjectURL(file);a.download=file.name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
export function createStudio(ctx){
  const root=document.createElement('dialog');
  root.id='studio';root.setAttribute('aria-labelledby','studio-title');
  root.innerHTML=`<div class="dialog-head"><h2 id="studio-title">Инструменты чата</h2><button type="button" aria-label="Закрыть инструменты" data-s="close">×</button></div>
    <div class="studio-body">
    <div class="studio-tabs" data-s="tabs"></div>
    <p data-s="hint"></p>
    <div class="studio-row" data-s="service"><label>Подключение<select data-s="connections"></select></label><button type="button" data-s="settings">Настроить</button></div>
    <div class="studio-row" data-s="sizes">
      <label>Модель изображения<input data-s="model" list="studio-models" maxlength="150"></label>
      <datalist id="studio-models"></datalist>
      <label>Размер<select data-s="size"><option value="auto">Авто</option><option value="1024x1024">Квадрат · 1024 × 1024</option><option value="1024x1536">Портрет · 1024 × 1536</option><option value="1536x1024">Альбом · 1536 × 1024</option></select></label>
    </div>
    <label data-s="task">Что сделать<input data-s="instruction" value="Составь короткий пост по материалу. Сохрани ссылки и факты." maxlength="600"></label>
    <label><span data-s="inputLabel"></span><textarea rows="5" data-s="prompt" maxlength="20000"></textarea></label>
    <label data-s="readFile">Взять текст из файла<input type="file" accept=".txt,.md,.csv,.json,.tsv" data-s="file"></label>
    <label data-s="summaryRow">Ответ по найденным страницам<select data-s="summary"></select></label>
    <label data-s="formatRow">Формат файла<select data-s="format"><option value="txt">Текст · TXT</option><option value="md">Markdown · MD</option><option value="csv">Таблица · CSV</option></select></label>
    <div class="studio-row" data-s="jobRow"><label>Номер задания<input data-s="job" placeholder="gen_…" maxlength="124"></label><button type="button" data-s="check">Проверить статус</button></div>
    <div class="studio-row"><button type="button" class="primary" data-s="go"></button><span data-s="price"></span></div>
    <div data-s="state" role="status" aria-live="polite"></div>
    <div data-s="result" hidden></div></div>`;
  document.body.append(root);
  const field=name=>root.querySelector('[data-s="'+name+'"]');
  const prompt=field('prompt'), picker=field('connections'), status=field('state'), result=field('result');
  let action='image', active=false, url, last='', selectedJob=null;
  let local={};
  const localTools=()=>[
    ...(local.search&&action==='search'?[{id:'local-search',provider:'local',name:'Поиск Публикатора',model:'Веб и статьи',enabled:true}]:[]),
    ...(local.image&&action==='image'?[{id:'local-image',provider:'local',name:'ComfyUI',model:local.checkpoint,enabled:true}]:[])
  ];
  const connection=()=>[...localTools(),...ctx.connections()].find(c=>c.id===picker.value && c.enabled);
  const say=text=>status.textContent=text;
  const clear=()=>{
    if(url)URL.revokeObjectURL(url);
    url=null;result.replaceChildren();result.hidden=true;
  };
  let catalog=[];
  const setModel=()=>{
    const polza=connection()?.provider==='polza';
    const own=connection()?.provider==='local';
    field('sizes').hidden=action!=='image'||own;
    field('jobRow').hidden=action!=='video'&&!(own&&action==='image');
    field('summaryRow').hidden=!(own&&action==='search');
    field('readFile').hidden=!['file','rewrite','speech'].includes(action);
    field('job').value=selectedJob?.connectionId===picker.value?selectedJob.id:'';
    field('hint').textContent=own?(action==='image'?'ComfyUI · квадрат 1024 × 1024. После запуска проверьте статус задания.':'Введите запрос или одну HTTPS-ссылку на статью. Выберите модель для ответа или получите только источники.'):modes[action];
    if(own)field('price').textContent=action==='image'?'Локальная очередь ComfyUI':'В поиск уйдёт только запрос.';
    else if(action!=='file')field('price').textContent='Запрос к облачной модели может расходовать баланс.';
    const choices=polza?['openai/gpt-image-1.5','google/gemini-3.1-flash-image']:['gpt-image-2.5-flare','gpt-image-2.5-sunburst'];
    root.querySelector('datalist').replaceChildren(...choices.map(x=>new Option(x,x)));
    const pref=preferredMedia(action);
    const rows=catalog.filter(m=>m.kind===action&&m.connectionId===picker.value);
    const chosen=rows.find(m=>m.model===pref?.model&&picker.value===pref.connectionId)||rows.find(m=>m.model===defaults[action])||rows[0];
    if(rows.length)root.querySelector('datalist').replaceChildren(...rows.map(x=>new Option(x.description,x.model)));
    field('model').value=chosen?.model||(connection()?choices[0]:'');
    if(!own&&['video','speech'].includes(action)){
      field('model').value=chosen?.model||defaults[action];
      field('hint').textContent=modes[action]+' Модель — '+field('model').value+'. Для выбора откройте «Настроить».';
    }
    if(!own&&action==='image'&&field('model').value==='tongyi-mai/z-image')field('hint').textContent+=' Z-Image использует пропорции 1:1, 3:4 и 4:3.';
    field('go').disabled=active||(action!=='file'&&!connection());
    field('check').disabled=active||!connection();
  };
  function show(next,seed){
    if(active){if(!root.open)root.showModal();return;}
    const old=picker.value;
    if(seed!==undefined)prompt.value=seed.slice(0,20000);
    action=next;
    for(const b of field('tabs').children)b.setAttribute('aria-pressed',String(b.textContent===labels[next]));
    field('hint').textContent=modes[action];say('');
    field('service').hidden=action==='file';
    field('sizes').hidden=action!=='image';
    field('formatRow').hidden=action!=='file';
    field('task').hidden=action!=='rewrite';
    field('jobRow').hidden=action!=='video';
    field('inputLabel').textContent=({search:'Что найти',image:'Описание картинки',video:'Сценарий ролика'})[action]||'Текст';
    field('go').textContent=({image:'Создать картинку',search:'Найти со ссылками',rewrite:'Обработать',speech:'Озвучить',video:'Заказать видео',file:'Скачать файл'})[action];
    const models=ctx.connections().filter(c=>c.enabled);
    field('summary').replaceChildren(new Option('Только источники',''),...models.map(c=>new Option(c.name+' · '+c.model,c.id)));
    const chosen=models.find(c=>c.id===ctx.selected());
    if(chosen&&['ollama','llamacpp'].includes(chosen.provider))field('summary').value=chosen.id;
    const available=localTools().concat(ctx.connections().filter(c=>c.enabled&&(action==='rewrite'||c.provider==='polza'||(action==='image'&&c.provider==='openai'))));
    picker.replaceChildren(...available.map(c=>new Option(c.name+' · '+c.model,c.id)));
    const preferred=action==='rewrite'?ctx.selected():preferredMedia(action)?.connectionId||old;
    if(available.some(c=>c.id===preferred))picker.value=preferred;
    if(!available.length && action!=='file'){
      picker.add(new Option('Нет подходящего подключения',''));
      say(action==='rewrite'?'Подключите модель в настройках.':action==='image'?'В настройках добавьте Polza AI или OpenAI.':'В настройках добавьте Polza AI.');
    }
    field('price').textContent=action==='file'?'Без запроса к модели':'Запрос к облачной модели может расходовать баланс.';
    setModel();
    if(!root.open)root.showModal();
  }
  async function open(next,text){
    try{local=await ctx.api('/api/assistant/local-tools');}catch{local={};}
    if(ctx.connections().some(c=>c.enabled&&['polza','openai'].includes(c.provider))){
      try{catalog=(await ctx.api('/api/assistant/media-models')).models;}catch{catalog=[];}
    }
    if(root.open)return;
    if(active){root.showModal();return;}
    if(prompt.value && text && prompt.value!==text && !confirm('Заменить текст в инструментах выбранным материалом?'))text=undefined;
    show(next,text||undefined);
  }
  function handoff(copy,file){
    if(!copy.trim()&&!file){say('Добавьте текст или изображение.');return;}
    const id=crypto.randomUUID();
    const channel=new BroadcastChannel('publikator-post-'+id);
    const timer=setTimeout(()=>{channel.close();say('Нет подтверждения от редактора. Проверьте, разрешено ли открытие вкладок.');},30000);
    channel.onmessage=event=>{
      if(event.data==='ready')channel.postMessage({kind:'material',text:copy,file});
      if(event.data==='received'){clearTimeout(timer);channel.close();say('Материал передан в новую вкладку. Проверьте пост перед сохранением.');}
    };
    window.open('/content#ai-post-'+id,'_blank','noopener');
  }
  function actionsForText(container,read){
    container.append(button('В сообщение',()=>{if(ctx.insert(read()))root.close();}),
      button('В публикацию',()=>handoff(read())),button('Скачать TXT',()=>download(fileFrom(read(),'txt'))));
  }
  function offerCloud(){
    const cloud=ctx.connections().find(c=>c.enabled&&c.provider==='polza');
    if(!cloud||action!=='search'||picker.value!=='local-search')return;
    result.hidden=false;
    result.append(button('Выбрать поиск Polza AI',()=>{
      picker.value=cloud.id;setModel();
      say('Запрос ещё не отправлен. Проверьте текст и нажмите «Найти со ссылками». Потребуется подтверждение расходов.');
      prompt.focus();
    }));
  }
  function showResult(data){
    clear();result.hidden=false;
    if(data.type==='pending'){
      field('job').value=data.id;selectedJob={id:data.id,connectionId:picker.value};
      say('Задание выполняется. Номер '+data.id+'. Проверьте статус позднее, новый заказ не нужен.');return;
    }
    if(data.type==='search'||data.type==='rewrite'){
      last=data.text;
      const copy=el('textarea','');copy.rows=6;copy.value=last;copy.setAttribute('aria-label','Полученный текст');
      result.append(el('strong',data.type==='search'?'Результат поиска':'Результат обработки'),copy);
      const urls=[];
      for(const src of data.sources||[]){
        const a=el('a',src.title);a.href=src.url;a.target='_blank';a.rel='noopener noreferrer';
        urls.push(src.url);result.append(a);
      }
      const read=()=>[copy.value,...urls.filter(url=>!copy.value.includes(url))].join('\n').slice(0,20000);
      result.append(button('Обработать моделью',()=>show('rewrite',read())),button('Создать картинку по тексту',()=>show('image',copy.value)));
      actionsForText(result,read);
      if(data.type==='search'&&(data.partial||data.note))offerCloud();
    } else if(data.url){
      const a=el('a','Открыть файл у провайдера ↗');a.href=data.url;a.target='_blank';a.rel='noopener noreferrer';
      result.append(a,el('p','Сохраните файл по ссылке, затем добавьте его через «Фото» или «Видео MP4». Ссылка может действовать ограниченное время.'));
    } else {
      const ext=({'image/jpeg':'jpg','audio/mpeg':'mp3','video/mp4':'mp4'})[data.mime];
      if(!ext)throw new Error('Неизвестный формат.');
      const bytes=Uint8Array.from(atob(data.data),ch=>ch.charCodeAt(0));
      const file=new File([bytes],'publikator-'+Date.now()+'.'+ext,{type:data.mime});
      url=URL.createObjectURL(file);
      const preview=el(ext==='jpg'?'img':ext==='mp3'?'audio':'video','');
      if(ext==='jpg')preview.alt='Результат генерации';else preview.controls=true;
      preview.src=url;result.append(preview,button('Скачать '+ext.toUpperCase(),()=>download(file)));
      if(ext!=='mp3'){
        const attach=button('Вложить в чат',async()=>{
          attach.disabled=true;
          try{await ctx.attach(file);say('Вложение готово. Отправьте сообщение с указанием, что с ним сделать.');root.close();}
          catch(error){say(error.message);attach.disabled=false;}
        });
        result.append(attach);
      }
      if(ext==='mp4')result.append(button('Видео в публикацию',()=>handoff('',file)));
      if(ext==='mp3'&&data.film){
        result.append(button('Озвучку в публикацию как MP4',()=>{
          const clip=Uint8Array.from(atob(data.film),ch=>ch.charCodeAt(0));
          handoff('',new File([clip],'narration.mp4',{type:'video/mp4'}));
        }));
      }
      if(ext==='jpg'){
        const caption=el('textarea','');caption.rows=3;caption.value=last;caption.placeholder='Подпись к картинке (необязательно)';
        caption.setAttribute('aria-label','Текст для публикации');
        result.append(caption,button('Картинку в публикацию',()=>handoff(caption.value,file)));
      }
    }
    say(data.note||(data.partial?'Часть поисковиков не ответила. Показаны доступные источники.':'Готово. Результат можно сохранить до закрытия страницы.'));
    result.scrollIntoView({block:'nearest'});
  }
  async function run(check){
    if(active)return;
    const text=prompt.value.trim();
    if(!check&&!text)return say('Заполните текст запроса.');
    if(action==='file'){download(fileFrom(prompt.value,field('format').value));return;}
    if(!check&&!['rewrite'].includes(action)&&text.length>4000)return say('Сократите запрос до 4000 символов.');
    const c=connection();if(!c)return;
    const job=field('job').value.trim();
    if(check && (!job||(selectedJob?.id===job&&selectedJob.connectionId!==c.id)))return say('Укажите номер и исходное подключение.');
    const model=field('model').value.trim();
    const summary=c.name+' · '+(['image','video','speech'].includes(action)?model:c.model);
    const synthesis=c.id==='local-search'?ctx.connections().find(row=>row.enabled&&row.id===field('summary').value):null;
    if(synthesis&&!['ollama','llamacpp'].includes(synthesis.provider)&&!confirm('Передать запрос и результаты поиска в '+synthesis.name+'? Модель может расходовать баланс.'))return;
    if(!check && !['ollama','llamacpp','local'].includes(c.provider)&&!confirm('Отправить текст в '+summary+'? Провайдер может списать средства за один запрос.'))return;
    const body={connectionId:c.id,expectedRevision:c.revision,action:check?'status':action,confirm:true,
      ...(check?{job}:{prompt:text}),...(action==='rewrite'?{instruction:field('instruction').value}:{}),
      ...(action==='image'?{model,size:field('size').value}:['speech','video'].includes(action)?{mediaModel:model}:{})};
    active=true;
    const controls=[...root.querySelectorAll('button:not([data-s="close"]),input,select,textarea')].filter(e=>!e.disabled);
    controls.forEach(e=>e.disabled=true);say('Выполняется запрос…');
    try{
      const path=c.provider==='local'?'/api/assistant/local-tools':'/api/assistant/studio';
      const data=await ctx.api(path,{method:'POST',body:JSON.stringify(body)});
      if(synthesis && data.type==='search'){
        say('Источники получены. Модель готовит ответ…');
        try{
          const answer=await ctx.api('/api/assistant/studio',{method:'POST',body:JSON.stringify({
            action:'rewrite',confirm:true,connectionId:synthesis.id,expectedRevision:synthesis.revision,
            instruction:'Ответь по источникам со ссылками [1], [2]. Не придумывай факты. '+(text.startsWith('https://')?'Сделай обзор статьи.':'Запрос: '+text),prompt:data.text
          })});
          data.text=answer.text;
        }catch{data.note=(data.note?data.note+' ':'')+'Модель не подготовила ответ. Ниже найденные материалы и ссылки.';}
      }
      showResult(data);
    }
    catch(error){say(error.message+' Автоматического повтора не будет.');if(c.id==='local-search'){clear();offerCloud();}}
    finally{active=false;controls.forEach(e=>e.disabled=false);}
  }
  field('file').onchange=async()=>{
    const file=field('file').files[0];field('file').value='';
    if(!file)return;
    if(!/\.(md|txt|json|csv|tsv)$/i.test(file.name)||file.size>80000)return say('Выберите текстовый файл до 80 КБ.');
    try{
      const text=await file.text();
      if(active||!root.open)return;
      if(text.length>20000||text.includes('\0'))return say('Нужен текстовый файл до 20 000 символов.');
      if(prompt.value&&!confirm('Заменить текст материалом из файла?'))return;
      prompt.value=text;say('Файл прочитан в браузере. Текст ещё не отправлен.');
    }catch{say('Не удалось открыть файл.');}
  };
  field('settings').onclick=()=>{root.close();ctx.settings();};
  field('close').onclick=()=>root.close();
  field('go').onclick=()=>run(false);
  field('check').onclick=()=>run(true);
  picker.onchange=setModel;
  const actions=document.getElementById('studio-actions');
  for(const [key,label] of Object.entries(labels)){
    field('tabs').append(button(label,()=>show(key)));
    actions.append(button(label,()=>{last='';open(key,ctx.message());}));
  }
  function route(message){
    const rules=[
      ['image',/^(?:\/image|нарисуй(?:те)?|(?:создай|сгенерируй|сделай) (?:картинку|изображение|иллюстрацию|фотографию|обложку))[:, —-]+(.+)$/isu],
      ['search',/^(?:\/search|(?:найди|поищи|проверь) (?:в интернете|в сети|в вебе))[:, —-]+(.+)$/isu],
      ['speech',/^(?:\/speech|озвучь(?: текст)?)[:, —-]+(.+)$/isu],
      ['video',/^(?:\/video|(?:создай|сгенерируй) (?:ролик|видео))[:, —-]+(.+)$/isu]
    ];
    for(const [key,re] of rules){
      const match=re.exec(message);
      if(match){
        last='';
        void open(key,match[1].trim());
        return true;
      }
    }
    return false;
  }
  return {handoff,route,forAnswer(text){
    const row=el('div','');row.className='answer-tools';
    row.append(button('Картинка по ответу',()=>{last=text.slice(0,20000);open('image',text);}),
      button('В публикацию',()=>handoff(text.slice(0,20000))),
      button('Сохранить файл',()=>open('file',text)),button('Обработать',()=>open('rewrite',text)));
    return row;
  }};
}
