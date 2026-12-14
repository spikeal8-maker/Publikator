const node=(tag,label='')=>{const n=document.createElement(tag);n.textContent=label;return n;};
const button=(label,click)=>{const n=node('button',label);n.type='button';n.onclick=click;return n;};
export function postFlow({api,guarded,input,enabled}){
  let last;
  const review=async draft=>{
    if(!enabled())throw Error('Включите «Разрешить действия» и дождитесь окончания запроса.');
    const [p,accounts]=await Promise.all([api('/api/posts/'+encodeURIComponent(draft.id)),api('/api/accounts')]);
    if(p.status!=='DRAFT'||p.content_version!==draft.version)throw Error('Версия изменилась. Проверьте запись в публикациях.');
    const modal=node('dialog');modal.className='post-review';modal.setAttribute('aria-label','Проверка публикации');
    const title=node('h2','Куда и когда опубликовать?');
    const form=node('form');
    const close=button('Отмена',()=>modal.close());
    form.append(node('strong',p.title),node('article',p.body));
    for(const m of p.media||[]){
      if(m.role==='poster')continue;
      const media=node(m.mime_type==='video/mp4'?'video':'img');
      media.src='/public-media/'+m.relative_path;media.controls=true;media.alt='Вложение';
      form.append(media);
    }
    const list=node('fieldset');list.append(node('legend','Получатели'));
    const choices=accounts.filter(a=>a.enabled).map(a=>{
      const box=node('input');box.type='checkbox';
      box.checked=p.targets.some(t=>t.enabled&&t.account_id===a.id);
      const label=node('label');label.append(box,a.platform.toUpperCase()+' · '+a.name);list.append(label);
      return {box,a};
    });
    const date=node('input');date.type='datetime-local';date.setAttribute('aria-label','Дата и время по Москве');
    if(p.scheduled_at_utc)date.value=new Date(Date.parse(p.scheduled_at_utc)+10800000).toISOString().slice(0,16);
    const now=button('Сейчас',()=>choose(false)),later=button('По времени',()=>choose(true));
    const time=node('div');time.append(node('label','Когда отправить?'),now,later);
    const area=node('div');area.append(node('label','Дата и время по Москве'),date);
    const note=node('p');note.setAttribute('role','status');
    const submit=node('button');submit.className='primary';submit.type='submit';
    let timed,locked=false;
    function choose(value){
      timed=value;area.hidden=!timed;date.required=timed;
      now.setAttribute('aria-pressed',String(!timed));later.setAttribute('aria-pressed',String(timed));
      submit.hidden=false;submit.textContent=timed?'Подтвердить и запланировать':'Подтвердить и отправить сейчас';
      note.textContent=timed?'В выбранное время пост уйдёт автоматически.':'После подтверждения начнётся отправка.';
    }
    submit.hidden=area.hidden=true;
    if(date.value)choose(true);
    form.append(list,time,area,note,submit,close);modal.append(title,form);
    form.onsubmit=async e=>{
      e.preventDefault();
      if(locked||timed===undefined)return;
      const ids=choices.filter(x=>x.box.checked).map(x=>x.a.id);
      if(!ids.length){note.textContent='Выберите хотя бы одного получателя.';return;}
      if(!enabled()){note.textContent='Действия выключены.';return;}
      const at=timed?Date.parse(date.value+':00+03:00'):0;
      if(timed&&!(at>Date.now())){note.textContent='Укажите будущее время.';return;}
      locked=true;for(const el of form.elements)el.disabled=true;
      modal.oncancel=e=>e.preventDefault();note.textContent='Проверяю версию и получателей…';
      try{
        const result=await api('/api/assistant/delivery',{method:'POST',body:JSON.stringify({
          postId:p.id,version:p.content_version,accounts:ids,when:timed?new Date(at).toISOString():'now',confirmed:true,requestId:crypto.randomUUID()})});
        note.textContent=result.status==='PUBLISHED'?'Опубликовано':timed&&result.status==='READY'?'Запланировано на '+date.value.replace('T',' ')+' МСК':'Статус — '+result.status+'. Проверьте результат по каналам.';
      }catch(e){note.textContent=e.message+' Перед повтором проверьте публикации.';}
      close.disabled=false;close.textContent='Закрыть';modal.oncancel=null;
      const link=node('a','Открыть публикации');link.href='/content';form.append(link);
    };
    modal.onclose=()=>modal.remove();document.body.append(modal);modal.showModal();
  };
  return {
    reset(messages){last=[...messages].reverse().find(m=>m.role==='assistant'&&m.draft)?.draft;},
    actions(item,m){
      if(!last||m.draft!==last)return;
      const bar=node('div');bar.className='draft-actions';
      bar.append(button('Переделать текст',()=>{input.value='Переделай текст, ';input.focus();input.dispatchEvent(new Event('input'));}),
        button('Новая обложка',()=>{input.value='Переделай картинку, ';input.focus();input.dispatchEvent(new Event('input'));}),
        button('Опубликовать…',guarded(()=>review(m.draft))));
      item.append(bar);
    },
    async publish(q){
      if(!/^(?:да[,! ]+)?(?:публикуй|опубликуй|публикуем|отправляй)(?: (?:пост|его|сейчас))*[.! ]*$/iu.test(q))return false;
      if(!last)throw Error('Выберите черновик в публикациях или создайте пост в этом диалоге.');
      await review(last);input.value='';return true;
    },
    revision(q){
      if(last&&/^(?:переделай|перерисуй|замени|сгенерируй заново|измени|нарисуй).*?(?:картинк|иллюстраци|обложк|изображени)/iu.test(q)&&!/не меняй|не трогай|без изменения/iu.test(q))return {redraw:last.id,version:last.version};
      if(!last||!/^(?:переделай|перепиши|сократи|исправь|доработай|перефразируй|измени текст|сделай (?:короче|длиннее|проще|ярче|теплее|веселее|более|менее))/iu.test(q))return null;
      return {revise:last.id,version:last.version};
    }
  };
}
