// Local export only. Never turn a story into a feed post or claim external delivery.
const width = 1080, height = 1920;
function paint(canvas, source, crop) {
  const w = source.videoWidth || source.naturalWidth;
  const h = source.videoHeight || source.naturalHeight;
  const ctx = canvas.getContext('2d', {alpha:false});
  ctx.fillStyle = '#101827';
  ctx.fillRect(0,0,width,height);
  const scale = (crop ? Math.max : Math.min)(width/w,height/h);
  ctx.drawImage(source,(width-w*scale)/2,(height-h*scale)/2,w*scale,h*scale);
}

async function movie(video, canvas, crop, signal) {
  const mimeType = ['video/mp4;codecs=avc1.42E028,mp4a.40.2','video/mp4;codecs=avc1.4D0028,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2','video/mp4;codecs=avc1,opus','video/mp4;codecs=vp9,opus'].find(
    type => window.MediaRecorder?.isTypeSupported(type));
  if (!mimeType || !video.captureStream || !canvas.captureStream)
    throw Error('Для преобразования видео откройте редактор в Chrome или выберите MP4 1080 × 1920.');
  const output = canvas.captureStream(30);
  const input = video.captureStream();
  let timer, watchdog, recorder;
  try {
    video.currentTime = 0;
    await video.play();
    for (const track of input.getAudioTracks()) output.addTrack(track);
    if (!input.getAudioTracks().length && video.webkitAudioDecodedByteCount > 0)
      throw Error('Не удалось передать звук. Выберите готовый MP4 1080 × 1920.');
    recorder = new MediaRecorder(output,{mimeType, videoBitsPerSecond:6000000});
    const chunks = [];
    paint(canvas,video,crop);
    const blob = await new Promise((resolve,reject) => {
      signal.throwIfAborted();
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      recorder.ondataavailable = e => { if(e.data.size) chunks.push(e.data); };
      recorder.onstop = () => resolve(new Blob(chunks,{type:'video/mp4'}));
      recorder.onerror = () => reject(Error('Не удалось записать MP4.'));
      video.onended = () => { if(recorder.state === 'recording') recorder.stop(); };
      video.onerror = () => reject(Error('Не удалось прочитать видео.'));
      recorder.start();
      timer = setInterval(()=>paint(canvas,video,crop),1000/30);
      watchdog = setTimeout(()=>reject(Error('Видео не завершилось. Повторите в активной вкладке.')),video.duration*1000+10000);
    });
    if(!blob.size) throw Error('Видео пустое.');
    return {blob, compatibility: !recorder.mimeType.includes('avc1') || !recorder.mimeType.includes('mp4a')};
  } finally {
    clearInterval(timer); clearTimeout(watchdog);
    video.pause();
    video.onended = video.onerror = null;
    if(recorder?.state==='recording') recorder.stop();
    for(const t of [...output.getTracks(),...input.getTracks()]) t.stop();
  }
}

