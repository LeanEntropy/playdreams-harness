import { bakedHeadMotion,bakedMorphClip,headJoint,morphTake } from "./head-offset.js";

// Rotate the accumulation to begin in the air so a wrapped plant counts once.
// An explicit last key preserves embedded root travel at the end of a cycle.
export function contactTrail(points, stride, seconds, threshold, end=points[0]) {
  const n=points.length;
  const floor=Math.min(...points.map(p=>p.y));
  const low=points.map(p=>p.y<=floor+threshold);
  const path=points.map(({x,y,z},i)=>({x,y,z:z-stride*i/n}));
  path.push({...end,z:end.z-stride});
  const segments=points.map((_,i)=>{
    const a=path[i], b=path[i+1];
    const planted=low[i] && low[(i+1)%n];
    const distance=Math.hypot(a.x-b.x,a.z-b.z);
    return {a,b,planted,distance,slip:planted && distance*n/seconds>.05};
  });
  let peak=null, sum=0;
  const start=Math.max(0,low.indexOf(false));
  for(let i=0;i<n;i++) {
    const s=segments[(start+i)%n];
    if (!s.planted) sum=0;
    else {
      sum+=s.distance;
      peak=Math.max(peak??0,sum);
    }
  }
  return {segments,cm:peak===null?null:peak*100};
}

function sampleFeet(T,root,clip,feet) {
  const mixer=new T.AnimationMixer(root);
  const action=mixer.clipAction(clip).play();
  action.clampWhenFinished=true;
  action.setLoop(T.LoopOnce,1);
  const count=Math.min(240,Math.max(60,Math.ceil(clip.duration*90)));
  const tracks=feet.map(()=>[]);
  for(let i=0;i<=count;i++) {
    mixer.setTime(clip.duration*i/count);
    feet.forEach(({node,offset},k)=>tracks[k].push(node.localToWorld(offset.clone())));
  }
  mixer.stopAllAction();
  return tracks.map(points=>({points,end:points.pop()}));
}

