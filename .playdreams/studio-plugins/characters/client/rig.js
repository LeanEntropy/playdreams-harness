import { wireRotateGizmo } from "./rotate-wiring.js";

export async function rigPane(root,c,apiFetch,draft,onMap,edits) {
  function add(parent,tag,text) {
    const el = document.createElement(tag);
    el.textContent = text ?? "";
    parent.append(el);
    return el;
  }
  add(root,"h2",c.name);
  if (!c.stats?.joints) return add(root,"p","No skin in this revision.");
  const status = add(root,"p","Checking weights…");
  try {
    const query = new URLSearchParams({id:c.id,rev:c.workspaceRev});
    const report = draft ?? await apiFetch("plugin/characters/validate?"+query);
    const {digest,tree,humanoid,weights:w,otherTargets}=report;
    if (!draft && digest !== c.digest) throw new Error();
    status.textContent = w.vertices.toLocaleString("en-US")+" skinned vertices · "+w.maxInfluences+" max influences";
    const stats = add(root,"dl");
    for (const [label,value] of [["Unweighted",w.unweighted],["Not normalized",w.notNormalized],
      ["Over 4 influences",w.overFour],["Non-joint clip targets",otherTargets.length]]) {
      add(stats,"dt",label);
      add(stats,"dd",value);
    }
    const allowed=new Set(report.allowed);
    const unused=tree.filter(b=>!b.weighted);
    const editable=!draft && !!report.generation;
    const editor=add(root,"section");
    editor.className="cs-map";
    let warning,summary,previous=report.mapSha;
    const picks=[];
    if (unused.length) {
      const box=add(editor,"details");
      warning=add(box,"summary");
      add(box,"small","Check intentional helpers to exclude them from warnings.");
      for (const b of unused) {
        const label=add(box,"label");
        const check=add(label,"input");
        check.type="checkbox";
        check.checked=allowed.has(b.node);
        check.disabled=!editable;
        label.append(b.name);
        check.onchange=()=>{
          if (check.checked) allowed.add(b.node);
          else allowed.delete(b.node);
          refresh(true);
        };
      }
    }
    const slots=report.quadruped??humanoid;
    if (slots.length) {
      const box=add(editor,"details");
      summary=add(box,"summary");
      add(box,"small",draft?"Draft suggestions only":"Choose one joint per slot. Clear a slot with Unmatched.");
      const names=new Set(tree.map(b=>b.name));
      for (const {slot,node} of slots) {
        const label=add(box,"label",slot);
        const pick=add(label,"select");
        pick.setAttribute("aria-label",slot);
        pick.add(new Option("Unmatched",""));
        for (const b of tree) {
          const duplicate=names.size!==tree.length && tree.some(other=>other!==b && other.name===b.name);
          pick.add(new Option(b.name+(duplicate?" #"+b.node:""),String(b.node)));
        }
        pick.value=node===null?"":String(node);
        pick.disabled=!editable;
        pick.onchange=()=>refresh(true);
        picks.push(pick);
      }
    }
    const note=add(editor,"small"),save=add(editor,"button","Save rig map");
    save.hidden=!editable || !(summary || warning);
    let review;
    if (c.kind==="biped") {
      const box=add(editor,"details");
      add(box,"summary","Game skeleton · 52 bones + 2 sockets");
      add(box,"small","Preview only. Rebuild requires new weights, rebaking every clip and checking stress poses. Preserve procedural motion and review hair chains separately.");
      const target=add(box,"details");
      add(target,"summary","Target hierarchy");
      for (const path of gameSkeleton()) add(target,"small",path.filter(Boolean).join(" → "));
      add(target,"small","Sockets · hand.L → prop.L · hand.R → prop.R");
      review=add(box,"details");
    }
    function refresh(dirty) {
      edits.set("rig-map","Rig map",dirty);
      const assigned=picks.map(p=>p.value).filter(Boolean);
      if (review) {
        const groups=removalPreview(tree,new Set([...allowed,...assigned.map(Number)]));
        const candidates=groups.flatMap(([,bones])=>bones);
        review.replaceChildren();
        add(review,"summary","Proposed removals · "+candidates.length+" of "+tree.length);
        add(review,"small",candidates.filter(b=>b.weighted).length+" directly weighted (●). Based on source names. Mapped joints and checked helpers excluded.");
        for (const [reason,bones] of groups) {
          add(review,"strong",reason);
          add(review,"small",bones.map(b=>(b.weighted?"● ":"")+b.name).join(", "));
        }
      }
      const duplicate=assigned.length!==new Set(assigned).size;
      if (summary) summary.textContent=(report.quadruped?"Quadruped":"Humanoid")+" map · "+assigned.length+"/"+slots.length;
      if (warning) warning.textContent=unused.length+" joints without direct weights · "+unused.filter(b=>!allowed.has(b.node)).length+" warnings";
      note.textContent=duplicate?"Each joint can fill only one slot.":dirty?"Unsaved changes":previous?"Saved for this rig":editable?"Suggested settings":"";
      save.disabled=(!dirty && !!previous) || duplicate;
    }
    refresh(false);
    const kind=report.quadruped?"quadruped":"humanoid";
    onMap?.(slots);
    save.onclick=async()=>{
      const map={rigHash:digest,allowed:[...allowed],humanoid:[],
        [kind]:picks.map((p,i)=>({
        slot:slots[i].slot,node:p.value===""?null:Number(p.value)}))};
      editor.inert=true;
      note.textContent="Saving…";
      try {
        const result=await apiFetch("plugin/characters/rig-map?"+query,{method:"POST",generation:report.generation,body:{previous,map}});
        if (!result?.mapSha) throw Error();
        previous=result.mapSha;
        onMap?.(map[kind]);
        refresh(false);
      } catch { note.textContent="Save failed. Reload to check the current rig map."; }
      finally { editor.inert=false; }
    };
    add(root,"h3","Joint tree · "+tree.length);
    const branches = new Map([[null,add(root,"div")]]);
    branches.get(null).className = "cs-tree";
    const parents = new Set(tree.map(b=>b.parent));
    for (const {node,name,parent,weighted} of tree) {
      const branch = branches.get(parent);
      const box = parents.has(node) ? add(branch,"details") : null;
      if (box) {
        box.open = true;
        branches.set(node,box);
      }
      const label = add(box ?? branch,box ? "summary" : "div",name);
      label.title = "Node "+node+(weighted ? " · weighted" : " · no direct weights");
      if (!weighted) label.style.color = "var(--dim)";
    }
  } catch {
    status.textContent = "Rig unavailable. Reload to check the current revision.";
  }
}

