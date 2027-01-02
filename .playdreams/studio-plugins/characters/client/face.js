import { eyeAtlasPlayback, eyeAtlasPixels } from "./eye-atlas.js";
import { bakedHeadMotion,bakedMorphClip,morphTake } from "./head-offset.js";
import { fitDistance,viewDirection } from "./views.js";
import { skinnedBox } from "./skinned-box.js";
import { webcam } from "./webcam.js";
const pair=(...names)=>names.flatMap(n=>[n+"Left",n+"Right"]);
export const groups={
  Brows:["browInnerUp",...pair("browDown","browOuterUp")],
  Eyes:pair("eyeBlink","eyeLookDown","eyeLookIn","eyeLookOut","eyeLookUp","eyeSquint","eyeWide"),
  "Cheeks and nose":["cheekPuff",...pair("cheekSquint","noseSneer")],
  Jaw:["jawOpen","jawForward","jawLeft","jawRight"],
  Mouth:["mouthClose","mouthFunnel","mouthPucker","mouthLeft","mouthRight","mouthRollLower",
    "mouthRollUpper","mouthShrugLower","mouthShrugUpper",...pair("mouthSmile","mouthFrown",
      "mouthDimple","mouthStretch","mouthPress","mouthLowerDown","mouthUpperUp")],
  Tongue:["tongueOut"]
};

export function bindings(model) {
  const targets=new Map();
  model.traverse(mesh=>{
    if (!mesh.isMesh || !mesh.morphTargetInfluences) return;
    for (const [name,index] of Object.entries(mesh.morphTargetDictionary??{})) {
      if (!targets.has(name)) targets.set(name,[]);
      targets.get(name).push({weights:mesh.morphTargetInfluences,index});
    }
  });
  return targets;
}

// Negative and positive endpoints. Only expose channels present on this head.
export function simpleControls(targets,side="Both") {
  const controls=[];
  for (const [title,minus,plus,paired] of [
    ["Frown / smile","mouthFrown","mouthSmile",true],
    ["Outer brow","browDown","browOuterUp",true],
    ["Inner brow",null,"browInnerUp"],
    ["Upper lid","eyeBlink","eyeWide",true],
    ["Lower lid",null,"eyeSquint",true],
    ["Cheek lift",null,"cheekSquint",true],
    ["Jaw",null,"jawOpen"],
    ["Mouth width","mouthPucker","mouthStretch",true],
    ["Upper lip",null,"mouthUpperUp",true],
    ["Lower lip",null,"mouthLowerDown",true],
    ["Snarl",null,"noseSneer",true],
    ["Shift","mouthLeft","mouthRight"]
  ]) {
    const sides=paired ? side==="Both"?["Left","Right"]:[side] : [""];
    const names=base=>base?sides.map(s=>base+s).filter(n=>targets.has(n)):[];
    const low=minus==="mouthPucker" ? (side==="Both" && targets.has(minus)?[minus]:[]) : names(minus);
    const high=names(plus);
    if (low.length || high.length) controls.push({title,low,high});
  }
  return controls;
}

export function heatValues(geometry,indices) {
  const base=geometry.attributes.position,values=new Float32Array(base.count);
  let peak=0;
  for (const index of indices) {
    const delta=geometry.morphAttributes.position?.[index];
    if (!delta) continue;
    const offset=geometry.morphTargetsRelative?0:1;
    for (let i=0;i<base.count;i++) {
      values[i]=Math.max(values[i],Math.hypot(delta.getX(i)-offset*base.getX(i),
        delta.getY(i)-offset*base.getY(i),delta.getZ(i)-offset*base.getZ(i)));
      peak=Math.max(peak,values[i]);
    }
  }
  if (peak) for (let i=0;i<base.count;i++) values[i]/=peak;
  return values;
}

function displayPreview(T,model) {
  const restore=[];
  return (mode,names)=>{
    for (const undo of restore.splice(0)) undo();
    if (mode==="Texture" || mode==="In game") return;
    model.traverse(mesh=>{
      if (!mesh.isMesh) return;
      const {material,geometry}=mesh,shape=mode==="Shape";
      if (shape) {
        const indices=names.map(n=>mesh.morphTargetDictionary?.[n]).filter(Number.isInteger);
        const values=heatValues(geometry,indices),colors=new Float32Array(values.length*3);
        values.forEach((v,i)=>colors.set([.06+.94*v,.15+.15*v,.23*(1-v)],i*3));
        mesh.geometry=geometry.clone();
        mesh.geometry.setAttribute("color",new T.BufferAttribute(colors,3));
      }
      const preview=[material].flat().map(m=>new T.MeshBasicMaterial({side:m.side,...(shape?
        {wireframe:true,vertexColors:true}:{map:m.map??null,color:m.color,transparent:m.transparent,
          opacity:m.opacity,alphaTest:m.alphaTest,toneMapped:false})}));
      mesh.material=Array.isArray(material)?preview:preview[0];
      restore.push(()=>{
        if (shape) mesh.geometry.dispose();
        preview.forEach(m=>m.dispose());
        Object.assign(mesh,{material,geometry});
      });
    });
  };
}

// Paired base names expand only onto available targets.
export function presets(targets) {
  const recipes={
    Joy:{mouthSmile:.9,cheekSquint:.65,jawOpen:.22},
    Sadness:{mouthFrown:.8,browInnerUp:.85,browDown:.25},
    Surprise:{jawOpen:.72,browOuterUp:1,browInnerUp:.9,eyeWide:.85},
    Anger:{browDown:1,mouthPress:.8,mouthFrown:.45,eyeSquint:.55},
    Fear:{browInnerUp:1,browDown:.5,eyeWide:.8,mouthStretch:.8,jawOpen:.32},
    Disgust:{noseSneer:.95,mouthUpperUp:.6,browDown:.65,mouthFrownLeft:.65},
    Contempt:{mouthSmileLeft:.82,mouthDimpleLeft:.7,browOuterUpRight:.58},
    "Content smile":{mouthSmile:.45,cheekSquint:.28},
    Sleepy:{eyeBlink:.65,jawOpen:.18,browDown:.2},
    Curious:{browOuterUpLeft:.93,browInnerUp:.3,mouthSmileRight:.24},
    Startled:{browOuterUp:.8,eyeWide:1,jawOpen:.42,mouthFunnel:.35},
    Laughing:{jawOpen:.75,mouthSmile:1,cheekSquint:1,eyeSquint:.85},
    Effort:{browDown:.87,mouthPress:.9,cheekSquint:.65,eyeSquint:.7}
  };
  return Object.entries(recipes).map(([name,recipe])=>{
    const weights={};
    for (const [base,w] of Object.entries(recipe))
      for (const key of [base,...pair(base)]) if (targets.has(key)) weights[key]=w;
    return {name,weights};
  }).filter(p=>Object.keys(p.weights).length);
}

