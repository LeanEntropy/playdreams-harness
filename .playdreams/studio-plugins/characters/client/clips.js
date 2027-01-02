// Every change of the shown clip goes through here, so the model, the event markers, the comparison
// controls and the clip list always agree on it.
/** The transport's options and the clip list, from one place. Index -1 is Rest pose. */
export function clipRows(clips) {
  return [{index:-1,label:"Rest pose",seconds:0,disabled:false},
    ...clips.map(({name,duration},index)=>({index,label:name.split("|").at(-1) || "Clip "+(index+1),
      seconds:duration,disabled:!(duration>0)}))];
}

// `detail` reaches the listeners; a person's own change has none.
export function pickClip(select,index,detail) {
  select.selectedIndex=index;
  select.dispatchEvent(new CustomEvent("change",{bubbles:true,detail}));
}

/** Every clip as one button. Other checks find the pane's select, summary and inputs by tag, so the
 *  list has none of those. */
export function clipList(host,{rows,pick,toggle}) {
  const title=document.createElement("h3"),list=document.createElement("div");
  title.textContent="Choose a clip";
  list.className="cs-clips";
  host.append(title,list);
  const buttons=rows.map(({index,label,seconds,disabled})=>{
    const button=document.createElement("button");
    button.type="button";
    button.disabled=disabled;
    button.setAttribute("aria-pressed","false");
    for (const [tag,text] of [["b",label],["em",""],["span",index<0?"":seconds.toFixed(2)+" s"]]) {
      const part=document.createElement(tag);
      part.textContent=text;
      button.append(part);
    }
    button.onclick=()=>{
      if (index!==current) pick(index);
      else if (index>=0) toggle();
    };
    list.append(button);
    return button;
  });
  let current,running;
  function mark(index,on,playing) {
    const button=buttons[index+1];
    if (!button) return;
    button.setAttribute("aria-pressed",String(on));
    button.querySelector("em").textContent=on && index>=0?(playing?"Playing":"Paused"):"";
  }
  /** Bring the shown clip into view. Also for a pane that opens: a hidden list cannot scroll. */
  function reveal() {
    const button=buttons[current+1];
    if (!button) return;
    // Half of the next row stays in sight, so that it shows where more clips are.
    const {offsetTop:top,offsetHeight:height}=button,peek=height/2;
    if (top-peek<list.scrollTop) list.scrollTop=top-peek;
    else if (top+height+peek>list.scrollTop+list.clientHeight) list.scrollTop=top+height+peek-list.clientHeight;
  }
  return {reveal,sync(index,playing) {
    if (index===current && playing===running) return;
    const moved=index!==current;
    if (moved) mark(current,false);
    current=index;
    running=playing;
    mark(index,true,playing);
    if (moved) reveal();
  }};
}

/** What identifies a clip in another version of the model: its name, which of the clips with that
 *  name it is, and how many there are. Rest pose has none. */
export function clipKey(clips,index) {
  if (!clips[index]) return null;
  const {name}=clips[index],same=clips.filter(c=>c.name===name);
  return {name,nth:same.indexOf(clips[index]),of:same.length};
}
/** -1 (Rest pose) when the clip is missing, or when it cannot be told apart from its namesakes. */
export function findClip(clips,key) {
  const same=clips.filter(c=>c.name===key?.name);
  return key && same.length===key.of?clips.indexOf(same[key.nth]):-1;
}
