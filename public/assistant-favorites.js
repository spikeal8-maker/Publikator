import {preferredMedia,rememberMedia} from './assistant-media.js';

const by=id=>document.getElementById(id);
const slot=kind=>'publikator.favorite.'+kind;
const kinds=['image','video','speech'];
const same=(a,b)=>a?.model===b?.model&&a?.connectionId===b?.connectionId;
function list(kind){
  try{
    const rows=JSON.parse(localStorage.getItem(slot(kind))||'[]');
    return rows.filter(x=>typeof x?.model==='string'&&typeof x.connectionId==='string');
  }catch{return [];}
}
function pin(kind,row,enabled){
  const next=list(kind).filter(x=>!same(x,row));
  if(enabled)next.push({model:row.model,connectionId:row.connectionId});
  localStorage.setItem(slot(kind),JSON.stringify(next));
}
const token=row=>JSON.stringify([row.connectionId,row.model]);
export function currentChat(){
  const o=by('connection-select').selectedOptions[0];
  return {connectionId:o?.dataset.connection||o?.value||'',model:o?.dataset.model};
}
export function addTextOptions(select,connections,active){
  const rows=list('text');
  try{
    if(active?.startsWith('[')){
      const [connectionId,model]=JSON.parse(active);
      if(!rows.some(r=>same(r,{connectionId,model})))rows.push({connectionId,model});
    }
  }catch{}
  const group=document.createElement('optgroup');group.label='Мой список';
  for(const row of rows){
    const c=connections.find(x=>x.enabled&&x.id===row.connectionId);
    if(!c)continue;
    if(c.model===row.model){
      const o=[...select.options].find(x=>x.value===c.id);
      if(o)group.append(o);
    }else{
      const opt=new Option(c.name+' · '+row.model,token(row));
      opt.dataset.connection=c.id;opt.dataset.model=row.model;group.append(opt);
    }
  }
  if(group.children.length)select.prepend(group);
}
export function createFavorites({api,connections,redraw,selectText}){
  const modal=by('favorites'),filter=by('favorites-filter'),provider=by('favorites-provider');
  const status=by('favorites-status'),root=by('favorites-list'),warning=by('model-warning');
  const enabled=()=>connections().filter(x=>x.enabled);
  const selected=()=>enabled().find(x=>x.id===currentChat().connectionId);
  let rows=[],kind='text',epoch=0,probe=0;
  function paintQuick(){
    for(const k of kinds){
      const current=preferredMedia(k),all=list(k),picker=by('quick-'+k);
      if(current&&!all.some(x=>same(x,current)))all.push(current);
      picker.replaceChildren(new Option('Авто',''));
      for(const row of all){
        const c=enabled().find(x=>x.id===row.connectionId);
        if(!c&&!same(row,current))continue;
        const opt=new Option((c?c.name:'Недоступна')+' · '+row.model,token(row));
        picker.add(opt);
        if(same(row,current))picker.value=opt.value;
      }
      picker.add(new Option('＋ Выбрать модели…','more'));
      picker.title=picker.selectedOptions[0]?.textContent||'';
      picker.onchange=()=>{
        if(picker.value==='more'){paintQuick();open(k);return;}
        rememberMedia(k,all.find(row=>token(row)===picker.value));
      };
    }
  }
  function showWarning(text){
    warning.hidden=false;
    const c=enabled().find(x=>x.provider==='polza'&&x.id!==currentChat().connectionId);
    warning.replaceChildren(document.createTextNode(text+' '));
    if(c){
      const b=document.createElement('button');b.type='button';b.textContent='Выбрать '+c.name;
      b.onclick=()=>selectText(c.id);warning.append(b);
    }
  }
  function checkLocal(){
    const seq=++probe,c=selected();
    warning.hidden=true;
    if(!c||enabled().length<2||!['ollama','llamacpp'].includes(c.provider))return;
    const model=currentChat().model||c.model;
    api('/api/assistant/connections/'+encodeURIComponent(c.id)+'/models',{signal:AbortSignal.timeout(8500)})
      .then(data=>{if(seq===probe&&!data.models.includes(model))showWarning(c.name+' не видит '+model+'. Проверьте выбор модели.');})
      .catch(()=>{if(seq===probe)showWarning(c.name+' не вернула список моделей. Проверьте сервер или смените подключение.');});
  }
  function paintRows(){
    const q=filter.value.trim().toLowerCase();
    const favorites=list(kind);
    const active=kind==='text'?{connectionId:selected()?.id,model:currentChat().model||selected()?.model}:preferredMedia(kind);
    const nodes=[];
    for(const row of rows){
      const c=enabled().find(x=>x.id===row.connectionId);
      if(!c||![row.model,c.name,row.description].join(' ').toLowerCase().includes(q))continue;
      const line=document.createElement('div'),label=document.createElement('label');
      const box=document.createElement('input'),name=document.createElement('span'),more=document.createElement('small');
      name.textContent=row.model;more.textContent=c.name+(row.description?' · '+row.description:'');
      box.type='checkbox';box.checked=favorites.some(x=>same(row,x));
      box.setAttribute('aria-label','В избранное · '+c.name+' · '+row.model);
      box.onchange=()=>{
        try{pin(kind,row,box.checked);redraw();paintQuick();status.textContent='В избранном — '+list(kind).length+'. Изменения сохранены.';}
        catch{box.checked=!box.checked;status.textContent='Браузер запретил сохранение.';}
      };
      name.append(more);label.append(box,name);
      const use=document.createElement('button');use.type='button';
      use.textContent=same(row,active)?'Выбрано':'Выбрать';
      use.disabled=same(row,active);
      use.onclick=()=>{
        if(kind==='text'){
          if(c.model!==row.model){pin(kind,row,true);redraw();}
          selectText(c.model===row.model?c.id:token(row));
        }else rememberMedia(kind,row);
        modal.close();
      };
      line.append(label,use);nodes.push(line);
    }
    root.replaceChildren(...nodes);root.scrollTop=0;
    if(rows.length)status.textContent='Найдено — '+nodes.length+' · В избранном — '+favorites.length;
  }
  async function load(){
    const seq=++epoch;
    rows=[];root.replaceChildren();status.textContent='Загружаю каталог…';
    provider.hidden=kind!=='text';
    for(const b of by('favorites-kinds').children)b.setAttribute('aria-pressed',String(b.dataset.kind===kind));
    try{
      if(kind==='text'){
        const id=provider.value;
        if(!id)throw Error('Сначала подключите модель в настройках.');
        const data=await api('/api/assistant/connections/'+encodeURIComponent(id)+'/models',{signal:AbortSignal.timeout(15000)});
        if(seq!==epoch)return;
        rows=data.models.map(model=>({model,connectionId:id}));
      }else{
        const data=await api('/api/assistant/media-models');
        if(seq!==epoch)return;
        rows=data.models.filter(m=>m.kind===kind);
      }
      if(!rows.length)status.textContent='Нет доступных моделей. Проверьте подключение и обновите список.';
      const pinned=list(kind);const rank=r=>Number(pinned.some(x=>same(x,r)));
      rows.sort((a,b)=>rank(b)-rank(a)||a.model.localeCompare(b.model));
      paintRows();
    }catch(error){if(seq===epoch)status.textContent=error.name==='TimeoutError'?'Сервер долго не отвечает. Выберите другое подключение.':error.message;}
  }
  function open(k){
    kind=k;filter.value='';
    provider.replaceChildren(...enabled().map(c=>new Option(c.name,c.id)));
    provider.value=currentChat().connectionId||provider.value;
    if(!modal.open)modal.showModal();
    void load();
  }
  by('favorites-open').onclick=()=>open('text');
  by('favorites-settings').onclick=()=>{by('settings').close();open('text');};
  by('favorites-close').onclick=by('favorites-done').onclick=()=>modal.close();
  by('favorites-refresh').onclick=load;
  provider.onchange=()=>{filter.value='';void load();};
  filter.oninput=paintRows;
  modal.onclose=()=>{epoch++;};
  for(const b of by('favorites-kinds').children)b.onclick=()=>{kind=b.dataset.kind;filter.value='';void load();};
  window.addEventListener('media-selection',paintQuick);
  window.addEventListener('storage',e=>{if(e.key?.startsWith('publikator.media.'))paintQuick();});
  return {paintQuick,checkLocal};
}