export function mixPoses(a,b,t,additive=false) {
  function combine(left,right,min,max) {
    return Object.fromEntries([...new Set([...Object.keys(left),...Object.keys(right)])].map(k=>{
      const value=(left[k]??0)*(additive?1:1-t)+(right[k]??0)*t;
      return [k,Math.min(max,Math.max(min,value))];
    }));
  }
  return {weights:combine(a.weights,b.weights,0,1),head:combine(a.head,b.head,-45,45)};
}

// Only explicitly bound, morph-free heads use the sparse atlas preview.
function previewLids(T,model) {
  const bound=[];
  model.traverse(node=>{ if (node.isMesh && node.userData.eyeAtlas) bound.push(node); });
  if (bound.length!==1) return;
  const [mesh]=bound,original=mesh.material,open=original.map;
  if (!open?.image) return;
  const {width,height}=open.image,{left,right,cutoff,playback}=mesh.userData.eyeAtlas;
  const valid=mask=>Array.isArray(mask) && mask.length && mask.every(row=>
    Array.isArray(row) && row.length===5 && Number.isInteger(row[0]) && row[0]>=0 && row[0]<width*height &&
    row.slice(1).every((v,i)=>Number.isFinite(v) && v>=0 && v<=(i?255:1)));
  if (!valid(left) || !valid(right) || !Number.isFinite(cutoff) || cutoff<=0 || cutoff>1) return;
  const material=original.clone(),maps=[open];
  function paint(bits) {
    const canvas=document.createElement("canvas");
    Object.assign(canvas,{width,height});
    const ctx=canvas.getContext("2d");
    ctx.drawImage(open.image,0,0);
    const data=eyeAtlasPixels(ctx.getImageData(0,0,width,height).data,{left,right},bits);
    const map=new T.DataTexture(data,width,height);
    for (const key of ["colorSpace","wrapS","wrapT","magFilter","minFilter","flipY","channel"])
      map[key]=open[key];
    map.generateMipmaps=map.needsUpdate=true;
    return map;
  }
  function setLids(bits) {
    material.map=maps[bits]??=paint(bits);
    // Clean view temporarily replaces the material. Shape has no map.
    if (mesh.material!==original && mesh.material.map) mesh.material.map=material.map;
  }
  let driver;
  try {
    driver=playback===undefined?eyeAtlasDriver(cutoff,setLids):eyeAtlasPlayback(playback,setLids);
  } catch {
    material.dispose();
    return;
  }
  return {...driver,cutoff,playback,
    enter() { mesh.material=material; },
    leave() { mesh.material=original; },
    dispose() {
      mesh.material=original;
      material.dispose();
      maps.slice(1).forEach(map=>map.dispose());
    }
  };
}

export function facePane(T,options,panel) {
  const {offset,clips=[]}=options;
  const clip=bakedMorphClip(offset,clips);
  if (!clip) return faceControls(T,options,panel);

  // Keep the editable timeline separate so previewing the export preserves unsaved keys.
  const toggle=document.createElement("button"),preview=document.createElement("div"),editor=document.createElement("div");
  panel.replaceChildren(toggle,preview);
  const showTake=faceControls(T,options,preview,clip);
  let showEditor,editing=false;
  toggle.textContent="Edit expressions";
  toggle.onclick=()=>{
    (editing?showEditor:showTake)(false);
    editing=!editing;
    if (editing) showEditor??=faceControls(T,options,editor);
    toggle.textContent=editing?"View baked take":"Edit expressions";
    panel.replaceChildren(toggle,editing?editor:preview);
    (editing?showEditor:showTake)(true);
  };
  return active=>(editing?showEditor:showTake)(active);
}

