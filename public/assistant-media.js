const titles={image:'Картинки',speech:'Озвучка',video:'Видео'};
const key='publikator.media.v1.';
export const defaults={image:'tongyi-mai/z-image',speech:'microsoft/mai-voice-2-flash',video:'wan/2.6'};
export function preferredMedia(kind){
  try{return JSON.parse(localStorage.getItem(key+kind)||'null');}catch{return null;}
}
export function rememberMedia(kind,value){
  if(value)localStorage.setItem(key+kind,JSON.stringify({connectionId:value.connectionId,model:value.model}));
  else localStorage.removeItem(key+kind);
  window.dispatchEvent(new Event('media-selection'));
}
export async function renderMedia(api){
  const root=document.getElementById('media-choices');
  root.textContent='Загружаем доступные модели…';
  try{
    const {models,unavailable}=await api('/api/assistant/media-models');
    root.replaceChildren();
    for(const [kind,title] of Object.entries(titles)){
      const rows=models.filter(m=>m.kind===kind);
      const label=document.createElement('label'),select=document.createElement('select'),help=document.createElement('small');
      label.textContent=title;
      select.id='media-'+kind;
      select.add(new Option('Авто · по задаче',''));
      const current=preferredMedia(kind);
      rows.forEach((row,i)=>{
        const profile=document.querySelector('#connection-select option[value="'+CSS.escape(row.connectionId)+'"]')?.textContent?.split(' · ')[0]||row.provider;
        select.add(new Option(profile+' · '+row.model,String(i)));
        if(current?.connectionId===row.connectionId&&current.model===row.model)select.value=String(i);
      });
      if(current&&!select.value){
        select.add(new Option('Выбранная модель недоступна','missing'));select.value='missing';
      }
      const explain=()=>{
        help.textContent=select.value==='missing'?'Выберите доступную модель или верните автоматический выбор.':
          select.value?rows[Number(select.value)].description:rows.length?
          'Доступно моделей — '+rows.length+'. Помощник выберет по описанию задачи. Ручной режим — '+(rows.find(m=>m.model===defaults[kind])||rows[0]).model:
          'Подключите провайдера в разделе «Облачные модели».';
      };
      select.onchange=()=>{
        if(select.value==='missing')return;
        rememberMedia(kind,select.value?rows[Number(select.value)]:null);
        explain();
      };
      explain();label.append(select,help);root.append(label);
    }
    if(unavailable)root.append('Каталог Polza AI временно недоступен. Попробуйте открыть настройки позже.');
  }catch{root.textContent='Не удалось загрузить каталог. Проверьте подключения.';}
}
