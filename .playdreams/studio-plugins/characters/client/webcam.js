// Preserve irregular camera timing. A missed detection resets the smoothing history.
export function finishTake(rows,channels,duration) {
  const last=rows.at(-1)?.time;
  if (!last || !rows.some(r=>r.scores)) return null;
  const samples=[];
  let previous;
  for (const {time,scores} of rows) {
    const ms=Math.round(time*duration*1000/last);
    const values=channels.map((name,i)=>{
      const raw=scores?.[name]??0;
      const value=previous && scores?(raw+previous[i])/2:raw;
      return Math.round(Math.min(1,Math.max(0,value))*10000)/10000;
    });
    previous=scores?values:null;
    if (samples.at(-1)?.[0]===ms) samples.pop();
    samples.push([ms,...values]);
  }
  return {device:"webcam",channels,samples,smoothing:0.5,tasksVision:"1.4.0",model:"face_landmarker float16 v1"};
}

// Only the worker can distinguish a missed face from a detected neutral pose.
export function takeSummary(rows,duration) {
  const lost=rows.filter(row=>!row.scores);
  const summary="Recorded "+rows.length+" frames. ";
  if (!lost.length) return summary+"Face detected throughout. Scrub to review or save the clip.";
  const first=Math.round(lost[0].time*duration*1000/rows.at(-1).time);
  return summary+"Face lost on "+lost.length+(lost.length===1?" frame.":" frames.")+
    " Recorded channels reset to zero. Review from "+(first/1000).toFixed(3)+" s.";
}

export function blinkPrompt(ms) {
  return ["Look straight ahead","Blink both eyes","Wink your left eye","Open both eyes",
    "Wink your right eye","Open both eyes","Blink both eyes","Relax"][Math.min(7,Math.floor(ms/1250))];
}

export function webcam({add,parent,saving,channels,apiFetch,generation,signal,duration,apply}) {
  const box=add(parent,"details");
  add(box,"summary","Webcam");
  const scope=channels.length===2 && channels.every(n=>n.startsWith("eyeBlink"))
    ?"Only left and right blink scores are saved.":"Only scores are saved. Tongue out is unavailable.";
  add(box,"small","Mirrored preview. Video stays here. "+scope+" First use downloads local tracking files.");
  const label=add(box,"label"),guided=add(label,"input");
  guided.type="checkbox";
  label.append("Guide me through 10 s of blinks");
  label.style.display="block";
  const info=add(box,"small","Record only with consent. Follow the prompts using your own left and right. A successful take replaces the current recording and keeps timeline blinks.");
  info.hidden=true;
  const button=add(box,"button","Record take"),prompt=add(box,"strong"),status=add(box,"small"),video=add(box,"video");
  prompt.style.cssText="display:block;font:600 18px/1.5 system-ui;text-align:center";
  function mode() {
    info.hidden=!guided.checked;
    button.textContent=guided.checked?"Record guided take":"Record take";
  }
  guided.onchange=mode;
  status.style.display="block";
  video.style.cssText="width:100%;transform:scaleX(-1)";
  video.muted=video.playsInline=video.hidden=true;
  let current;
  function stop(message="Take cancelled.") {
    if (!current) return;
    clearTimeout(current.timer);
    if (current.frame!==undefined) video.cancelVideoFrameCallback(current.frame);
    current.worker?.terminate();
    current=null;
    video.srcObject?.getTracks().forEach(t=>t.stop());
    video.srcObject=null;
    video.hidden=true;
    duration.disabled=false;
    saving.inert=false;
    guided.disabled=false;
    prompt.textContent="";
    mode();
    status.textContent=message;
  }
  signal.addEventListener("abort",()=>stop(),{once:true});
  window.addEventListener("pagehide",()=>stop(),{signal});
  for (const section of [box,parent]) section.ontoggle=()=>{ if (!section.open) stop(); };
  button.onclick=async()=>{
    if (current) return stop();
    const session=current={},rows=[],guide=guided.checked,seconds=guide?10:+duration.value;
    guided.disabled=true;
    duration.disabled=true;
    saving.inert=true;
    button.textContent="Cancel recording";
    status.textContent="Preparing local tracker…";
    const fail=()=>{ if (current===session) stop("Camera or tracker unavailable. Check permissions and local tracking files."); };
    try {
      const data={};
      await Promise.all(["vision","wasm","loader","model"].map(async name=>{
        data[name]=await apiFetch("plugin/characters/vision?asset="+name,{generation,binary:true});
      }));
      if (current!==session) return;
      const worker=session.worker=new Worker(new URL("./landmarker.js",import.meta.url),{type:"module"});
      worker.onerror=fail;
      let start,last=-Infinity;
      const next=()=>{ session.frame=video.requestVideoFrameCallback(frame); };
      async function frame(now,{mediaTime}) {
        if (current!==session) return;
        start??=mediaTime;
        const time=Math.round((mediaTime-start)*1000);
        if (time<=last || time<rows.length*1000/60-.5) return next();
        last=time;
        try {
          const bitmap=await createImageBitmap(video);
          if (current!==session) return bitmap.close();
          worker.postMessage({time,bitmap},[bitmap]);
        } catch { fail(); }
      }
      worker.onmessage=async({data})=>{
        if (current!==session) return;
        if (data.error) return fail();
        if (data.ready) {
          status.textContent="Waiting for camera permission…";
          try {
            const stream=await navigator.mediaDevices.getUserMedia({video:{width:640,frameRate:{max:60}},audio:false});
            if (current!==session) return stream.getTracks().forEach(t=>t.stop());
            stream.getVideoTracks()[0].onended=fail;
            video.srcObject=stream;
            video.hidden=false;
            session.timer=setTimeout(fail,(seconds+6)*1000);
            await video.play();
            if (current===session) next();
          } catch { fail(); }
          return;
        }
        rows.push(data);
        if (guide) prompt.textContent=data.scores?blinkPrompt(data.time):"Centre your face in the preview";
        status.textContent=(data.scores?"Tracking":"Face lost")+" · "+(data.time/1000).toFixed(1)+" / "+seconds+" s";
        if (data.time<seconds*1000 && rows.length<601) return next();
        const take=finishTake(rows,channels,seconds);
        stop(take?takeSummary(rows,seconds):"No face found. Previous tracks kept.");
        if (take) {
          duration.value=seconds;
          apply(take);
          if (guide) status.textContent+= " Check the blinks, then enter a new clip name and choose Save clip above.";
        }
      };
      worker.postMessage(data,Object.values(data));
    } catch { fail(); }
  };
  return stop;
}
