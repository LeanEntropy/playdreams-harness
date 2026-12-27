export function eventEditor(panel,select,clips,player,apiFetch,params,edits) {
  const host=document.createElement("div"),cache=new Map();
  panel.append(host);
  select.addEventListener("change",()=>{
    host.replaceChildren();
    const index=select.selectedIndex-1;
    if (!clips[index]) return;
    if (!cache.has(index)) {
      const box=document.createElement("fieldset");
      cache.set(index,box);
      const url="plugin/characters/events?"+params+"&clip="+index;
      box.textContent="Loading events...";
      apiFetch(url).then(data=>edit(box,url,data,clips[index].duration,"events:"+index))
        .catch(()=>{box.textContent="Events unavailable.";});
    }
    host.append(cache.get(index));
  });

  function edit(box,url,{generation,record,previous},duration,key) {
    box.innerHTML=`<legend>Event markers</legend>
      <label>Marker <input data-action="char_draft" value="footL" required list="cs-markers"
        pattern="footL|footR|splash|paddleIn|paddleOut|blink|sfx:[A-Za-z0-9_.\\-]{1,48}"></label>
      <datalist id="cs-markers">${["footL","footR","splash","paddleIn","paddleOut","blink","sfx:step"].map(n=>'<option value="'+n+'"></option>').join("")}</datalist>
      <button data-action="char_draft">Add at playhead</button>
      <div></div><button data-action="char_draft" disabled>Save events</button> <small role="status"></small>`;
    const name=box.querySelector("input"),list=box.querySelector("div"),status=box.querySelector("small");
    const [add,save]=box.querySelectorAll("button");
    const events=record.events;
    function changed() {
      status.textContent="Unsaved changes";
      save.disabled=false;
      edits.set(key,"Event markers",true);
    }
    function render() {
      list.replaceChildren();
      add.disabled=events.length>=128;
      for(const marker of events) {
        const row=document.createElement("div");
        row.innerHTML='<button data-local></button> <button data-action="char_draft">Remove</button><input data-action="char_draft" type="range" min="0" max="1" step="0.001" style="width:100%">';
        const [seek,remove]=row.querySelectorAll("button"),slider=row.querySelector("input");
        slider.setAttribute("aria-label","Move "+marker.name);
        slider.value=marker.seconds/duration;
        const label=()=>seek.textContent=marker.name+" / "+marker.seconds.toFixed(3)+" s";
        label();
        seek.onclick=()=>player.seek(marker.seconds/duration);
        slider.oninput=()=>{
          marker.seconds=duration*slider.valueAsNumber;
          label();
          player.seek(slider.valueAsNumber);
          changed();
        };
        remove.onclick=()=>{events.splice(events.indexOf(marker),1);changed();render();};
        list.append(row);
      }
    }
    add.onclick=()=>{
      if (!name.reportValidity()) return;
      events.push({name:name.value,seconds:player.pose().time});
      changed();
      render();
    };
    save.onclick=async()=>{
      box.disabled=true;
      status.textContent="Saving...";
      events.sort((a,b)=>a.seconds-b.seconds);
      try {
        const result=await apiFetch(url,{method:"POST",generation,body:{record,previous}});
        previous=result.previous;
        render();
        save.disabled=true;
        status.textContent="Events saved";
        edits.set(key,"Event markers",false);
      } catch { status.textContent="Save failed. Check the edit target or reload to see newer events."; }
      finally { box.disabled=false; }
    };
    render();
  }
  return active=>host.hidden=active;
}