function faceControls(T,{canvas,label:report,library,edits,clips=[],offset,associations,model,camera,controls,draw,box,size,front=0,signal},panel,morph) {
  panel.replaceChildren();
  const targets=bindings(model),rows=[];
  const names=Object.values(groups).flat();
  const count=names.filter(name=>targets.has(name)).length;
  function add(parent,tag,text="") {
    const el=document.createElement(tag);
    el.textContent=text;
    parent.append(el);
    return el;
  }
  const lids=count || morph?null:previewLids(T,model);
  const baked=morph?morphTake(morph):lids?.playback;
  add(panel,"strong",count+" / 52 ARKit shapes");
  const angles=add(panel,"section");
  let head,joint,saved;
  const joints=[];
  model.traverse(node=>{
    if (node.isBone && /(?:^|[:_]|mixamorig)head$/i.test(node.name)) joints.push(node);
    if (!/^(head|face)$/i.test(node.name)) return;
    if (node.isBone) joint=node;
    else if (node.isMesh || node.isGroup) head=node;
  });
  if (joints.length===1) joint=joints[0];
  let motion;
  if (baked && offset) {
    motion=bakedHeadMotion(offset,baked,joint,associations);
    if (!motion) add(panel,"small","Head motion unavailable. Check the take and joint mapping.");
  }
  // Counted, so a save clears only the edits it sent. Buttons lock during a save, sliders do not.
  const counts={"face-timeline":0,"face-expression":0};
  const editNames={"face-timeline":"Face timeline","face-expression":"Face expression"};
  const touch=key=>{ counts[key]++; edits.set(key,editNames[key],true); };
  const settled=(key,count=counts[key])=>{ if (counts[key]===count) edits.set(key,editNames[key],false); };
  const slider=()=>touch("face-expression");
  let closeView,angle=0,stash;
  function gameTarget() {
    return joint?joint.getWorldPosition(new T.Vector3()):box.getCenter(new T.Vector3());
  }
  function frame(nextAngle) {
    angle=nextAngle;
    if (closeView) {
      const chase=range.value==="chase";
      const pitch=chase?Math.atan2(4.3,17):.55;
      controls.target.copy(gameTarget());
      camera.fov=55;
      camera.updateProjectionMatrix();
      camera.position.setFromSphericalCoords(chase?Math.hypot(17,4.3):6.3,Math.PI/2-pitch,Math.PI-angle-front).add(controls.target);
      controls.update();
      draw();
      return;
    }
    model.updateMatrixWorld(true);
    const target=controls.target;
    let extent;
    if (head) {
      const bounds=new T.Box3().setFromObject(head,true);
      bounds.getCenter(target);
      extent=bounds.getSize(new T.Vector3());
    } else {
      box.getCenter(target);
      if (joint) { joint.getWorldPosition(target); target.y+=size.y*.035; }
      else target.y=box.max.y-size.y*.14;
      const span=size.y*(joint ? .22 : .34);
      extent=new T.Vector3(span,span,span);
      const bounds=joint && skinnedBox(T,model,joint);
      if (bounds) {
        bounds.getCenter(target);
        bounds.getSize(extent);
      }
    }
    // The caption takes the top 46 px, so a low stage needs more air than a tall one.
    const margin=Math.max(1.22,Math.min(2,1/(1-2*46/(canvas.clientHeight || Infinity))));
    const distance=fitDistance({size:extent.toArray(),angle:angle+front,fov:camera.fov,aspect:camera.aspect,margin});
    camera.position.fromArray(viewDirection("front",angle+front)).multiplyScalar(Math.max(.05,distance)).add(target);
    controls.update();
    draw();
  }
  for (const [label,angle] of [["Front",0],["3/4",Math.PI/4],["Profile",Math.PI/2]])
    add(angles,"button",label).onclick=()=>frame(angle);
  add(panel,"small",head?"Head mesh":joint?"Approximate head joint view":"Estimated head view");
  add(panel,"small",baked?(morph?"Morph":"Eye atlas")+" / Baked take / "+baked.name:lids?"Eye atlas / Preview only / Cutoff "+lids.cutoff:count?"Leaving Face restores the model.":"No ARKit shapes on this revision.");
  const display=displayPreview(T,model),modes=add(panel,"section");
  let mode="Texture",activeNames=[];
  const range=add(panel,"select");
  range.setAttribute("aria-label","Game camera");
  add(range,"option","Shore · 6.3 m").value="shore";
  add(range,"option","Chase · 17.5 m").value="chase";
  range.onchange=()=>frame(angle);
  const hint=add(panel,"small");
  function restoreCloseView() {
    if (!closeView) return;
    const anchor=gameTarget();
    camera.position.copy(closeView.eye).add(anchor);
    controls.target.copy(closeView.target).add(anchor);
    camera.fov=closeView.fov;
    camera.updateProjectionMatrix();
    angle=closeView.angle;
    closeView=null;
    controls.update();
  }
  function show(next) {
    mode=next;
    for (const button of modes.children) button.setAttribute("aria-pressed",button.textContent===mode);
    hint.textContent=mode==="Shape"?(activeNames.length?"Peak displacement in orange for "+activeNames.join(", "):"Move a slider to highlight its region."):"";
    display(mode,activeNames);
    range.hidden=mode!=="In game";
    if (range.hidden) restoreCloseView();
    else {
      hint.textContent="Distance preview · Loaded model and viewer lighting. Project LOD and colour grade unavailable.";
      if (!closeView) {
        const anchor=gameTarget();
        closeView={angle,fov:camera.fov,eye:camera.position.clone().sub(anchor),target:controls.target.clone().sub(anchor)};
      }
      frame(angle);
      return;
    }
    draw();
  }
  for (const name of ["Texture","Clean","Shape","In game"]) {
    const button=add(modes,"button",name);
    button.onclick=()=>show(name);
  }
  signal.addEventListener("abort",()=>{ restoreCloseView(); display("Texture",[]); },{once:true});
  const timeline=add(panel,"details");
  timeline.hidden=!count && !joint && !lids;
  const summary=add(timeline,"summary","Face timeline");
  const duration=add(timeline,"select");
  duration.setAttribute("aria-label","Clip duration");
  for (let i=1;i<=10;i++) add(duration,"option",i+" s").value=i;
  duration.value=baked?.dur??4;
  duration.disabled=!!baked;
  const shelf=add(panel,"div");
  const simple=add(panel,"details");
  simple.open=count>0;
  simple.hidden=!count || !!morph;
  add(simple,"summary","Simple controls");
  const sides=add(simple,"section"),fields=add(simple,"div"),byName=new Map();
  let sync=()=>{};
  function refresh(names) {
    if (preview) {
      stopPreview();
      for (const row of byName.values()) row.set(row.input.valueAsNumber);
      rotate();
    }
    plot();
    sync();
    if (mode==="Shape" && activeNames.join()!==names.join()) {
      activeNames=names;
      show(mode);
    } else { activeNames=names; draw(); }
  }
  function choose(side) {
    for (const button of sides.children) button.setAttribute("aria-pressed",button.textContent===side);
    fields.replaceChildren();
    const updates=[];
    for (const {title,low,high} of simpleControls(targets,side)) {
      const label=add(fields,"label",title),value=add(label,"span"),input=add(label,"input");
      Object.assign(input,{type:"range",min:low.length?-1:0,max:high.length?1:0,step:.01});
      input.setAttribute("aria-label",title);
      input.title=[low.join(", "),high.join(", ")].join("  to  ");
      input.oninput=()=>{
        const w=input.valueAsNumber;
        slider();
        for (const name of low) byName.get(name).set(Math.max(0,-w));
        for (const name of high) byName.get(name).set(Math.max(0,w));
        refresh(w<0?low:w>0?high:[]);
      };
      updates.push(()=>{
        const read=list=>list.map(n=>byName.get(n).input.valueAsNumber);
        const a=read(low),b=read(high),mixed=new Set(a).size>1 || new Set(b).size>1 || (a[0] && b[0]);
        input.value=mixed?0:(b[0]||0)-(a[0]||0);
        value.textContent=mixed?"Mixed":input.valueAsNumber.toFixed(2);
      });
    }
    sync=()=>updates.forEach(update=>update());
    sync();
  }
  for (const side of ["Both","Left","Right"]) add(sides,"button",side).onclick=()=>choose(side);
  const axes={};
  const headValues=()=>Object.fromEntries(["tilt","nod","turn"].map(k=>[k,axes[k]?.valueAsNumber??0]));
  function rotate() {
    if (!joint) return;
    const {nod,turn,tilt}=headValues(),r=Math.PI/180;
    joint.quaternion.copy(saved.rotation).multiply(new T.Quaternion().setFromEuler(new T.Euler(nod*r,turn*r,tilt*r,"YXZ")));
    for (const input of Object.values(axes)) input.previousSibling.textContent=input.value+" degrees";
  }
  if (joint && !baked) for (const key of ["tilt","nod","turn"]) {
    const title="Head "+key,label=add(panel,"label",title);
    add(label,"span");
    const input=axes[key]=add(label,"input");
    Object.assign(input,{type:"range",min:-45,max:45,step:.1,value:0});
    input.setAttribute("aria-label",title);
    input.oninput=()=>{ slider(); rotate(); refresh(activeNames); };
  }
  const reset=add(panel,"button","Zero sliders");
  if (baked) reset.remove();
  reset.disabled=!count && !joint;
  reset.onclick=()=>{ settled("face-expression"); clearSelection(); applyPose({weights:{},head:{}}); };
  if (!morph) for (const [title,list] of Object.entries(groups)) {
    const group=add(panel,"details");
    const available=list.filter(name=>targets.has(name)).length;
    group.open=available>0;
    add(group,"summary",title+"  "+available+" / "+list.length);
    for (const name of list) {
      const entries=targets.get(name);
      const label=add(group,"label",name),value=add(label,"span");
      const input=add(label,"input");
      Object.assign(input,{type:"range",min:0,max:1,step:.01,disabled:!entries,value:0});
      input.setAttribute("aria-label",name);
      if (!entries) { value.textContent="not on this head"; continue; }
      function set(weight,apply=true) {
        input.value=weight;
        value.textContent=input.valueAsNumber.toFixed(2);
        if (apply) for (const {weights,index} of entries) weights[index]=input.valueAsNumber;
      }
      input.oninput=()=>{ slider(); set(input.valueAsNumber); refresh([name]); };
      rows.push({set,entries});
      byName.set(name,{set,input});
    }
  }
  function applyPose({weights,head}) {
    for (const [name,row] of byName) row.set(weights[name]??0);
    for (const [key,input] of Object.entries(axes)) input.value=head[key]??0;
    rotate();
    refresh(Object.keys(weights).filter(k=>weights[k]));
  }
  let clearSelection=()=>{};
  const options=presets(byName);
  if (options.length) {
    const menu=add(shelf,"select");
    menu.setAttribute("aria-label","Expression preset");
    add(menu,"option","Try a preset...");
    for (const p of options) add(menu,"option",p.name);
    menu.onchange=()=>{
      const pose=options[menu.selectedIndex-1];
      if (pose) {
        settled("face-expression");
        clearSelection();
        applyPose({...pose,head:{}});
      }
      menu.selectedIndex=0;
    };
  }
  const currentPose=()=>({
    weights:Object.fromEntries([...byName].map(([n,row])=>[n,row.input.valueAsNumber])),
    head:headValues()
  });
  let endReview;
  if (options.length && !baked) {
    const start=add(panel,"button","Review expressions");
    panel.insertBefore(start,angles);
    const votes=new Map();
    start.onclick=()=>{
      stopCamera?.();
      stopPreview();
      const previous={pose:currentPose(),mode,angle,range:range.value,enabled:controls.enabled};
      const editor=[...panel.children];
      panel.replaceChildren();
      add(panel,"strong","Expression review");
      add(panel,"small","Shore · 6.3 m · Front view. Select a pose to rate it. Presets use this head’s available shapes.");
      const progress=add(panel,"small");
      progress.setAttribute("aria-live","polite");
      range.value="shore";
      controls.enabled=false;
      angle=0;
      show("In game");
      const list=add(panel,"div");
      let active;
      function previewPose(pose) {
        active=pose;
        applyPose({...pose,head:{}});
        frame(0);
        update();
      }
      const entries=options.map(pose=>{
        const row=add(list,"section");
        row.style.cssText="display:grid;grid-template-columns:1fr 92px 60px;align-items:center";
        const name=add(row,"button",pose.name);
        name.onclick=()=>previewPose(pose);
        const choices=["Reads clearly","Unclear"].map(label=>{
          const button=add(row,"button",label);
          button.setAttribute("aria-label",pose.name+" · "+label);
          button.onclick=()=>{
            votes.set(pose.name,label);
            edits.set("face-ratings","Expression ratings",true);
            update();
          };
          return button;
        });
        for (const button of row.children) button.style.cssText="margin:2px 0;padding:4px 2px;min-height:26px";
        return ()=>{
          name.setAttribute("aria-pressed",pose===active);
          for (const button of choices) {
            button.disabled=pose!==active;
            button.setAttribute("aria-pressed",votes.get(pose.name)===button.textContent);
          }
        };
      });
      const actions=add(panel,"section");
      const download=add(actions,"button","Download ratings");
      add(panel,"small","Download before changing models or reloading to keep your ratings.");
      function update() {
        progress.textContent=votes.size+" / "+options.length+" rated";
        download.disabled=!votes.size;
        entries.forEach(refresh=>refresh());
      }
      download.onclick=()=>{
        const params=library?.params;
        const lines=["character,revision,sha256,view,expression,rating,weights"];
        for (const {name,weights} of options) lines.push([
          params?.get("id")??"draft",params?.get("rev"),params?.get("sha"),"shore-front",
          name,votes.get(name)??"unrated",Object.entries(weights).map(([k,v])=>k+"="+v).join(" ")
        ].join(","));
        const link=document.createElement("a");
        link.download="expression-review.csv";
        link.href=URL.createObjectURL(new Blob([lines.join("\r\n")],{type:"text/csv"}));
        link.click();
        edits.set("face-ratings","Expression ratings",false);
        setTimeout(()=>URL.revokeObjectURL(link.href),1000);
      };
      endReview=add(actions,"button","Back to editing").onclick=()=>{
        endReview=null;
        panel.replaceChildren(...editor);
        controls.enabled=previous.enabled;
        range.value=previous.range;
        applyPose(previous.pose);
        show(previous.mode);
        frame(previous.angle);
      };
      previewPose(options.find(p=>!votes.has(p.name))??options[0]);
    };
  }
  const keys=[],body=add(timeline,"select");
  body.setAttribute("aria-label","Body layer");
  add(body,"option","Rest pose");
  const bodies=clips.filter(c=>c.duration>0 && !c.tracks.some(t=>t.name.includes(".morphTargetInfluences")));
  for (const c of bodies) add(body,"option",c.name);
  const timeLabel=add(timeline,"label","Expression"),clock=add(timeLabel,"span"),cursor=add(timeLabel,"input");
  Object.assign(cursor,{type:"range",min:0,max:4,step:.01,value:0});
  cursor.setAttribute("aria-label","Face time");
  const actions=add(timeline,"section"),play=add(actions,"button","Play"),
    record=add(actions,"button","Set key"),remove=add(actions,"button","Delete key");
  const markers=add(timeline,"section");
  const cues={visemes:[],blinks:[]};
  function syncDuration() {
    cursor.max=duration.value;
    const last=Math.max(keys.at(-1)?.time??0,cues.visemes.at(-1)?.time??0,
      cues.blinks.at(-1)?.time??0,(cues.capture?.samples.at(-1)[0]??0)/1000);
    for (const option of duration.options) option.disabled=+option.value<last;
    summary.textContent="Face timeline / "+duration.value+" s"+(cues.capture?" / recorded scores":"");
  }
  duration.onchange=()=>{ touch("face-timeline"); stopPreview(); syncDuration(); seek(); };
  syncDuration();
  const layers=add(timeline,"div");
  layers.hidden=!count && !lids;
  const speech=add(layers,"select");
  speech.setAttribute("aria-label","Viseme");
  for (const [name,map] of Object.entries(visemes)) {
    const option=add(speech,"option",name);
    option.disabled=name!=="sil" && !Object.keys(map).some(n=>byName.has(n));
  }
  function cueRow(track,label,read) {
    const row=add(layers,"section"),set=add(row,"button","Set "+label),
      del=add(row,"button","Delete "+label),points=add(layers,"section");
    function render(previewNow=true) {
      points.replaceChildren();
      for (const cue of track) {
        const button=add(points,"button",cue.name+" "+cue.time.toFixed(2)+" s");
        button.onclick=()=>{ cursor.value=cue.time; cursor.oninput(); };
      }
      if (previewNow) { stopPreview(); seek(); }
    }
    function change(insert) {
      const time=cursor.valueAsNumber,index=track.findIndex(c=>c.time===time);
      if (index>=0) track.splice(index,1);
      if (insert) track.push({time,name:read()});
      track.sort((a,b)=>a.time-b.time);
      touch("face-timeline");
      render();
    }
    set.onclick=()=>change(true);
    del.onclick=()=>change(false);
    return {row,render,update(time) {
      del.disabled=!track.some(c=>c.time===time);
      for (const [i,c] of track.entries()) points.children[i].setAttribute("aria-pressed",c.time===time);
    }};
  }
  const mouth=cueRow(cues.visemes,"viseme",()=>speech.value);
  const eyes=cueRow(cues.blinks,"blink",()=>"Blink");
  if (lids || pair("eyeBlink").some(n=>byName.has(n))) {
    let seed=1;
    add(eyes.row,"button","Auto-blink").onclick=()=>{
      cues.blinks.splice(0,cues.blinks.length,...autoBlinks(seed,+duration.value));
      seed+=1009;
      touch("face-timeline");
      eyes.render();
    };
  } else {
    eyes.row.remove();
    add(layers,"small","Blink needs eyeBlink targets.");
  }
  const channel=add(layers,"select"),graph=add(layers,"canvas"),value=add(layers,"small");
  channel.setAttribute("aria-label","Graph blendshape");
  for (const name of byName.keys()) add(channel,"option",name);
  Object.assign(graph,{width:404,height:76});
  graph.style.cssText="position:static;height:auto;cursor:default;width:100%;display:block;background:#17232d;border-radius:5px";
  if (!lids && !baked) add(timeline,"small","Sliders edit the base pose. The graph includes speech and blinks. Save a clip before reloading.");
  if (lids || baked) {
    for (const el of [speech,mouth.row,channel,graph,value]) el.remove();
    if (baked) for (const el of [layers,record,remove]) el.remove();
    add(actions,"button","Stop").onclick=()=>{ stopPreview(); cursor.value=0; position(); draw(); };
  }
  let preview,raf,frames,morphAction;
  function plot() {
    if (!count || baked) return;
    const ctx=graph.getContext("2d"),index=Math.round(cursor.valueAsNumber*100);
    const weight=i=>frames?.[i].weights[channel.value]??byName.get(channel.value).input.valueAsNumber;
    ctx.clearRect(0,0,404,76);
    ctx.fillStyle="#364551";
    for (let x=2;x<=402;x+=100) ctx.fillRect(x,0,1,76);
    ctx.fillRect(0,38,404,1);
    ctx.beginPath();
    for (let i=0;i<=400;i++) ctx.lineTo(i+2,72-weight(Math.round(i*+duration.value/4))*68);
    ctx.strokeStyle="#6fe4c6";
    ctx.lineWidth=2;
    ctx.stroke();
    ctx.fillStyle="#ffca76";
    ctx.fillRect(index*4/+duration.value+1,0,2,76);
    value.textContent=channel.value+"  "+weight(index).toFixed(2);
  }
  channel.onchange=plot;
  function followHead(update) {
    const before=joint?.getWorldPosition(new T.Vector3());
    update();
    if (!joint) return;
    const delta=joint.getWorldPosition(new T.Vector3()).sub(before);
    camera.position.add(delta);
    controls.target.add(delta);
    controls.update();
  }
  function stopPreview() {
    cancelAnimationFrame(raf);
    raf=undefined;
    play.textContent="Play";
    if (preview) {
      followHead(()=>{
        motion?.reset();
        preview.stopAllAction();
      });
      report("Face");
    }
    lids?.reset();
    preview=null;
    morphAction=null;
    frames=null;
  }
  function position() {
    const time=cursor.valueAsNumber;
    clock.textContent=time.toFixed(2)+" s";
    remove.disabled=!keys.some(k=>k.time===time);
    for (const marker of markers.children) marker.setAttribute("aria-pressed",+marker.value===time);
    mouth.update(time);
    eyes.update(time);
    play.disabled=!baked && !cues.capture && !keys.length && !body.selectedIndex && !cues.visemes.length && !cues.blinks.length;
    return time;
  }
  function seek() {
    const time=position();
    if (!preview) {
      syncDuration();
      if (joint) joint.quaternion.copy(saved.rotation);
      if (baked) {
        preview=new T.AnimationMixer(model);
        if (morph) {
          morphAction=preview.clipAction(morph).setLoop(T.LoopOnce,1).play();
          morphAction.clampWhenFinished=true;
        }
        if (body.selectedIndex) preview.clipAction(bodies[body.selectedIndex-1]).play();
      } else {
        const base=keys.length?keys:[{time:0,...currentPose()}];
        frames=Array.from({length:100*+duration.value+1},(_,i)=>layerPose(samplePose(base,i/100),cues,i/100));
        preview=faceMixer(T,model,bodies[body.selectedIndex-1],frames,joint);
      }
    }
    // LoopOnce pauses at the last sample. Resume before a reverse seek.
    if (morphAction) morphAction.paused=false;
    if (baked) lids?.seek(time);
    else lids?.seek(keys.length?samplePose(keys,time):currentPose(),cues,time);
    const evaluateBody=()=>preview.setTime(time);
    followHead(()=>motion?motion.seek(time,evaluateBody):evaluateBody());
    plot();
    report("Face / "+body.selectedOptions[0].text);
    if (keys.length) {
      const {weights,head}=samplePose(keys,time);
      for (const [name,row] of byName) row.set(weights[name],false);
      for (const [name,input] of Object.entries(axes)) {
        input.value=head[name];
        input.previousSibling.textContent=input.value+" degrees";
      }
      sync();
      clearSelection();
      settled("face-expression"); // the keys now set the sliders
    }
    draw();
  }
  function edit(insert) {
    touch("face-timeline");
    if (insert) settled("face-expression");
    const time=cursor.valueAsNumber,pose=currentPose();
    stopPreview();
    const i=keys.findIndex(k=>k.time===time);
    if (i>=0) keys.splice(i,1);
    if (insert) keys.push({time,...pose});
    keys.sort((a,b)=>a.time-b.time);
    renderKeys();
    if (!keys.length) applyPose(pose);
    seek();
  }
  function renderKeys() {
    markers.replaceChildren();
    for (const k of keys) {
      const button=add(markers,"button",k.time.toFixed(2)+" s");
      button.value=k.time;
      button.onclick=()=>{ cursor.value=k.time; cursor.oninput(); };
    }
  }
  record.onclick=()=>edit(true);
  remove.onclick=()=>edit(false);
  body.onchange=()=>{ stopPreview(); seek(); };
  cursor.oninput=()=>{ if (raf!==undefined) play.click(); seek(); };
  play.onclick=()=>{
    if (raf!==undefined) {
      cancelAnimationFrame(raf);
      raf=undefined;
      play.textContent="Play";
      return;
    }
    const start=performance.now()-cursor.valueAsNumber*1000;
    function tick(now) {
      cursor.value=Math.max(0,now-start)%(+duration.value*1000)/1000;
      seek();
      raf=requestAnimationFrame(tick);
    }
    play.textContent="Pause";
    raf=requestAnimationFrame(tick);
  };
  position();
  plot();
  signal.addEventListener("abort",stopPreview,{once:true});
  if (lids) signal.addEventListener("abort",()=>lids.dispose(),{once:true});
  let loaded=false;
  let stopCamera;
  async function openClips() {
    const {apiFetch,params}=library,url="plugin/characters/face-clips?"+params;
    const box=add(timeline,"div"),status=add(box,"small");
    let data;
    try { data=await apiFetch(url); }
    catch { status.textContent="Saved clips unavailable."; return; }
    if (signal.aborted) return;
    if (count || lids) stopCamera=webcam({add,parent:timeline,saving:box,
      channels:lids?pair("eyeBlink"):names.filter(n=>n!=="tongueOut"),
      apiFetch,generation:data.generation,signal,duration,apply(take) {
        stopPreview();
        cues.capture=take;
        touch("face-timeline");
        cursor.value=0;
        seek();
      }});
    const menu=add(box,"select"),load=add(box,"button","Load clip"),
      name=add(box,"input"),save=add(box,"button","Save clip");
    menu.setAttribute("aria-label","Saved face clips");
    name.placeholder="New clip name";
    name.maxLength=48;
    name.setAttribute("aria-label","New clip name");
    function list() {
      menu.replaceChildren();
      for (const c of data.clips) add(menu,"option",c.name).value=c.key;
      load.disabled=menu.hidden=load.hidden=!data.clips.length;
      status.textContent="Loading replaces the face tracks and keeps the body layer.";
    }
    list();
    save.onclick=async()=>{
      if (!name.value.trim()) { name.focus(); return; }
      const body={previous:data.previous,name:name.value.trim(),dur:+duration.value,capture:cues.capture,
        keys:keys.length?keys:[{time:0,...currentPose()}],
        visemes:cues.visemes.map(c=>[c.time,c.name]),blinks:cues.blinks.map(c=>c.time)};
      load.disabled=save.disabled=true;
      const sent=counts["face-timeline"];
      try {
        data=await apiFetch(url,{method:"POST",generation:data.generation,body});
        list();
        menu.selectedIndex=data.clips.length-1;
        name.value="";
        settled("face-timeline",sent);
        status.textContent="Saved "+body.name+". Loading replaces the face tracks.";
      } catch { status.textContent="Save failed. Use a new name or reload to check the library."; }
      finally { save.disabled=false; load.disabled=!data.clips.length; }
    };
    const tracks=["face-timeline","face-expression"];
    load.onclick=()=>{
      const unsaved=tracks.filter(edits.has),key=menu.value;
      edits.leave(()=>read(key,unsaved),"load "+menu.selectedOptions[0].text,tracks);
    };
    async function read(key,unsaved) {
      const before=tracks.map(k=>counts[k]);
      const restore=()=>{ for (const k of unsaved) edits.set(k,editNames[k],true); };
      load.disabled=save.disabled=true;
      try {
        const take=await apiFetch(url+"&clip="+key);
        if (!saved || signal.aborted) return;
        // Edits made while the clip loaded are newer than the answer to the question.
        if (tracks.every((k,i)=>counts[k]===before[i])) return replace(take);
        restore();
        edits.leave(()=>replace(take),"load "+take.clip.name,tracks);
      } catch {
        status.textContent="Could not load this clip.";
        restore();
      } finally { load.disabled=save.disabled=false; }
    }
    function replace(take) {
      if (!saved || signal.aborted) return;
      stopPreview();
      stopCamera?.();
      duration.value=take.clip.dur;
      cues.capture=take.clip.capture;
      keys.splice(0,keys.length,...take.keys);
      cues.visemes.splice(0,cues.visemes.length,...take.clip.visemes.map(([time,name])=>({time,name})));
      cues.blinks.splice(0,cues.blinks.length,...take.clip.blinks.map(time=>({time,name:"Blink"})));
      renderKeys();
      mouth.render(false);
      eyes.render(false);
      cursor.value=0;
      seek();
      for (const k of tracks) settled(k);
      status.textContent="Loaded "+take.clip.name+".";
    }
  }
  async function openLibrary() {
    if (baked || loaded || !library || !(count || joint || lids)) return;
    loaded=true;
    openClips();
    const {apiFetch,params}=library,url="plugin/characters/poses?"+params;
    const status=add(shelf,"small","Loading expressions...");
    let data;
    try { data=await apiFetch(url); }
    catch { status.textContent="Expressions unavailable."; return; }
    const cards=add(shelf,"section"),mix=add(shelf,"div");
    const editor=add(shelf,"details");
    add(editor,"summary","Save expression");
    const name=add(editor,"input"),tags=add(editor,"input");
    for (const [input,title] of [[name,"Pose name"],[tags,"Tags, comma separated"]]) {
      input.placeholder=title;
      input.setAttribute("aria-label",title);
    }
    name.maxLength=48;
    const buttons=add(editor,"section"),save=add(buttons,"button","Save new"),update=add(buttons,"button","Update selected");
    let selected=null;
    function select(row) {
      selected=row?.key??null;
      update.disabled=!row;
      name.value=row?.pose.name??"";
      tags.value=row?.pose.tags.join(", ")??"";
      for (const card of cards.children) card.setAttribute("aria-pressed",card.dataset.key===selected);
    }
    clearSelection=()=>select(null);
    function render() {
      status.textContent=data.poses.length?"Expressions":"Save a pose to start your library.";
      cards.replaceChildren();
      mix.replaceChildren();
      for (const row of data.poses) {
        const button=add(cards,"button"),img=add(button,"img");
        Object.assign(img,{width:64,height:64,alt:"",src:row.image});
        button.dataset.key=row.key;
        button.style.cssText="display:grid;flex:0 1 76px;overflow-wrap:anywhere;margin:3px 0;text-align:center";
        add(button,"div",row.pose.name).style.width="64px";
        button.title=row.pose.tags.join(", ");
        button.onclick=()=>{ settled("face-expression"); select(row); applyPose(row.pose); };
      }
      select(null);
      if (data.poses.length<2) return;
      const sources=add(mix,"section");
      function source(title,index) {
        const input=add(sources,"select");
        input.style.width="47%";
        input.setAttribute("aria-label",title);
        for (const {pose} of data.poses) add(input,"option",pose.name);
        input.selectedIndex=index;
        return input;
      }
      const a=source("Pose A",0),b=source("Pose B",1);
      const label=add(mix,"label","Mix"),amount=add(label,"span"),amountInput=add(label,"input");
      Object.assign(amountInput,{type:"range",min:0,max:100,value:0});
      amountInput.setAttribute("aria-label","Mix poses");
      const method=add(mix,"select");
      method.setAttribute("aria-label","Mix method");
      for (const title of ["Blend A to B","Add B to A"]) add(method,"option",title);
      a.onchange=b.onchange=method.onchange=amountInput.oninput=()=>{
        settled("face-expression");
        select(null);
        amount.textContent=amountInput.value+"%";
        applyPose(mixPoses(data.poses[a.selectedIndex].pose,data.poses[b.selectedIndex].pose,
          amountInput.valueAsNumber/100,method.selectedIndex===1));
      };
    }
    async function persist(replace) {
      const pose={name:name.value.trim(),tags:tags.value.split(",").map(t=>t.trim()).filter(Boolean),
        ...currentPose(),from:"manual"};
      if (!pose.name || data.poses.some(p=>p.key!==replace && p.pose.name===pose.name)) {
        status.textContent="Choose a unique name."; return;
      }
      save.disabled=update.disabled=true;
      const sent=counts["face-expression"];
      try {
        const tile=document.createElement("canvas"),s=Math.min(canvas.width,canvas.height);
        tile.width=tile.height=128;
        draw();
        tile.getContext("2d").drawImage(canvas,(canvas.width-s)/2,(canvas.height-s)/2,s,s,0,0,128,128);
        const image=tile.toDataURL("image/jpeg",.8);
        data=await apiFetch(url,{method:"POST",generation:data.generation,body:{previous:data.previous,pose,image,replace}});
        settled("face-expression",sent);
        render();
        select(data.poses.find(p=>p.pose.name===pose.name));
        editor.open=false;
      } catch { status.textContent="Save failed. Check tags and edit target or reload for newer poses."; }
      finally { save.disabled=false; update.disabled=!selected; }
    }
    save.onclick=()=>persist(null);
    update.onclick=()=>persist(selected);
    render();
  }
  return active=>{
    if (active===!!saved) return;
    if (active) {
      report("Face");
      lids?.enter();
      saved={rotation:joint?.quaternion.clone(),eye:camera.position.clone(),target:controls.target.clone()};
      for (const {entries,set} of rows) {
        for (const e of entries) e.initial=e.weights[e.index];
        set(entries[0].initial,false);
      }
      for (const input of Object.values(axes)) input.value=0;
      rotate();
      openLibrary();
      if (!morph) choose("Both");
      activeNames=[];
      show("Texture");
      frame(0);
      if (stash) applyPose(stash);
      stash=null;
    } else {
      endReview?.();
      if (!baked && edits.has("face-expression")) stash=currentPose(); // back on the sliders on return
      stopCamera?.();
      restoreCloseView();
      stopPreview();
      for (const {entries} of rows) for (const e of entries) e.weights[e.index]=e.initial;
      display("Texture",[]);
      lids?.leave();
      clearSelection();
      if (joint) joint.quaternion.copy(saved.rotation);
      camera.position.copy(saved.eye);
      controls.target.copy(saved.target);
      report("Rest pose");
      saved=undefined;
      controls.update();
      draw();
    }
  };
}

