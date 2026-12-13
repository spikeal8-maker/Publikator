export async function loadTasks(api){
  const field=s=>document.getElementById('task-'+s);
  const form=field('settings'),mode=field('mode'),limit=field('limit'),profile=field('profile'),consent=field('agree'),feedback=field('feedback');
  function sync(){
    limit.disabled=mode.value!=='daily';
    field('limit-row').hidden=limit.disabled;
    consent.checked=false;
    consent.required=mode.value!=='off';
    profile.disabled=mode.value==='off';
  }
  function display(state){
    form.hidden=!state.available;
    mode.value=state.mode;limit.value=String(state.limit);
    profile.replaceChildren(...state.models.map(m=>new Option(m.name+' · '+m.model,m.id)));
    if(state.connectionId)profile.value=state.connectionId;
    sync();
    feedback.textContent=!state.models.length?'Нужно подключение Polza AI с правом действий.':
      state.mode==='off'?'Генерация через ChatGPT выключена.':
      state.mode==='daily'?'Действует лимит '+state.limit+' задач в сутки.':'Генерация включена без суточного лимита.';
  }
  mode.onchange=sync;
  profile.onchange=limit.oninput=()=>{consent.checked=false;};
  form.onsubmit=async e=>{
    e.preventDefault();
    const button=form.querySelector('button');button.disabled=true;
    try{
      const data={mode:mode.value,limit:limit.disabled?3:Number(limit.value),connectionId:profile.value,confirm:mode.value==='off'||consent.checked};
      display(await api('/api/assistant/chatgpt-tasks',{method:'PUT',body:JSON.stringify(data)}));
    }catch(error){feedback.textContent=error.message;}finally{button.disabled=false;}
  };
  try{display(await api('/api/assistant/chatgpt-tasks'));}catch{form.hidden=true;}
}
