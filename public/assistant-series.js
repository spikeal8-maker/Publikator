export function requestedSeries(message) {
  const clean=message.replace(/^\/(авто|auto)\s+/iu,'').trim();
  if(!/^(сделай|подготовь|создай|сгенерируй|напиши|составь|нарисуй)\s/iu.test(clean) ||
     /без (карточек|карусели|иллюстраций|изображений|фото)|не (рисуй|генерируй)/iu.test(clean))return;
  if(!/карусел|сери[юя] (?:из )?(?:\d+ )?(?:карточ|фото|картин)|(?:\d+|две|три|четыре|пять|несколько)\s+(?:карточ|слайд|картин|изображени|иллюстраци)/iu.test(clean))return;
  const n=clean.match(/(\d+|две|два|три|четыре|пять|шесть|семь|восемь|девять|десять)\s+(?:карточ|слайд|картин|изображени|иллюстраци|фото)/iu)?.[1]?.toLowerCase();
  return {count:n?Number(n)||({две:2,два:2,три:3,четыре:4,пять:5,шесть:6,семь:7,восемь:8,девять:9,десять:10})[n]:3};
}

export function showSeries(item,message,messages,resume){
  const job=message.seriesRequest;
  if(job&&!messages.some(m=>m.series?.job===job.job&&m.series.complete)){
    const button=document.createElement('button');
    button.type='button';button.textContent='Продолжить серию';
    button.onclick=()=>resume({count:job.count,resume:job.job});
    item.append(button);
  }
  for(const post of message.series?.posts||[]){
    const title=document.createElement('strong');
    title.textContent=post.name;
    const strip=document.createElement('div');
    strip.className='series-strip';
    for(const [index,media] of (post.media||[]).entries()){
      if(!media.url?.startsWith('/public-media/'))continue;
      const link=document.createElement('a');
      link.href=media.url;link.target='_blank';link.rel='noopener';
      const img=new Image();img.src=link.href;img.alt='Карточка '+(index+1);img.width=160;img.loading='lazy';
      link.append(img);strip.append(link);
    }
    item.append(title,strip);
    for(const issue of post.issues||[]){
      const note=document.createElement('p');note.textContent=issue.message;item.append(note);
    }
  }
}