// Approximate speech poses. A sparse head uses only the channels it has.
const bilateral=(base,w)=>Object.fromEntries(pair(base).map(n=>[n,w]));
export const visemes={
  sil:{},PP:{mouthClose:1,...bilateral("mouthPress",.6)},
  FF:{mouthRollLower:.65,jawOpen:.12},TH:{tongueOut:.45,jawOpen:.22},
  DD:{jawOpen:.23,...bilateral("mouthStretch",.15)},kk:{jawOpen:.38},
  CH:{jawOpen:.2,mouthFunnel:.44},SS:{jawOpen:.1,...bilateral("mouthStretch",.48)},
  nn:{jawOpen:.15,mouthClose:.1},RR:{jawOpen:.3,mouthPucker:.38},
  aa:{jawOpen:.85,...bilateral("mouthLowerDown",.25)},
  E:{jawOpen:.43,...bilateral("mouthSmile",.43)},
  ih:{jawOpen:.25,...bilateral("mouthSmile",.27)},
  oh:{jawOpen:.56,mouthFunnel:.72},ou:{jawOpen:.24,mouthPucker:.82}
};

export function autoBlinks(seed,duration=4) {
  const result=[];
  let time=0;
  while (time<duration) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    time+=2+4*seed/4294967296;
    if (time<=duration-.15) result.push({time:Math.round(time*100)/100,name:"Blink"});
  }
  return result;
}

