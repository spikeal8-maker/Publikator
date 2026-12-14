// Actions are local until the user explicitly saves or sends in the composer.
const guides = {
  overview:['С чего начать','Подключите канал один раз в «Соцсетях». Затем создайте пост самостоятельно или попросите ИИ. На обзоре можно открыть ближайшую публикацию или проверить ошибку.','Подключить канал','/socials'],
  calendar:['Пост на конкретный день','Выберите дату, создайте публикацию и проверьте время и получателей. У черновика может быть дата, но для отправки его нужно запланировать.','Открыть публикации','/content'],
  content:['Проверить и отправить','Откройте публикацию, добавьте текст или файлы и отметьте каналы. Сохраните черновик для правок или выберите «Запланировать» и укажите время.','Открыть календарь','/calendar'],
  library:['Найти материалы','Найдите материал по названию или фильтрам. Чтобы сделать пост из файлов на устройстве, выберите «Фото / видео».','Посмотреть публикации','/content'],
  templates:['Использовать текст повторно','Шаблон хранит настройки и текст целого поста. Для короткого фрагмента, подписи или хэштегов создайте заготовку. Копии можно редактировать отдельно.','Новый шаблон','#operator-new-template'],
  projects:['Разделить публикации по темам','Для разных брендов или направлений создайте проекты и укажите обычных получателей. Перед отправкой каждого поста проверьте список каналов.','Новый проект','#new-project'],
  socials:['Куда отправлять посты','Выберите площадку и добавьте канал или группу. Проверьте права бота и доступные форматы. Для второго канала создайте ещё одно подключение.','Проверить публикации','/content'],
  sources:['Загрузить план из таблицы','Скачайте образец, заполните строки и выберите CSV или XLSX. Сначала проверьте результат импорта. Для регулярного обновления подключите Google Таблицы.','Скачать образец XLSX','/api/content-plan/v3/template.xlsx'],
  schedule:['Публиковать по очереди','Добавьте день недели и время для проекта. В этот момент выйдет следующий готовый пост из очереди. Для одной конкретной даты используйте календарь.','Добавить время','#new-slot'],
  journal:['Найти причину ошибки','Выберите «Только ошибки» или найдите сообщение по тексту. Если результат отправки неизвестен, проверьте канал перед повтором.','Проверить подключения','/socials'],
  backups:['Сохранить данные','Создайте резервную копию перед обновлением и скачайте её. Восстановление заменяет текущие данные.','Открыть диагностику','/diagnostics'],
  diagnostics:['Проверить работу сервиса','Посмотрите результаты проверок. Если не вышел пост, откройте журнал. Действия ИИ можно проверить в чате командой /журнал.','Посмотреть ошибки','/journal'],
  account:['Управлять входом','Здесь можно изменить данные для входа. Модели и права ботов настраиваются отдельно в ИИ-чате.','Открыть ИИ-чат','/assistant.html']
};

export function installWorkspaceActions(header, quick) {
  function make(tag, label, parent) {
    const node=document.createElement(tag);
    node.textContent=label;
    if(tag==='button')node.type='button';
    parent.append(node);
    return node;
  }
  const bar=make('div','',header);
  bar.className='workspace-actions';
  header.insertBefore(bar,quick);
  const files=make('input','',bar);
  files.id='workspace-files';files.type='file';files.multiple=true;files.hidden=true;
  files.accept='image/*,video/mp4';
  const pick=make('button','',bar);
  pick.id='workspace-upload';pick.title='Новая публикация с фотографиями или видео MP4';
  pick.setAttribute('aria-label','Выбрать фото или видео для публикации');
  pick.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><circle cx="9" cy="11" r="1.6"/><path d="m3 18 5-4 4 3 4-5 5 5M17 2v6m-3-3h6"/></svg><span>Фото / видео</span>';
  pick.onclick=()=>files.click();
  files.onchange=()=>{
    const initialFiles=Array.from(files.files);
    files.value='';
    if(initialFiles.length)void window.PublikatorQuickComposer.open({initialFiles});
  };
  const help=make('button','?',bar);
  help.id='workspace-help';help.title='Как пользоваться этим разделом';
  help.setAttribute('aria-label',help.title);help.setAttribute('aria-haspopup','dialog');
  const dialog=make('dialog','',document.body);
  dialog.id='workspace-guide';dialog.setAttribute('aria-labelledby','workspace-guide-title');
  help.onclick=()=>{
    const key=document.querySelector('#page-title').textContent.trim()==='Учётная запись'?'account':document.documentElement.dataset.page;
    const [title,copy,action,target]=guides[key]||guides.overview;
    dialog.replaceChildren();
    const close=make('button','×',dialog);
    close.setAttribute('aria-label','Закрыть подсказку');close.onclick=()=>dialog.close();
    make('h2',title,dialog).id='workspace-guide-title';
    make('p',copy,dialog);
    const links=make('div','',dialog);
    const run=(label,fn)=>{make('button',label,links).onclick=()=>{dialog.close();fn();};};
    if(target.startsWith('#')){
      const local=document.querySelector(target);
      if(local&&!local.disabled)run(action,()=>local.click());
    }else{
      const link=make('a',action,links);link.href=target;
      if(target.endsWith('.xlsx'))link.download='';
      link.onclick=()=>dialog.close();
    }
    run('Новый пост',()=>quick.click());
    run('Фото / видео',()=>files.click());
    if(key!=='account')make('a','ИИ-чат',links).href='/assistant.html';
    dialog.showModal();
  };
  dialog.addEventListener('click',e=>{if(e.target===dialog&&e.clientX!==0){
    const r=dialog.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();
  }});
}