// Each path extends an existing parent with a proposed chain.
export function gameSkeleton() {
  const paths=[["","root","hips","spine1","spine2","chest","neck","head"],
    ["head","hair_back1","hair_back2","hair_back3","hair_back4"],
    ["chest","scarf1","scarf2","scarf3"]];
  for (const side of ["L","R"]) {
    const pair=(parent,...names)=>paths.push([parent,...names.map(n=>n+"."+side)]);
    pair("head","eye");
    paths.push(["head","hair_side."+side+"1","hair_side."+side+"2"]);
    pair("chest","clavicle","upperarm","forearm","hand");
    pair("upperarm."+side,"upperarm_twist");
    pair("forearm."+side,"forearm_twist");
    for (const digit of ["thumb","index","fingers"]) pair("hand."+side,digit+"1",digit+"2");
    pair("hips","thigh","shin","foot","toe");
  }
  return paths;
}

const reductions=[
  ["Combine pelvis and neck segments",/^(Pelvis|NeckTwist02)$/],
  ["Remove share helpers",/^[LR]_(Elbow|Knee)ShareBone$/],
  ["Remove leg twists",/^[LR]_(Thigh|Calf)Twist0[12]$/],
  ["Keep one twist per arm segment",/^[LR]_(Upperarm|Forearm)Twist02$/],
  ["Shorten thumb and index",/^[LR]_(Thumb|Index)3$/],
  ["Replace with shared fingers",/^[LR]_(Mid|Ring|Pinky)[123]$/],
  ["Reparent eyes",/^FacialBone$/]
];