export function animationPane(T,{model,offset,associations,clips,scene,draw,signal,player,split,skinCopy,photos},panel,select) {
  const sides=["L","R"];
  const feet=[];
  for(const side of sides) {
    const toe=model.getObjectByName(side+"_ToeBase");
    if (!toe) continue;
    feet.push({node:toe,offset:new T.Vector3(),label:side+" toe"});
    const ankle=model.getObjectByName(side+"_Foot");
    if (ankle) {
      const heel=ankle.getWorldPosition(new T.Vector3());
      heel.y=toe.getWorldPosition(new T.Vector3()).y;
      feet.push({node:ankle,offset:ankle.worldToLocal(heel),label:side+" heel*"});
    }
  }
  const root=skinCopy();
  signal.addEventListener("abort",()=>root.traverse(n=>n.skeleton?.dispose()),{once:true});
  const state={};
  function controls(onChange) {
    const end=blendControls(T,model,clips,offset,associations,player,split,panel,select,value=>{
      if (value) state.onCompare?.();
      state.events?.(value);
      onChange(value);
    });
    photoSheet(T,root,clips,panel,select,photos);
    return end;
  }
  if (!feet.length) {
    panel.innerHTML='<p title="Joints named L_ToeBase or R_ToeBase">Foot trails need toe joints. This model has none that the studio knows.</p>';
    const end=controls(()=>{});
    return Object.assign(state,{end,refresh(){ if(panel.hidden) end(); },move(){}});
  }
  // Keep a pristine pose before transport, attachments or procedural layers run.
  for(const foot of feet) foot.node=root.getObjectByName(foot.node.name);
  panel.innerHTML=`<strong title="Only the clip moves the model. Springs are off.">Animation only</strong>
    <h3>Auto-contact slip</h3><small>Estimated from height · longest horizontal path during one contact</small>
    <p>Choose a clip below the viewer.</p>
    <fieldset hidden>
      <label>Travel (m per loop) <input data-local type="number" step="any" min="-100" max="100"></label>
      <label>Contact height (cm) <input data-local type="number" value="2" min="0" max="50" step="any"></label>
      <dl></dl>
      <label><input data-local type="checkbox" checked> Show foot trails</label>
      <small>Blue in air · green planted · red above 5 cm/s while planted</small>
      <small>* Heel estimated below the ankle at rest. Height is relative to each marker’s lowest point.</small>
    </fieldset>`;
  const [travel,height,show]=panel.querySelectorAll("input");
  const field=panel.querySelector("fieldset");
  const [auto]=panel.querySelectorAll("dl");
  let active=false,index=-1,tracks,line,blending=false;
  function row(list,label,value) {
    for(const [tag,text] of [["dt",label],["dd",value]]) {
      const el=document.createElement(tag);
      el.textContent=text;
      list.append(el);
    }
  }
  function clear() {
    if (!line) return;
    line.removeFromParent();
    line.geometry.dispose();
    line.material.dispose();
    line=null;
  }
  signal.addEventListener("abort",clear,{once:true});
  function move() {
    if (line) line.position.z=player.pose().time/clips[index].duration*travel.valueAsNumber;
  }
  function render() {
    clear();
    auto.replaceChildren();
    if (!blending && !field.hidden && travel.value && height.value && travel.validity.valid && height.validity.valid) {
      const clip=clips[index],positions=[],colors=[];
      tracks.forEach(({points,end},k)=>{
        const {segments,cm}=contactTrail(points,travel.valueAsNumber,clip.duration,height.valueAsNumber/100,end);
        row(auto,feet[k].label,cm===null?"No contact":cm.toFixed(2)+" cm");
        if (show.checked) for(const {a,b,slip,planted} of segments) {
          const color=new T.Color(slip?0xe32638:planted?0x008552:0x2462ce);
          positions.push(a.x,a.y,a.z,b.x,b.y,b.z);
          colors.push(...color.toArray(),...color.toArray());
        }
      });
      if (positions.length) {
        const geo=new T.BufferGeometry();
        geo.setAttribute("position",new T.Float32BufferAttribute(positions,3));
        geo.setAttribute("color",new T.Float32BufferAttribute(colors,3));
        line=new T.LineSegments(geo,new T.LineBasicMaterial({vertexColors:true,toneMapped:false}));
        line.userData.overlay=true;
        scene.add(line);
        move();
      }
    }
    draw();
  }
  function refresh() {
    active=!panel.hidden;
    if (!active) { end(); clear(); draw(); return; }
    const next=select.selectedIndex-1;
    if (index!==next) {
      index=next;
      const clip=clips[index];
      field.hidden=!clip;
      panel.querySelector("p").hidden=!!clip;
      if (clip) {
        travel.value=0;
        tracks=sampleFeet(T,root,clip,feet);
      }
    }
    render();
  }
  for(const input of [height,travel,show]) input.onchange=render;
  const end=controls(value=>{
    blending=value;
    field.hidden=value || !clips[index];
    if (active) render();
  });
  select.addEventListener("change",refresh);
  if (!panel.hidden) refresh();
  return Object.assign(state,{end,refresh,move});
}

// Integrate the linear speed ramp so a seek and a live frame have the same
// clip times. Hold the incoming clip until a whole cycle ends before reversing.
export function fadeLeg(from,to,seconds,warp) {
  const rate=warp?to/from:1;
  const extra=(rate-1)*seconds/2;
  return {
    duration:(Math.floor((seconds+extra)/to)+1)*to-extra,
    times(t) {
      const f=Math.min(1,t/seconds);
      return [t*(1+(1/rate-1)*f/2), t+extra*f*(2-f)];
    }
  };
}

