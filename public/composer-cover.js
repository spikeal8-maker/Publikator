// Local cover design. Only an explicit Add hands the rendered copy to the editor.
const sizes = [
  ['Квадрат', '1:1', 1080, 1080], ['Портрет', '4:5', 1080, 1350],
  ['Вертикальный', '9:16', 1080, 1920], ['Широкий', '16:9', 1920, 1080],
  ['Альбомный', '3:2', 1620, 1080], ['Книжный', '2:3', 1080, 1620]
];
const colors = [
  ['Индиго', '#101e46', '#4561db', '#82d9fb'],
  ['Лес', '#083431', '#08745d', '#a8eac2'],
  ['Терракота', '#59172b', '#a33d31', '#ffb779'],
  ['Графит', '#101317', '#344257', '#ccd5df']
];

function drawHeading(ctx, title, width, height, bottom) {
  const edge = Math.round(Math.min(width, height) * .075);
  const maxWidth = width - edge * 2;
  for (let size = Math.round(Math.min(width, height) * .102); size >= 32; size -= 3) {
    ctx.font = 'bold ' + size + 'px system-ui, sans-serif';
    const lines = [];
    let line = '';
    for (const word of title.trim().split(/\s+/)) {
      if (line && ctx.measureText(line + ' ' + word).width > maxWidth) {
        lines.push(line);
        line = '';
      }
      if (line) line += ' ';
      for (const ch of word) {
        if (ctx.measureText(line + ch).width > maxWidth) {
          lines.push(line);
          line = '';
        }
        line += ch;
      }
    }
    if (line) lines.push(line);
    const step = Math.ceil(size * 1.18);
    if (step * lines.length > height * .63) continue;
    const start = bottom ? height - edge - step * lines.length : edge;
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'middle';
    lines.forEach((value,i) => ctx.fillText(value,edge,start + (i + .5) * step));
    return true;
  }
  return false;
}