export function removalPreview(tree,protectedNodes) {
  return reductions.map(([reason,pattern])=>[reason,tree.filter(b=>
    !protectedNodes.has(b.node) && pattern.test(b.name))]).filter(([,bones])=>bones.length);
}

export function restChoices(bones) {
  return bones.filter(b=>bones.includes(b.parent) && b.children.every(child=>bones.includes(child)) &&
    b.name && b.name.length<=63 && bones.filter(other=>other.name===b.name).length===1);
}

export function parentChoices(bones,bone) {
  const joints=new Set(bones);
  const named=b=>b.name && b.name.length<=63 && bones.filter(other=>other.name===b.name).length===1;
  if (!joints.has(bone.parent) || !named(bone)) return [];
  function root(b) {
    while (joints.has(b.parent)) b=b.parent;
    return b;
  }
  const tree=root(bone);
  return bones.filter(candidate=>{
    if (candidate===bone.parent || !named(candidate) || root(candidate)!==tree) return false;
    for (let b=candidate;b;b=b.parent) if (b===bone) return false;
    return true;
  });
}

// Each primitive uses its own skin palette. Match the joint object across skins.
export function boneWeights(attributes,bones,bone) {
  const result=new Float32Array(attributes.skinIndex.count);
  for (let set=0; ;set++) {
    const joints=attributes[set?"joints_"+set:"skinIndex"];
    if (!joints) break;
    const weights=attributes[set?"weights_"+set:"skinWeight"];
    for (let i=0;i<result.length;i++) {
      for (let k=0;k<4;k++) {
        if (bones[joints.getComponent(i,k)]===bone) result[i]+=weights.getComponent(i,k);
      }
    }
  }
  return result;
}