function crossfade(T,model,a,b,seconds,warp) {
  const mixer=new T.AnimationMixer(model);
  const actions=[a,b].map(c=>mixer.clipAction(c));
  const legs=[fadeLeg(a.duration,b.duration,seconds,warp),fadeLeg(b.duration,a.duration,seconds,warp)];
  let current=-1;
  return {
    duration:legs[0].duration+legs[1].duration,
    sample(time) {
      const i=Number(time>=legs[0].duration);
      const t=time-(i?legs[0].duration:0);
      const from=actions[i],to=actions[1-i];
      if (current!==i || t<mixer.time) {
        current=i;
        mixer.time=0;
        for(const action of actions) action.reset().setEffectiveWeight(1).setEffectiveTimeScale(1).play();
        from.crossFadeTo(to,seconds,warp);
      }
      const [outgoing,incoming]=legs[i].times(t);
      from.time=outgoing%from.getClip().duration;
      to.time=incoming%to.getClip().duration;
      mixer.time=t;
      mixer.update(0);
    },
    stop:()=>mixer.stopAllAction()
  };
}

export function additiveClip(T,source,frame,upper) {
  const clip=source.clone();
  if (upper) {
    const names=new Set();
    upper.traverse(node=>{ if(node.isBone) names.add(node.name); });
    clip.tracks=clip.tracks.filter(track=>names.has(T.PropertyBinding.parseTrackName(track.name).nodeName));
  }
  if (!clip.tracks.length) return null;
  T.AnimationUtils.makeClipAdditive(clip,frame,source,30);
  clip.blendMode=T.AdditiveAnimationBlendMode;
  return clip;
}

export function canLayerFace(body,face,head) {
  const morph=track=>track.name.endsWith(".morphTargetInfluences");
  return body?.duration>0 && face?.duration>0 && !body.tracks.some(morph) &&
    face.tracks.length>0 && face.tracks.every(track=>morph(track) ||
      Boolean(head && track.name===head+".quaternion"));
}

function facePreview(T,model,base,source,motion) {
  // Morph values are absolute. Only the overlapping head track is relative to frame zero.
  const weights=source.clone();
  weights.tracks=weights.tracks.filter(track=>track.name.endsWith(".morphTargetInfluences"));
  const rotation=source.clone();
  rotation.tracks=rotation.tracks.filter(track=>track.name.endsWith(".quaternion"));
  const clips=[];
  if (weights.tracks.length) clips.push(weights);
  if (rotation.tracks.length) clips.push(additiveClip(T,rotation,0));
  const preview=layers(T,model,base,clips);
  if (!motion) return preview;
  return {
    duration:preview.duration,
    sample(time) { motion.seek(time,()=>preview.sample(time)); },
    stop() { motion.reset(); preview.stop(); }
  };
}

function layers(T,model,base,clip,weight) {
  const mixer=new T.AnimationMixer(model);
  const a=mixer.clipAction(base),overlays=[].concat(clip).map(c=>mixer.clipAction(c));
  return {
    duration:base.duration,
    sample(time) {
      a.play().time=time;
      // A face take runs in seconds and holds its final key through the body loop.
      for (const action of overlays) {
        const duration=action.getClip().duration;
        action.play().time=weight ? time%duration : Math.min(time,duration);
        if (weight) action.setEffectiveWeight(weight.valueAsNumber);
      }
      mixer.update(0);
    },
    stop:()=>mixer.stopAllAction()
  };
}