export function openStoryExport(accounts = []) {
  const modal = document.createElement('dialog');
  modal.setAttribute('aria-label','Истории Telegram и MAX');
  modal.style.cssText='width:min(440px,94vw);max-height:92dvh;box-sizing:border-box;overflow:auto;background:white;color:#162338;border:0;border-radius:16px;padding:20px;margin:auto';
  modal.innerHTML = '<div style="display:grid;gap:12px;font:15px/1.4 system-ui">' +
    '<div style="display:flex;align-items:center;justify-content:space-between"><strong>История · 9:16</strong><button type="button" data-close>Закрыть</button></div>' +
    '<label>Площадка <select data-platform><option value="telegram">Telegram</option><option value="max">MAX</option></select></label>' +
    '<label>Куда <select data-dest style="max-width:100%"></select></label>' +
    '<small data-guide></small>' +
    '<label>Фото или видео до 60 секунд<input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime" style="display:block;width:100%;margin-top:6px"></label>' +
    '<label>Кадр <select data-fit><option value="fit">Вместить целиком</option><option value="fill">Заполнить с обрезкой</option></select></label>' +
    '<div data-screen style="display:grid;justify-items:center"></div>' +
    '<div role="status" aria-live="polite"></div>' +
    '<button type="button" data-render hidden>Подготовить MP4</button>' +
    '<a data-save hidden>Скачать</a><button type="button" data-share hidden>Поделиться файлом</button>' +
    '<small>Обработка на этом устройстве. После передачи файла выберите историю в приложении и подтвердите публикацию. Пост в ленте не создаётся.</small></div>';
  document.body.append(modal);
  const el = s => modal.querySelector(s);
  const platform=el('[data-platform]'), dest=el('[data-dest]'), guide=el('[data-guide]');
  const file=el('input'), fit=el('[data-fit]'), screen=el('[data-screen]'), status=el('[role=status]');
  const save=el('[data-save]'), share=el('[data-share]'), render=el('[data-render]');
  let src, url, current, generation=0, controller, video;
  function describe(){
    const app = platform.selectedOptions[0].textContent;
    guide.textContent = app + ' · ' + dest.selectedOptions[0].textContent + '. ' +
      (dest.value==='personal' ? 'Выберите свой профиль.' : 'Публикацию подтверждает администратор канала, если ему доступны истории.');
    if(current) save.download=platform.value+'-'+(dest.value==='personal'?'profile':'channel')+'-story.'+(current.type==='video/mp4'?'mp4':'jpg');
  }
  platform.onchange = () => {
    dest.replaceChildren(new Option('Мой профиль','personal'),new Option('Выбрать канал в приложении','channel'));
    for(const a of accounts.filter(a=>a.enabled && a.platform===platform.value))
      dest.add(new Option('Канал · '+a.name,a.id));
    describe();
  };
  dest.onchange=describe;
  platform.onchange();
  const style='width:min(42vw,22vh);aspect-ratio:9/16;background:#101827;border-radius:10px';
  function reset(){
    generation++;
    controller?.abort();
    video?.pause();
    if(src) URL.revokeObjectURL(src);
    if(url) URL.revokeObjectURL(url);
    current=src=url=video=null;
    screen.replaceChildren();
    save.removeAttribute('href');
    save.hidden=share.hidden=render.hidden=true;
    fit.disabled=file.disabled=false;
    status.textContent='';
  }
  function finish(data){
    const movie=data.type==='video/mp4';
    current=new File([data],movie?'story.mp4':'story.jpg',{type:data.type});
    url=URL.createObjectURL(current);
    if(movie){
      const preview=document.createElement('video');
      preview.src=url; preview.controls=true; preview.playsInline=true; preview.style.cssText=style;
      screen.replaceChildren(preview);
    }
    save.href=url; save.hidden=false; save.textContent=movie?'Скачать MP4':'Скачать JPEG';
    share.hidden=!(navigator.share && navigator.canShare?.({files:[current]}));
    status.textContent='Готово · 1080 × 1920. Проверьте кадр перед отправкой.';
    describe();
  }
  share.onclick=async()=>{
    if(!current) return;
    try{await navigator.share({files:[current]});}
    catch(e){if(e.name!=='AbortError')status.textContent='Скачайте файл и откройте его в приложении.';}
  };
  file.onchange=fit.onchange=async()=>{
    reset();
    const id=generation, f=file.files[0];
    if(!f) return;
    const fail=e=>{if(id===generation){reset();status.textContent=e.message||'Не удалось подготовить файл.';}};
    try {
      if(!/^(image\/(jpeg|png|webp)|video\/(mp4|webm|quicktime))$/.test(f.type)||!f.size||f.size>250*1024*1024)
        throw Error('Выберите фото или видео до 250 МБ.');
      const canvas=document.createElement('canvas');
      canvas.width=width; canvas.height=height; canvas.style.cssText=style;
      const crop=fit.value==='fill';
      src=URL.createObjectURL(f);
      status.textContent='Открываю файл…';
      if(f.type.startsWith('image/')){
        const img=new Image(); img.src=src;
        await img.decode();
        if(id!==generation)return;
        paint(canvas,img,crop); screen.replaceChildren(canvas);
        const blob=await new Promise(r=>canvas.toBlob(r,'image/jpeg',0.94));
        if(!blob) throw Error('Не удалось сохранить фотографию.');
        if(id===generation)finish(blob);
        return;
      }
      const v=video=document.createElement('video');
      v.playsInline=true; v.preload='auto'; v.muted=true;
      await new Promise((resolve,reject)=>{
        v.onloadeddata=resolve; v.onerror=()=>reject(Error('Браузер не открыл видео. Выберите MP4.'));
        v.src=src;
      });
      if(id!==generation)return;
      if(!(v.duration>0 && v.duration<=60))throw Error('Выберите ролик продолжительностью до 60 секунд.');
      if(f.type==='video/mp4' && v.videoWidth===width && v.videoHeight===height){finish(f);return;}
      paint(canvas,v,crop);screen.replaceChildren(canvas);
      status.textContent='Проверьте кадр. Преобразование займёт время ролика.';
      render.hidden=false;
      render.onclick=async()=>{
        file.disabled=fit.disabled=true; render.hidden=true;
        controller=new AbortController();
        status.textContent='Подготовка видео… Оставьте вкладку активной.';
        try{
          const data=await movie(v,canvas,crop,controller.signal);
          if(id===generation){
            finish(data.blob);
            if(data.compatibility) status.textContent='MP4 1080 × 1920. Браузер использовал альтернативный кодек. Проверьте звук и воспроизведение в приложении перед публикацией.';
          }
        }catch(e){fail(e);}
        finally{if(id===generation)file.disabled=fit.disabled=false;}
      };
    }catch(e){fail(e);}
  };
  modal.onkeydown=e=>{if(e.key==='Escape') e.stopPropagation();};
  el('[data-close]').onclick=()=>modal.close();
  modal.onclose=()=>{reset();modal.remove();};
  modal.showModal();
}