export function heatmap(T,{model,draw,signal,camera,controls},root) {
  const skins=[], joints=new Set();
  model.traverse(mesh=>{
    if (!mesh.isSkinnedMesh) return;
    skins.push(mesh);
    mesh.skeleton.bones.forEach(b=>joints.add(b));
  });
  if (!skins.length) return;
  const bones=[...joints].sort((a,b)=>a.name.localeCompare(b.name));
  const box=document.createElement("section");
  box.innerHTML='<h3>Weight heatmap</h3><select data-local aria-label="Bone weights"></select><div hidden><small>0 · No influence<span>1 · Full</span></small><p></p><button data-local>Frame influence</button></div>';
  root.prepend(box);
  box.className="cs-heat";
  const pick=box.querySelector("select"), detail=box.querySelector("div"), focus=box.querySelector("button");
  pick.add(new Option("Original materials",""));
  bones.forEach((bone,i)=>pick.add(new Option(bone.name || "Joint "+i,String(i))));
  const palette=["#263344","#2183aa","#34ddc3","#ffda61","#ff5746"].map(c=>new T.Color(c));
  const active=[];
  function restore() {
    for (const {mesh,geometry,material,debug,paint} of active) {
      mesh.geometry=geometry;
      material.wireframe=paint.wireframe;
      mesh.material=material;
      debug.dispose();
      paint.dispose();
    }
    active.length=0;
  }
  function show(enabled,name) {
    if (name) pick.selectedIndex=bones.findIndex(b=>b.name===name)+1;
    restore();
    detail.hidden=!pick.value;
    if (enabled && pick.value) {
      const bone=bones[Number(pick.value)],color=new T.Color();
      let count=0, peak=0;
      for (const mesh of skins) {
        const {geometry,material}=mesh;
        const values=boneWeights(geometry.attributes,mesh.skeleton.bones,bone);
        const debug=geometry.clone(),rgb=new Float32Array(values.length*3);
        values.forEach((w,i)=>{
          const x=Math.min(1,w)*4, low=Math.min(3,Math.floor(x));
          color.copy(palette[low]).lerp(palette[low+1],x-low).toArray(rgb,i*3);
          if (w>0) count++;
          peak=Math.max(peak,w);
        });
        debug.setAttribute("color",new T.BufferAttribute(rgb,3));
        const paint=new T.MeshBasicMaterial({vertexColors:true,side:material.side,wireframe:material.wireframe,toneMapped:false});
        active.push({mesh,geometry,material,debug,paint,values});
        mesh.geometry=debug;
        mesh.material=paint;
      }
      detail.querySelector("p").textContent=(bone.parent?.name || "Root")+" → "+bone.name+" · "+
        count.toLocaleString("en-US")+" vertices · "+(peak*100).toFixed(1)+"% peak";
      focus.disabled=!count;
    }
    draw();
  }
  focus.onclick=()=>{
    const bounds=new T.Box3(),point=new T.Vector3();
    model.updateMatrixWorld(true);
    for (const {mesh,values} of active) values.forEach((w,i)=>{
      if (w>0) bounds.expandByPoint(mesh.localToWorld(mesh.getVertexPosition(i,point)));
    });
    const distance=Math.max(.12,bounds.getSize(point).length()*2.2/Math.min(camera.aspect,1));
    const direction=camera.position.clone().sub(controls.target).normalize();
    bounds.getCenter(controls.target);
    camera.position.copy(controls.target).addScaledVector(direction,distance);
    controls.update();
    draw();
  };
  pick.onchange=()=>show(true);
  signal.addEventListener("abort",restore,{once:true});
  return show;
}

export function poseJoints(slots,bones) {
  return slots.filter(({node})=>node!=null && bones.has(node));
}

const sides=["Left","Right"];
const arms=sides.flatMap(s=>["UpperArm","LowerArm","Hand"].map(k=>s+k));
const legs=sides.flatMap(s=>["UpperLeg","LowerLeg","Foot"].map(k=>s+k));
export function posePresets(joints) {
  const all=keys=>keys.every(k=>joints.has(k));
  if (!all(arms)) return [];
  const bend=all([...legs,"Hips","Spine"]);
  return ["T","A",...(bend?["Crouch"]:[]),"Reach up",...(bend?["Sit"]:[]),
    ...(all(["Spine","Chest"])?["Extreme twist"]:[])];
}

// Aim from proximal to distal in the character's rest frame. Bone rolls can
// differ even between mirrored limbs, so convert each swing through its parent.
function applyPreset(T,joints,name) {
  const joint=k=>joints.get(k);
  const point=k=>joint(k).getWorldPosition(new T.Vector3());
  const world=b=>b.getWorldQuaternion(new T.Quaternion());
  const up=new T.Vector3(0,1,0);
  const left=point("LeftUpperArm").sub(point("RightUpperArm")).setY(0).normalize();
  const front=left.clone().cross(up);
  function orient(b,q) {
    b.quaternion.copy(world(b.parent).invert().multiply(q));
  }
  function swing(k,q) {
    const b=joint(k);
    orient(b,q.multiply(world(b)));
  }
  for (const side of sides) {
    const out=left.clone().multiplyScalar(side==="Left"?1:-1);
    const aim=(a,b,x,y,z)=>{
      const from=point(side+b).sub(point(side+a)).normalize();
      const to=out.clone().multiplyScalar(x).addScaledVector(up,y).addScaledVector(front,z).normalize();
      swing(side+a,new T.Quaternion().setFromUnitVectors(from,to));
    };
    if (name==="Sit" || name==="Crouch") {
      const foot=joint(side+"Foot"),q=world(foot);
      aim("UpperLeg","LowerLeg",.12,name==="Sit"?0:-.45,1);
      aim("LowerLeg","Foot",0,-1,name==="Sit"?0:-.55);
      orient(foot,q);
    }
    const direction={
      T:[1,0,0],A:[1,-1,0],"Reach up":[.52,1,.08],
      Crouch:[.32,0,1],Sit:[.24,-.95,.55],"Extreme twist":[1,0,0]
    }[name];
    aim("UpperArm","LowerArm",...direction);
    aim("LowerArm","Hand",...direction);
  }
  if (name==="Extreme twist") {
    for (const k of ["Spine","Chest"]) swing(k,new T.Quaternion().setFromAxisAngle(up,Math.PI/4));
  }
}