export function layerPose(base,{visemes:speech,blinks,capture},time) {
  const weights={...base.weights};
  if (capture) {
    // Restore integer timestamps at frame boundaries (2.01 * 1000 falls short).
    const {samples,channels}=capture,nearest=Math.round(time*1000);
    const ms=nearest/1000===time?nearest:time*1000;
    const next=samples.findIndex(row=>row[0]>=ms);
    const b=next<0?samples.at(-1):samples[next],a=next>0 && ms!==b[0]?samples[next-1]:b;
    const u=a===b?0:(ms-a[0])/(b[0]-a[0]);
    channels.forEach((name,i)=>{
      if (Object.hasOwn(weights,name)) weights[name]=a[i+1]+u*(b[i+1]-a[i+1]);
    });
  }
  // Crossfade adjacent peaks up to 120 ms apart, returning to silence in gaps.
  for (let i=0;i<speech.length;i++) {
    const cue=speech[i],delta=time-cue.time;
    const neighbor=speech[i+(delta<0?-1:1)];
    const width=neighbor?Math.min(.12,Math.abs(neighbor.time-cue.time)):.12;
    if (Math.abs(delta)>=width) continue;
    for (const [name,w] of Object.entries(visemes[cue.name])) {
      if (Object.hasOwn(weights,name)) weights[name]=Math.min(1,weights[name]+w*(1-Math.abs(delta)/width));
    }
  }
  for (const blink of blinks) {
    // Subtract in milliseconds so a 100 Hz key exactly on the atlas cutoff closes the lids.
    const deltaMs=Math.round(Math.abs(time-blink.time)*1e9)/1e6;
    const closed=(150-deltaMs)/150;
    if (closed>0) for (const n of pair("eyeBlink")) {
      if (Object.hasOwn(weights,n)) weights[n]=Math.max(weights[n],closed);
    }
  }
  return {weights,head:base.head};
}