export function mountCover({host, getText, add, locked, edit = false}) {
  const wrap = document.createElement('details');
  wrap.className = 'composer-cover';
  wrap.innerHTML = `<summary>Создать обложку или изменить размер фото</summary>
    <div class="cover-work">
      <div class="cover-preview"><canvas aria-label="Предпросмотр обложки"></canvas></div>
      <div class="cover-fields">
        <label>Размер<select data-cover="size"></select></label>
        <label>Заголовок на обложке<input data-cover="title" maxlength="160" placeholder="Можно оставить только фото"></label>
        <button type="button" class="secondary" data-cover="use">Взять первую строку поста</button>
        <label>Цвет фона<select data-cover="color"></select></label>
        <label>Текст<select data-cover="place"><option value="bottom">Внизу</option><option value="top">Вверху</option></select></label>
        <label>Фотография для фона<input data-cover="photo" type="file" accept="image/jpeg,image/png,image/webp"></label>
        <div data-cover="crop" hidden>
          <label>Кадрирование<select data-cover="fit"><option value="cover">Заполнить кадр</option><option value="contain">Уместить целиком</option></select></label>
          <label>Положение в кадре<input type="range" min="0" max="100" value="50" data-cover="position"></label>
          <button type="button" class="secondary" data-cover="clear">Убрать фон</button>
        </div>
      </div>
    </div>
    <p>Получится копия JPEG. Пропорции не меняют тип публикации. Поддержку вложений проверит Публикатор.</p>
    <div class="cover-buttons"><button type="button" data-cover="add" class="primary">${edit ? 'Загрузить в черновик' : 'Добавить как фото'}</button>
    <button type="button" data-cover="save" class="secondary">Скачать JPEG</button></div>
    <div role="status" aria-live="polite"></div>`;
  host.querySelector('.composer-media-guide').after(wrap);
  wrap.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.matches('input[type=text],input:not([type])')) event.preventDefault();
  });
  const field = key => wrap.querySelector('[data-cover="' + key + '"]');
  const canvas = wrap.querySelector('canvas'), ctx = canvas.getContext('2d');
  const status = wrap.querySelector('[role=status]');
  for (const [i,[name,ratio,w,h]] of sizes.entries()) field('size').add(new Option(name + ' · ' + ratio + ' · ' + w + ' × ' + h,String(i)));
  for (const [i,[name]] of colors.entries()) field('color').add(new Option(name,String(i)));
  let image = null, decoding = false, serial = 0, exporting = false, started = false;
  function paint() {
    if (!wrap.open || !ctx) return false;
    const [,,w,h] = sizes[Number(field('size').value)];
    const [,base,tint,light] = colors[Number(field('color').value)];
    const bottom = field('place').value === 'bottom';
    const title = field('title').value.trim();
    canvas.width = w;
    canvas.height = h;
    const gradient = ctx.createLinearGradient(0,h,w,0);
    gradient.addColorStop(0,base);
    gradient.addColorStop(1,tint);
    ctx.fillStyle = gradient;
    ctx.fillRect(0,0,w,h);
    if (image) {
      const fit = field('fit').value === 'contain';
      const scale = (fit ? Math.min : Math.max)(w/image.width,h/image.height);
      const x = image.width * scale, y = image.height * scale;
      const pos = Number(field('position').value) / 100;
      ctx.drawImage(image,(w-x)*pos,(h-y)*pos,x,y);
    } else {
      ctx.strokeStyle = light;
      ctx.lineWidth = Math.min(w,h)*.044;
      for(let i=0;i<5;i++){
        ctx.globalAlpha = .68 - i*.115;
        ctx.beginPath();
        ctx.arc(w*.93,bottom?h*.12:h*.88,Math.min(w,h)*(.17+i*.081),0,Math.PI*2);
        ctx.stroke();
      }
      ctx.globalAlpha=1;
    }
    if (title) {
      const shade = ctx.createLinearGradient(0,bottom?h:0,0,bottom?0:h);
      shade.addColorStop(0,'rgba(5,9,21,.84)');
      shade.addColorStop(.65,'rgba(5,9,21,.52)');
      shade.addColorStop(1,'rgba(5,9,21,0)');
      ctx.fillStyle = shade;
      ctx.fillRect(0,0,w,h);
    }
    const valid = Boolean(title || image) && drawHeading(ctx,title,w,h,bottom);
    status.textContent = decoding ? 'Открываем фото…' : valid ? '' : title ? 'Сократите заголовок.' : 'Введите заголовок или выберите фото.';
    field('add').disabled = field('save').disabled = decoding || exporting || !valid;
    return valid;
  }
  function takeTitle() {
    const line = getText().split(/\r?\n/).map(s=>s.trim()).find(Boolean);
    if (line) field('title').value = Array.from(line).slice(0,100).join('');
    paint();
    if (!line) status.textContent = 'Сначала добавьте текст публикации.';
  }
  wrap.addEventListener('toggle',()=>{
    if (!wrap.open) return;
    if (!started && !field('title').value && !image && getText().trim()) takeTitle();
    else paint();
    started=true;
  });
  field('use').onclick = takeTitle;
  for(const name of ['title','size','color','fit','position','place']) field(name).addEventListener('input',paint);
  field('photo').onchange = async () => {
    const file = field('photo').files[0];
    if (!file) return;
    const ticket = ++serial;
    decoding = true;
    paint();
    try {
      if (!['image/jpeg','image/webp','image/png'].includes(file.type)) throw new Error();
      const decoded = await createImageBitmap(file);
      if (serial !== ticket || !wrap.isConnected) { decoded.close(); return; }
      image?.close();
      image = decoded;
      field('crop').hidden = false;
      field('position').value = '50';
      decoding = false;
      paint();
    } catch {
      if (serial !== ticket) return;
      decoding = false;
      field('photo').value = '';
      paint();
      status.textContent = 'Фото не открылось. Выберите JPEG, PNG или WebP.';
    }
  };
  field('clear').onclick = () => {
    ++serial;
    decoding = false;
    image?.close();
    image = null;
    field('photo').value = '';
    field('crop').hidden = true;
    paint();
  };
  async function output(download) {
    if (exporting || decoding || locked() || !paint()) return;
    exporting = true;
    field('add').disabled = field('save').disabled = true;
    const name = 'cover-' + canvas.width + 'x' + canvas.height + '-' + Date.now() + '.jpg';
    try {
      const blob = await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.93));
      if (!blob) throw new Error();
      if (!wrap.isConnected || locked()) return;
      if (download) {
        const a = document.createElement('a');
        a.download = name;
        a.href = URL.createObjectURL(blob);
        a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      } else {
        const ok = await add(new File([blob],name,{type:'image/jpeg'}));
        if (ok === false) { status.textContent = 'Не удалось добавить фото. Проверьте число вложений.'; return; }
        wrap.open = false;
      }
    } catch { status.textContent = 'Не удалось подготовить копию. Проверьте изображение.'; }
    finally {
      exporting = false;
      field('add').disabled = field('save').disabled = false;
    }
  }
  field('add').onclick = () => output(false);
  field('save').onclick = () => output(true);
}