function blendControls(T,model,clips,offset,associations,player,split,panel,select,onChange) {
  const box=document.createElement("details");
  box.innerHTML=`<summary>Compare, crossfade &amp; additive</summary>
    <small>Choose A below the viewer. Preview replaces trails and springs until stopped.</small>
    <label>B · Second clip <select data-local></select></label>
    <label><input data-local class="cs-sync" type="checkbox" checked> Match cycle position</label>
    <button data-local class="cs-compare">Compare A and B</button>
    <small>Left A / Right B. Uncheck to let B loop at its own speed.</small>
    <h3>Crossfade</h3>
    <label>Fade (s) <input data-local class="cs-fade" type="number" min=".01" max="5" step=".01" value=".16" required></label>
    <label><input data-local class="cs-warp" type="checkbox"> Warp speeds</label>
    <button data-local>Repeat A → B → A</button>
    <h3>Add B over A</h3>
    <label>Reference frame (30 fps) <input data-local type="number" min="0" value="0" required></label>
    <label>Weight <output>0.50</output><input data-local type="range" min="0" max="1" step=".01" value=".5"></label>
    <label><input data-local type="checkbox"> Upper body only</label>
    <button data-local>Preview layer</button>
    <small role="status"></small><button data-local hidden>Stop preview</button>`;
  panel.prepend(box);
  const second=box.querySelector("select");
  for(const option of [...select.options].slice(1)) second.add(option.cloneNode(true));
  const [seconds,warp,frame,weight,mask]=box.querySelectorAll("input:not(.cs-sync)");
  const [fade,layer,stop]=box.querySelectorAll("button:not(.cs-compare)");
  const compare=box.querySelector(".cs-compare"), match=box.querySelector(".cs-sync");
  const status=box.querySelector('[role="status"]');
  const face=document.createElement("button");
  face.textContent="Play B as face over A";
  second.parentElement.after(face);
  const joint=headJoint(model), head=joint?.name;
  face.onclick=()=>{
    end();
    const a=clips[select.selectedIndex-1],b=clips[second.selectedIndex];
    if (!canLayerFace(a,b,head)) return;
    active=true;
    stop.hidden=false;
    const baked=b===bakedMorphClip(offset,clips);
    const motion=baked && bakedHeadMotion(offset,morphTake(b),joint,associations);
    status.textContent="Face · "+b.name+" over "+a.name+
      (baked?(motion?" · baked head motion":" · head motion unavailable"):
        b.tracks.some(t=>t.name.endsWith(".quaternion"))?" · head relative to frame 0":"");
    onChange(true);
    player.preview(facePreview(T,model,a,b,motion));
  };
  let upper,active=false;
  model.traverse(node=>{
    if (!upper && node.isBone && /(?:^|[:_]|mixamorig)spine0*1?$/i.test(node.name)) upper=node;
  });
  mask.disabled=!upper;
  mask.parentElement.append(upper?" · "+upper.name:" · no spine found");
  function end() {
    if (active) {
      active=false;
      player.preview(null);
      onChange(false);
    }
    status.textContent="";
    stop.hidden=true;
  }
  function sync() {
    end();
    const b=clips[second.selectedIndex];
    face.hidden=!canLayerFace(clips[select.selectedIndex-1],b,head);
    frame.max=Math.floor((b?.duration??0)*30);
    compare.disabled=layer.disabled=!b?.duration || !clips[select.selectedIndex-1]?.duration;
    fade.disabled=layer.disabled || select.selectedIndex===second.selectedIndex+1;
  }
  function start(isFade) {
    const a=clips[select.selectedIndex-1],b=clips[second.selectedIndex];
    if (!(isFade?seconds:frame).reportValidity()) return;
    end();
    const clip=!isFade && additiveClip(T,b,frame.valueAsNumber,mask.checked?upper:null);
    if (!isFade && !clip) {status.textContent="No matching tracks in B.";return;}
    active=true;
    stop.hidden=false;
    status.textContent=isFade?"Repeating A → B → A":"Layer active · "+clip.tracks.length+" tracks";
    onChange(true);
    player.preview(isFade?crossfade(T,model,a,b,seconds.valueAsNumber,warp.checked):layers(T,model,a,clip,weight));
  }
  compare.onclick=()=>{
    end();
    active=true;
    stop.hidden=false;
    onChange(true);
    const a=clips[select.selectedIndex-1],b=clips[second.selectedIndex];
    player.preview(compareClips(T,model,split,a,b,match,(left,right)=>{
      status.textContent="Left "+a.name+" "+left.toFixed(2)+" s / Right "+b.name+" "+right.toFixed(2)+" s";
    }));
  };
  match.onchange=()=>{ if(active) player.redraw(); };
  fade.onclick=()=>start(true);
  layer.onclick=()=>start(false);
  stop.onclick=end;
  for(const el of [second,seconds,warp,frame,mask]) el.onchange=sync;
  weight.oninput=()=>{
    box.querySelector("output").value=weight.valueAsNumber.toFixed(2);
    if (active) player.redraw();
  };
  select.addEventListener("change",sync);
  sync();
  return end;
}