// Low heads have no morph targets. Supply virtual lids only for atlas sampling.
// The renderer owns the four textures, indexed by closed lids (left=1, right=2).
export function eyeAtlasDriver(cutoff,setLids) {
  if (!Number.isFinite(cutoff) || cutoff<=0 || cutoff>1) throw RangeError("Expected eye cutoff in (0, 1]");
  let current;
  function apply(bits) {
    if (bits!==current) setLids(bits);
    current=bits;
    return bits;
  }
  return {
    seek(base,cues,time) {
      const weights={eyeBlinkLeft:0,eyeBlinkRight:0,...base.weights};
      const {eyeBlinkLeft:left,eyeBlinkRight:right}=layerPose({weights},cues,time).weights;
      return apply((left>=cutoff?1:0)|(right>=cutoff?2:0));
    },
    reset:()=>apply(0)
  };
}

export function samplePose(keys,time) {
  const index=keys.findIndex(k=>k.time>=time);
  if (index<=0) return keys[index===0?0:keys.length-1];
  const a=keys[index-1],b=keys[index],u=(time-a.time)/(b.time-a.time);
  return mixPoses(a,b,u*u*(3-2*u));
}

// Bake eased keys at the scrub resolution. The body loops independently.
function faceMixer(T,model,body,poses,joint) {
  const mixer=new T.AnimationMixer(model);
  if (body) mixer.clipAction(body).play();
  const times=poses.map((_,i)=>i/100);
  const tracks=[];
  model.traverse(mesh=>{
    if (!mesh.isMesh || !mesh.morphTargetInfluences) return;
    const channels=Object.entries(mesh.morphTargetDictionary??{}).filter(([name])=>Object.hasOwn(poses[0].weights,name));
    if (!channels.length) return;
    const values=poses.flatMap(({weights})=>{
      const vector=mesh.morphTargetInfluences.slice();
      for (const [name,index] of channels) vector[index]=weights[name];
      return vector;
    });
    tracks.push(new T.NumberKeyframeTrack(mesh.uuid+".morphTargetInfluences",times,values));
  });
  function overlay(name,tracks,mode) {
    // Leave one tick past the endpoint so LoopOnce never pauses when scrubbing to the end.
    const clip=new T.AnimationClip(name,times.at(-1)+.01,tracks,mode);
    const action=mixer.clipAction(clip);
    action.clampWhenFinished=true;
    action.setLoop(T.LoopOnce,1).play();
  }
  if (tracks.length) overlay("Expressions",tracks);
  if (joint && poses.some(p=>Object.values(p.head).some(Boolean))) {
    const r=Math.PI/180;
    const rotations=poses.flatMap(({head:{nod,turn,tilt}})=>
      new T.Quaternion().setFromEuler(new T.Euler(nod*r,turn*r,tilt*r,"YXZ")).toArray());
    overlay("Head offset",[new T.QuaternionKeyframeTrack(joint.name+".quaternion",times,rotations)],T.AdditiveAnimationBlendMode);
  }
  return mixer;
}