// Hold each target for inspection, then ease into the next (including wraparound).
export function stressStep(ms,count) {
  const from=Math.floor(ms/1500)%count;
  const t=Math.max(0,(ms%1500-600)/900);
  return {from,to:(from+1)%count,mix:t*t*(3-2*t)};
}

// Rank by added length so a tiny seam with a large ratio doesn't hide a long strip.
export function stretchedEdges(index,base,posed) {
  const seen=new Set(),edges=[];
  for (let i=0;i<(index?.count??base.length);i+=3) {
    for (let j=0;j<3;j++) {
      const u=i+j,v=i+(j+1)%3;
      const a=index?index.getX(u):u,b=index?index.getX(v):v;
      const key=Math.min(a,b)*base.length+Math.max(a,b);
      if (seen.has(key)) continue;
      seen.add(key);
      const before=base[a].distanceTo(base[b]),after=posed[a].distanceTo(posed[b]);
      if (after-before>=.001 && after>=2*before)
        edges.push({a,b,face:i/3,before,after,gain:after-before});
    }
  }
  return edges.sort((a,b)=>b.gain-a.gain);
}

export function testPose(T,{model,associations,draw,signal,camera,canvas,controls,scene},root,mode) {
  const bones=new Map();
  model.traverse(b=>{
    const node=associations.get(b)?.nodes;
    if (b.isBone && node!=null) bones.set(node,b);
  });
  const box=document.createElement("details");
  box.className="cs-pose";
  box.hidden=true;
  box.innerHTML=`<summary>Test pose</summary>
    <select data-local aria-label="Pose joint"></select>
    <div class="cs-presets"></div>
    <button data-local class="cs-loop">Stress loop</button> <small></small>
    <small>Local rotation from rest · Preview only</small>
    <button data-local class="cs-reset">Reset pose</button>
    <button data-local class="cs-check">Check stretch</button>
    <small class="cs-edges" style="white-space:pre-line;overflow-wrap:anywhere"></small><small></small>`;
  const strand=root.querySelector(".cs-strand");
  if (strand) {
    strand.name=box.name="cs-rig-tools";
    strand.before(box);
  } else root.querySelector(".cs-heat")?.after(box);
  const pick=box.querySelector("select"),reset=box.querySelector(".cs-reset"),hint=box.lastChild;
  const loop=box.querySelector(".cs-loop"),phase=loop.nextElementSibling;
  const rest=new Map(),joints=new Map(),presets=box.querySelector(".cs-presets");
  let hipRest;
  let bone,gizmo;
  const report=box.querySelector(".cs-edges");
  let lines;
  function clearReport() {
    report.replaceChildren();
    if (!lines) return;
    lines.removeFromParent();
    lines.geometry.dispose();
    lines.material.dispose();
    lines=undefined;
  }
  box.querySelector(".cs-check").onclick=()=>{
    stopLoop();
    clearReport();
    const skins=[];
    model.traverse(m=>{ if (m.isSkinnedMesh) skins.push(m); });
    function sample() {
      model.updateMatrixWorld(true);
      return skins.map(m=>Array.from({length:m.geometry.attributes.position.count},
        (_,i)=>m.getVertexPosition(i,new T.Vector3()).applyMatrix4(m.matrixWorld)));
    }
    const posed=sample(),angles=Array.from(rest.keys(),b=>[b,b.quaternion.clone()]);
    const hips=joints.get("Hips"),pos=hips?.position.clone();
    let base;
    try { restore(); base=sample(); }
    finally {
      for (const [b,q] of angles) b.quaternion.copy(q);
      if (hips) hips.position.copy(pos);
      model.updateMatrixWorld(true);
    }
    const edges=skins.flatMap((m,k)=>stretchedEdges(m.geometry.index,base[k],posed[k])
      .map(e=>({...e,k}))).sort((a,b)=>b.gain-a.gain);
    report.textContent=edges.length+" edges at least doubled (+1 mm or more).";
    if (edges.length) {
      const top=edges.slice(0,12);
      const detail=document.createElement("span"),next=document.createElement("button");
      let cursor=0;
      function inspect() {
        const {a,b,face,before,after,k}=top[cursor];
        const m=skins[k],{skinIndex,skinWeight}=m.geometry.attributes;
        function weights(i) {
          const list=[];
          for (let j=0;j<4;j++) {
            const w=skinWeight.getComponent(i,j);
            if (w>0) list.push(m.skeleton.bones[skinIndex.getComponent(i,j)].name+" "+(w*100).toFixed(1)+"%");
          }
          return "\nv"+i+" · "+list.join(", ");
        }
        detail.textContent="\n"+(cursor+1)+"/"+top.length+" · "+(m.name||"Mesh "+k)+" · face "+face+
          "\n"+(before*1000).toFixed(1)+" → "+(after*1000).toFixed(1)+" mm"+weights(a)+weights(b);
        lines.geometry.setFromPoints([posed[k][a],posed[k][b]]);
        lines.geometry.computeBoundingSphere();
        draw();
      }
      lines=new T.Line(new T.BufferGeometry(),new T.LineBasicMaterial({color:0xff205a,depthTest:false}));
      lines.renderOrder=100;
      scene.add(lines);
      next.textContent="Next edge";
      next.onclick=()=>{ cursor=(cursor+1)%top.length; inspect(); };
      report.append(detail," ",next);
      next.hidden=top.length===1;
      inspect();
    }
    draw();
  };
  const fields=[..."XYZ"].map(axis=>{
    const label=document.createElement("label");
    label.innerHTML=axis+'<input data-local aria-label="Rotate '+axis+'" type="range" min="-180" max="180" step="0.1" value="0"><output>0°</output>';
    reset.before(label);
    const field=label.querySelector("input");
    field.oninput=()=>{
      clearReport();
      stopLoop();
      const angles=fields.map(f=>T.MathUtils.degToRad(f.valueAsNumber));
      bone.quaternion.copy(rest.get(bone)).multiply(new T.Quaternion().setFromEuler(new T.Euler(...angles)));
      field.nextSibling.value=field.value+"°";
      draw();
    };
    return field;
  });
  function sync() {
    if (report.firstChild) clearReport();
    const delta=rest.get(bone).clone().invert().multiply(bone.quaternion);
    const angles=new T.Euler().setFromQuaternion(delta).toArray();
    fields.forEach((field,i)=>{
      field.value=T.MathUtils.radToDeg(angles[i]);
      field.nextSibling.value=field.value+"°";
    });
    draw();
  }
  function restore() {
    for (const [b,q] of rest) b.quaternion.copy(q);
    if (hipRest) joints.get("Hips").position.copy(hipRest);
  }
  function preset(name) {
    restore();
    for (const b of joints.values()) if (!rest.has(b)) rest.set(b,b.quaternion.clone());
    const bend=name==="Crouch" || name==="Sit";
    const pos=b=>b.getWorldPosition(new T.Vector3());
    const ankleHeight=()=>Math.min(...sides.map(s=>pos(joints.get(s+"Foot")).y));
    const floor=bend && ankleHeight();
    applyPreset(T,joints,name);
    if (bend) {
      const hips=joints.get("Hips");
      hipRest??=hips.position.clone();
      const target=pos(hips);
      target.y+=floor-ankleHeight();
      hips.position.copy(hips.parent.worldToLocal(target));
    }
  }
  let frame;
  function stopLoop() {
    if (frame!==undefined) cancelAnimationFrame(frame);
    frame=undefined;
    loop.textContent="Stress loop";
    phase.textContent="";
  }
  loop.onclick=()=>{
    if (frame!==undefined) return stopLoop();
    const names=posePresets(joints);
    const hips=joints.get("Hips");
    const snapshot=name=>({name,angles:Array.from(rest.keys(),b=>b.quaternion.clone()),pos:hips?.position.clone()});
    const poses=[];
    if (names.length) {
      for (const name of names) {
        preset(name);
        poses.push(snapshot(name));
      }
    } else {
      if (![...rest].some(([b,q])=>q.angleTo(b.quaternion)>1e-5)) {
        phase.textContent="Rotate a joint first.";
        return;
      }
      poses.push(snapshot("Manual pose"));
    }
    restore();
    poses.unshift(snapshot("Rest"));
    loop.textContent="Stop loop";
    const start=performance.now();
    function tick(now) {
      const {from,to,mix}=stressStep(Math.max(0,now-start),poses.length);
      const a=poses[from],b=poses[to];
      let i=0;
      for (const joint of rest.keys()) {
        joint.quaternion.slerpQuaternions(a.angles[i],b.angles[i],mix);
        i++;
      }
      if (hipRest) hips.position.lerpVectors(a.pos,b.pos,mix);
      const label=mix ? a.name+" → "+b.name : a.name;
      if (phase.textContent!==label) phase.textContent=label;
      sync();
      frame=requestAnimationFrame(tick);
    }
    tick(start);
  };
  reset.onclick=()=>{ stopLoop(); restore(); sync(); };
  pick.onchange=()=>{
    stopLoop();
    bone=bones.get(Number(pick.value));
    if (!rest.has(bone)) rest.set(bone,bone.quaternion.clone());
    gizmo?.attach(bone);
    sync();
  };
  function close() {
    clearReport();
    stopLoop();
    box.open=false;
    if (!bone) return;
    if (gizmo) {
      gizmo.dispose();
      gizmo=undefined;
    }
    restore();
    hipRest=undefined;
    rest.clear();
    bone=undefined;
    mode(false);
    draw();
  }
  box.ontoggle=async()=>{
    if (!box.open || signal.aborted) return close();
    mode(true);
    pick.onchange();
    if (!bone || gizmo) return;
    try {
      gizmo=wireRotateGizmo({THREE:T,camera,dom:canvas,target:bone,draw,enabled:()=>box.open && !!bone,
        onChange:()=>{ stopLoop(); sync(); },onCommit:sync,onCancel:sync});
      gizmo.space="local";
      hint.textContent="Drag a ring, press R (then X/Y/Z), or adjust the sliders.";
      draw();
    } catch { hint.textContent="Gizmo unavailable. Use the sliders."; }
  };
  signal.addEventListener("abort",close,{once:true});
  return {close,update(slots) {
    close();
    pick.replaceChildren();
    joints.clear();
    for (const {node,slot} of poseJoints(slots,bones)) {
      joints.set(slot,bones.get(node));
      pick.add(new Option(slot+" · "+bones.get(node).name,String(node)));
    }
    presets.replaceChildren();
    for (const name of posePresets(joints)) {
      const button=document.createElement("button");
      button.textContent=name;
      button.onclick=()=>{ stopLoop(); preset(name); sync(); };
      presets.append(button);
    }
    box.hidden=!pick.length;
  }};
}