export function compareClips(T,model,split,a,b,match,report) {
  let left,right,free=0;
  function bind(root,clip) {
    const mixer=new T.AnimationMixer(root);
    const action=mixer.clipAction(clip).play();
    return {mixer,action};
  }
  return {
    duration:a.duration,
    advance(dt) { free=(free+dt)%b.duration; },
    seek(time) { free=time%b.duration; },
    sample(time) {
      // First sample follows restoration of the base action and springs.
      if (!left) {
        right=bind(split(true),b);
        left=bind(model,a);
      }
      if (match.checked) free=a.duration===b.duration?time:time/a.duration*b.duration;
      left.action.time=time;
      right.action.time=free;
      left.mixer.update(0);
      right.mixer.update(0);
      report(time,free);
    },
    stop() {
      left?.mixer.stopAllAction();
      right?.mixer.stopAllAction();
      split(false);
    }
  };
}
export function randomFrames(clips,seconds,random=Math.random) {
  const order=clips.map((_,i)=>i).filter(i=>clips[i].duration>0);
  if (!order.length) return [];
  for(let i=order.length-1;i>0;i--) {
    const j=Math.floor(random()*(i+1));
    [order[i],order[j]]=[order[j],order[i]];
  }
  // Cover small libraries before repeating. Reserve at least one transition.
  const singles=order.length===1?12:Math.min(11,Math.max(6,order.length));
  return Array.from({length:12},(_,i)=>{
    const a=order[i%order.length];
    if (i<singles) return {a,time:random()*clips[a].duration};
    const b=order[(i+1+Math.floor(random()*(order.length-1)))%order.length];
    return {a,b,time:seconds*(.1+.8*random())};
  });
}

function photoSheet(T,root,clips,panel,select,photos) {
  if (!clips.some(c=>c.duration>0)) return;
  const open=document.createElement("button"),dialog=document.createElement("dialog");
  open.textContent="Random frame ×12";
  dialog.className="cs-sheet";
  dialog.setAttribute("aria-label","Animation contact sheet");
  dialog.innerHTML=`<header><b>Photo check</b><span></span><button data-local>Shuffle</button><button data-local>Close</button></header>
    <div class="cs-tiles"></div>`;
  panel.prepend(open,dialog);
  const seconds=panel.querySelector(".cs-fade"),warp=panel.querySelector(".cs-warp");
  const [shuffle,close]=dialog.querySelectorAll("button");
  const tiles=dialog.querySelector(".cs-tiles");
  const name=i=>select.options[i+1].text;
  function generate() {
    if (!seconds.validity.valid) {
      seconds.closest("details").open=true;
      seconds.reportValidity();
      return;
    }
    const duration=seconds.valueAsNumber;
    const frames=randomFrames(clips,duration);
    dialog.querySelector("span").textContent=frames.some(f=>f.b!==undefined)?
      duration+" s fades"+(warp.checked?" · warped":""):"";
    tiles.replaceChildren();
    photos(root,capture=>{
      for(const {a,b,time} of frames) {
        const tile=document.createElement("div"),image=document.createElement("canvas");
        image.width=image.height=400;
        const fade=b!==undefined;
        const label=fade?name(a)+" → "+name(b)+" · "+Math.round(time/duration*100)+"%":
          name(a)+" · "+time.toFixed(3)+" s";
        tile.title=label;
        tile.append(image,label);
        const blend=fade?crossfade(T,root,clips[a],clips[b],duration,warp.checked):null;
        const mixer=fade?null:new T.AnimationMixer(root);
        try {
          if (blend) blend.sample(time);
          else {
            mixer.clipAction(clips[a]).play().time=time;
            mixer.update(0);
          }
          capture(image);
        } finally {
          blend?.stop();
          mixer?.stopAllAction();
        }
        tiles.append(tile);
      }
    });
    if (!dialog.open) dialog.showModal();
  }
  open.onclick=shuffle.onclick=generate;
  close.onclick=()=>dialog.close();
}
