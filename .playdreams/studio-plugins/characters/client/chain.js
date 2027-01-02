import { workerFailure } from "./jobs.js";
import * as T from "three";
import { restChoices,parentChoices } from "./rig.js";
import { pickClip } from "./clips.js";
import { centreline,strandInterior } from "./centreline.js";

export function chainEditor({root,api,params,bar,review,showBone,edits,signal,mesh,scene,camera,canvas,draw,controls}) {
  if (!mesh.isSkinnedMesh || !mesh.geometry.index) return;
  const box=document.createElement("details");
  box.className="cs-strand";
  box.innerHTML=`<summary>Edit bones and weights</summary>
    <fieldset disabled><label>Saved strand<select data-action="char_job"></select></label>
    <label>Attach to<select data-action="char_job"></select></label><label>Fit from<select data-action="char_job"></select></label>
    <label>Bones<select data-action="char_job"><option>3</option><option selected>4</option><option>5</option></select></label>
    <label>Bone prefix<input data-action="char_job" value="Strand" maxlength="61" pattern="[A-Za-z_][A-Za-z0-9_]*" required></label>
    <button data-action="char_job">Fit strand</button>
    <div hidden><label>Rest point<select data-action="char_job"></select></label>
    <small>XYZ in metres / Drag the axes or type</small>
    <section style="display:flex;gap:3px"></section>
    <label><input data-action="char_job" type="checkbox" style="display:inline;width:auto"> Transfer selected weights</label>
    <small>Vertices on the selection boundary keep their weights.</small>
    </div><button data-action="char_job" hidden>Create draft ($0)</button></fieldset><small role="status"></small>`;
  root.append(box);
  const [pick,parent,base,count,joint]=box.querySelectorAll("select");
  const [prefix,transfer]=box.querySelectorAll("input");
  const [fit,save]=box.querySelectorAll("button");
  const fields=box.querySelector("fieldset"),status=box.querySelector("[role=status]"),panel=box.querySelector("div");
  fields.insertAdjacentHTML("afterbegin",`<label>Operation<select data-action="char_job">
    <option value="chain">Add a bone chain</option><option value="add">Add one bone</option>
    <option value="rename">Rename bone</option><option value="reparent">Reparent bone</option>
    <option value="rest">Adjust rest pose</option>
    <option value="remove">Remove unused leaf</option>
    <option value="paint">Paint weights</option><option value="smooth">Smooth weights</option>
    <option value="normalize">Normalise weights</option>
    <option value="retarget">Retarget Nod-v1 (CC0)</option>
    </select></label>`);
  const mode=fields.querySelector("select");
  parent.parentElement.insertAdjacentHTML("afterend",'<label hidden>New parent<select data-action="char_job" required></select></label>');
  const destination=parent.parentElement.nextElementSibling.querySelector("select");
  parent.parentElement.insertAdjacentHTML("afterend",'<label hidden>Strength (%) <input data-action="char_job" type="number" min="0.1" max="100" step="0.1" value="50" required></label>');
  const strength=parent.parentElement.nextElementSibling.querySelector("input");
  const isWeight=()=>["paint","smooth","normalize"].includes(mode.value);
  const bones=mesh.skeleton.bones;
  for (const menu of [parent,base]) {
    bones.forEach((bone,i)=>menu.add(new Option(bone.name,String(i))));
    menu.selectedIndex=Math.max(0,bones.findIndex(b=>b.name==="Head"));
  }
  const editable=new Set(restChoices(bones));
  const coords=[..."XYZ"].map(axis=>{
    const input=document.createElement("input");
    input.setAttribute("aria-label","Rest "+axis);
    input.type="number";
    input.step=".001";
    input.onchange=()=>{
      if (Number.isFinite(input.valueAsNumber)) {
        handles[+joint.value].position[axis.toLowerCase()]=input.valueAsNumber;
        edited(true);
      }
      refresh();
    };
    box.querySelector("section").append(input);
    return input;
  });
  let version=0,handles=[],group,gizmo,line,meta,digest,hint,busy=false;
  const post=(route,body,binary=false)=>api("plugin/characters/"+route,{method:"POST",body,generation:meta.generation,binary});
  const request=body=>post("requests?"+params,body);
  const fitName=()=>mode.value==="rest"?"Show endpoints":mode.value==="chain"?"Fit strand":"Place bone";
  // Moved endpoints lock the fields that would reset them.
  function edited(on) {
    edits.set("bones","Bone endpoints",on);
    for (const field of [mode,pick,base,count]) field.disabled=on;
    parent.disabled=on && mode.value!=="chain";
    fit.textContent=on?"Discard edits and fit again":fitName();
  }
  function reset() {
    version++;
    edited(false);
    panel.hidden=save.hidden=true;
    if (gizmo) {
      scene.remove(gizmo.getHelper());
      gizmo.detach();
      gizmo.dispose();
      controls.enabled=true;
      gizmo=null;
    }
    if (group) {
      scene.remove(group);
      for (const obj of group.children) { obj.geometry.dispose(); obj.material.dispose(); }
      group=null;
      handles=[];
      draw();
    }
  }
  signal.addEventListener("abort",reset,{once:true});
  function refresh() {
    const active=handles[+joint.value];
    for (const h of handles) h.material.color.set(h===active?0xff7452:0xffdf67);
    coords.forEach((input,i)=>input.value=active.position.getComponent(i).toFixed(5));
    line.geometry.setFromPoints(handles.map(h=>h.position));
    line.geometry.computeBoundingSphere();
    draw();
  }
  joint.onchange=()=>{ gizmo?.attach(handles[+joint.value]); refresh(); };
  function invalidate() { reset(); status.textContent="Fit again to update the chain."; }
  pick.onchange=()=>isWeight()?configure():invalidate();
  base.onchange=count.onchange=invalidate;
  async function prepareWeights(op) {
    const serial=version;
    save.disabled=true;
    digest=null;
    showBone(bones[+parent.value].name);
    status.textContent="Save a selection in Parts first.";
    if (!pick.value) return;
    status.textContent="Checking selection...";
    try {
      const item=await request({op:"show",selection:pick.value});
      if (serial!==version) return;
      if (item.state!=="open") throw Error();
      const {attributes,index}=mesh.geometry;
      const n=strandInterior(attributes.position.array,index.array,item.faces).size;
      digest=item.digest;
      save.disabled=!n || !meta.jobsEnabled || !meta.rigEnabled;
      const action=op==="paint"?"Blend towards full influence of the target bone.":
        op==="smooth"?"Average neighbouring weights once.":"Rescale each vertex’s weights to 100%.";
      status.textContent=n?n.toLocaleString("en-US")+" vertices / "+action+" Shared boundaries stay fixed."+
        (save.disabled?" Rig jobs disabled.":""):"All vertices are pinned. Select a larger area.";
    } catch { if (serial===version) status.textContent="Selection unavailable. Reopen the editor to refresh."; }
  }
  function configure() {
    reset();
    const op=mode.value,chain=op==="chain",add=op==="add",rest=op==="rest";
    for (const option of parent.options) option.disabled=rest && !editable.has(bones[+option.value]);
    if (rest && !editable.has(bones[+parent.value])) parent.selectedIndex=bones.findIndex(b=>editable.has(b));
    if (!rest && parent.selectedIndex<0) parent.selectedIndex=0;
    for(const field of [pick,base,count,transfer]) field.parentElement.hidden=!chain;
    transfer.parentElement.nextElementSibling.hidden=!chain;
    pick.parentElement.hidden=!chain && !isWeight();
    pick.parentElement.firstChild.data=chain?"Saved strand":"Saved selection";
    strength.parentElement.hidden=op!=="paint";
    parent.parentElement.hidden=op==="retarget";
    prefix.parentElement.hidden=op==="retarget" || isWeight() || rest || op==="remove" || op==="reparent";
    destination.parentElement.hidden=op!=="reparent";
    prefix.parentElement.firstChild.data=chain?"Bone prefix":"New name";
    parent.parentElement.firstChild.data=chain || add?"Attach to":"Existing bone";
    prefix.maxLength=chain?61:63;
    prefix.value=chain?"Strand":add?"Anchor":"";
    fit.hidden=!chain && !add && !rest;
    fit.disabled=rest?!editable.size:chain && !pick.value;
    fit.textContent=fitName();
    save.hidden=!fit.hidden;
    save.disabled=!meta.jobsEnabled || !meta.rigEnabled;
    if (isWeight()) {
      parent.parentElement.firstChild.data=op==="paint"?"Target bone":"Review bone";
      prepareWeights(op);
      return;
    }
    if (op==="reparent") {
      const bone=bones[+parent.value],choices=parentChoices(bones,bone);
      destination.replaceChildren(new Option("Choose a parent",""));
      for (const choice of choices) destination.add(new Option(choice.name,choice.name));
      destination.disabled=!choices.length;
      destination.onchange=()=>{ save.disabled=!destination.value || !meta.jobsEnabled || !meta.rigEnabled; };
      destination.onchange();
      status.textContent=!choices.length?"No other valid parent for this joint.":
        "Current parent: "+bone.parent.name+". "+(meta.jobsEnabled && meta.rigEnabled?
          "Drafts fail if sampled poses change beyond tolerance.":"Rig jobs disabled.");
      return;
    }
    status.textContent=({
      chain:pick.value?"Choose the joint nearest the strand root for Fit from.":"Save a selection in Parts first.",
      rest:editable.size?"Show endpoints resets your changes.":"No editable joints.",
      add:"Starts at the parent joint. Adjust both ends before saving.",
      retarget:"Uses the last saved humanoid Head mapping. Save rig map first. Adds a one-second CC0-1.0 clip.",
      rename:"Review any sockets and maps that use the old name.",
      remove:"Only editable without animation or joint slot references can be removed."
    })[op]+(save.disabled?" / Rig jobs disabled":"");
  }
  mode.onchange=configure;
  parent.onchange=()=>{
    if(isWeight()) showBone(bones[+parent.value].name);
    if(mode.value==="reparent" || mode.value==="rest") configure();
    if(mode.value==="add") { reset(); status.textContent="Place the bone on its new parent."; }
  };
  box.ontoggle=async()=>{
    reset();
    if (!box.open || busy || signal.aborted) return;
    const serial=version;
    fields.disabled=true;
    status.textContent="Loading saved selections...";
    try {
      meta=await api("plugin/characters/regions?"+params);
      const {selections}=await request({op:"list"}).catch(()=>({selections:[]}));
      if (serial!==version) return;
      pick.replaceChildren();
      for (const row of selections) if (row.state==="open")
        pick.add(new Option(row.element+" / "+row.id.slice(4,12),row.id));
      fields.disabled=false;
      configure();
    } catch { if (serial===version) status.textContent="Could not load selections."; }
  };
  // Endpoints are placed at rest, so going to Rest pose keeps them.
  bar.addEventListener("change",e=>{
    const select=e.target,index=select.selectedIndex;
    if (select!==bar.querySelector("select") || index<=0 || !box.open) return;
    const shut=()=>{ box.open=false; reset(); };
    if (!edits.has("bones")) return shut();
    pickClip(select,0);
    edits.leave(()=>{ shut(); pickClip(select,index); },"play "+select.options[index].text,["bones"]);
  },{signal});
  // Test pose shares one open slot with this editor, so opening it closes this one.
  root.addEventListener("click",e=>{
    const summary=e.target.closest("summary"),target=summary?.parentElement;
    if (!edits.has("bones") || (target!==box && !(box.name && target?.name===box.name))) return;
    e.preventDefault();
    edits.leave(()=>{ target.open=!target.open; },target===box?"close the editor":"open "+summary.textContent,["bones"]);
  },{signal});
  fit.onclick=async()=>{
    reset();
    const serial=version;
    status.textContent="Fitting...";
    try {
      const rest=mode.value==="rest",single=rest || mode.value==="add";
      const item=single?null:await request({op:"show",selection:pick.value});
      if (serial!==version || !box.open) return;
      if (!single && item.state!=="open") throw Error();
      const clip=bar.querySelector("select");
      if (clip) pickClip(clip,0);
      mesh.updateWorldMatrix(true,false);
      let points,indices,summary;
      if (single) {
        const bind=mesh.skeleton.boneInverses[+parent.value].clone().invert();
        const head=new T.Vector3().setFromMatrixPosition(bind);
        const axis=new T.Vector3(0,1,0);
        if (rest) axis.transformDirection(bind);
        points=[head.toArray(),head.addScaledVector(axis,.08).toArray()];
        summary=rest?"Head sets pivot. Tail aims local +Y. Preview starts at 8 cm."+(bones[+parent.value].children.length?" The draft compensates child joints to preserve their poses.":""):"Unweighted bone / Keep endpoints over 1 mm apart";
      } else {
        const {index,attributes}=mesh.geometry,ids=new Set();
        indices=[];
        for (const face of item.faces) for (let i=0;i<3;i++) {
          const v=index.getX(face*3+i);
          ids.add(v);
          indices.push(v);
        }
        const movable=strandInterior(attributes.position.array,index.array,item.faces).size;
        transfer.disabled=!movable;
        if (!movable) transfer.checked=false;
        digest=item.digest;
        hint=new T.Vector3().setFromMatrixPosition(mesh.skeleton.boneInverses[+base.value].clone().invert()).toArray();
        points=centreline([...ids].map(i=>new T.Vector3().fromBufferAttribute(attributes.position,i).toArray()),hint,+count.value);
        summary=item.faces.length+" faces / "+ids.size+" vertices / "+(ids.size-movable)+" pinned";
      }
      group=new T.Group();
      group.matrixAutoUpdate=false;
      group.matrix.copy(mesh.matrixWorld);
      scene.add(group);
      if (indices) {
        const overlay=mesh.geometry.clone();
        overlay.setIndex(indices);
        const mask=new T.Mesh(overlay,new T.MeshBasicMaterial({color:0x19efd6,transparent:true,opacity:.55,
          polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2,depthWrite:false}));
        group.add(mask);
      }
      line=new T.Line(new T.BufferGeometry(),new T.LineBasicMaterial({color:0xffdf67,depthTest:false,transparent:true}));
      line.renderOrder=15;
      group.add(line);
      joint.replaceChildren();
      handles=points.map((p,i)=>{
        joint.add(new Option(rest?(i?"Tail":"Head"):i===0?"Root":i===points.length-1?"Tip":"Joint "+(i+1),String(i)));
        const h=new T.Mesh(new T.SphereGeometry(.005),new T.MeshBasicMaterial({depthTest:false,transparent:true}));
        h.renderOrder=16;
        h.position.fromArray(p);
        group.add(h);
        return h;
      });
      const center=new T.Box3().setFromPoints(handles.map(h=>h.getWorldPosition(new T.Vector3())));
      center.getCenter(controls.target);
      camera.position.copy(controls.target).addScaledVector(new T.Vector3(-.45,.1,1).normalize(),
        Math.max(.35,center.getSize(new T.Vector3()).length()*4.7));
      controls.update();
      panel.hidden=save.hidden=false;
      joint.onchange();
      save.disabled=!meta.jobsEnabled || !meta.rigEnabled;
      status.textContent=summary+(save.disabled?" / Rig jobs disabled":"");
      try {
        const {TransformControls}=await import("three/addons/controls/TransformControls.js");
        if (serial!==version) return;
        gizmo=new TransformControls(camera,canvas);
        gizmo.setSize(.45);
        scene.add(gizmo.getHelper());
        gizmo.addEventListener("dragging-changed",e=>controls.enabled=!e.value);
        gizmo.addEventListener("objectChange",()=>{ edited(true); refresh(); });
        gizmo.addEventListener("change",draw);
        joint.onchange();
      } catch { status.textContent+=" / Gizmo unavailable. Use XYZ."; }
    } catch {
      if (serial===version) { reset(); status.textContent="Fit failed. Try a continuous strand and a closer root."; }
    }
  };
  const storageKey="cs-rig/"+params.get("id")+"/"+params.get("sha");
  const pendingKey=storageKey+"/pending";
  function forget(id) {
    try { if (sessionStorage.getItem(pendingKey)===id) sessionStorage.removeItem(pendingKey); } catch {}
  }
  async function waitForRig(job) {
    const key={id:job.id};
    while (["running","registering"].includes(job.state)) {
      await new Promise(resolve=>setTimeout(resolve,800));
      if (signal.aborted) return;
      job=await post("job-status",key);
    }
    if (signal.aborted) return;
    if (job.id!==key.id || job.action!=="edit_rig" || job.char!==params.get("id") ||
        job.baseRev!==params.get("rev") || job.params.model!==params.get("sha")) throw Error();
    return job;
  }
  async function open(key,expected,own) {
    const {character,lineage,rig,stats}=await post("job-review",key);
    if (!rig || character!==params.get("id") || lineage.parent!==params.get("rev") ||
        lineage.inputs.glb!=="sha256:"+params.get("sha") || lineage.job!==key.id ||
        (expected && lineage.revision!==expected)) throw Error();
    const bytes=await post("job-model",key,true);
    if (lineage.outputs.glb!=="sha256:"+new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)).toHex()) throw Error();
    if (signal.aborted) return;
    forget(key.id);
    try { localStorage.setItem(storageKey,key.id); } catch {}
    if (own) edited(false); // these endpoints are in the draft
    review({reviewBone:isWeight()?bones[+parent.value].name:undefined,bytes,lineage,rig,stats,
      saveSpring:settings=>post("job-spring",{...key,settings}),preview:()=>post("job-preview",key)});
  }
  let last;
  try { last=localStorage.getItem(storageKey); } catch {}
  if (last) {
    const reopen=document.createElement("button");
    reopen.textContent="Reopen rig draft";
    box.before(reopen);
    reopen.onclick=async()=>{
      reopen.disabled=true;
      try {
        meta=await api("plugin/characters/regions?"+params);
        await open({id:last});
      } catch { reopen.textContent="Draft unavailable / Retry"; }
      finally { reopen.disabled=false; }
    };
  }
  let pending, resume;
  try { pending=sessionStorage.getItem(pendingKey); } catch {}
  if (pending) {
    resume=document.createElement("button");
    box.before(resume);
    const check=async()=>{
      resume.disabled=true;
      resume.textContent="Checking rig job...";
      try {
        meta=await api("plugin/characters/regions?"+params);
        const key={id:pending};
        const job=await waitForRig(await post("job-status",key));
        if (!job) return;
        if (job.id!==pending) throw Error();
        if (job.state!=="done") {
          forget(pending);
          resume.textContent=workerFailure(job.reason) ?? "Rig job "+job.state;
          return;
        }
        resume.textContent="Review recovered rig draft";
        resume.onclick=async()=>{
          resume.disabled=true;
          try { await open(key,job.revision); }
          catch { resume.textContent="Retry rig review"; }
          resume.disabled=false;
        };
      } catch { resume.textContent="Retry rig status"; resume.onclick=check; }
      resume.disabled=false;
    };
    check();
  }
  // Other unsaved edits kept this page open. The same draft stays one click away.
  function offer(key,revision) {
    status.textContent="Rig draft ready.";
    resume=document.createElement("button");
    resume.textContent="Review rig draft";
    box.before(resume);
    resume.onclick=async()=>{
      resume.disabled=true;
      try { await open(key,revision); }
      catch { status.textContent="Draft unavailable. Try again."; }
      resume.disabled=false;
    };
  }
  save.onclick=async()=>{
    const op=mode.value,from=bones[+parent.value].name,name=prefix.value;
    if (busy || save.disabled || (!prefix.parentElement.hidden && !prefix.reportValidity())) return;
    if ((op==="add" || op==="rename") && bones.some(b=>b.name===name)) {
      status.textContent="Choose a unique bone name.";
      return;
    }
    const points=handles.map(h=>h.position.toArray());
    if (op==="paint" && !strength.reportValidity()) return;
    const region={op,selection:pick.value,digest};
    const edit=op==="retarget"?{op,clip:"Nod-v1",license:"CC0-1.0"}:op==="paint"?{...region,bone:from,strength:strength.valueAsNumber/100}:
      isWeight()?region:op==="remove"?{op,from}:op==="rename"?{op,from,to:name}:
      op==="reparent"?{op,from,parent:destination.value}:
      op==="rest"?{op,from,points}:
      op==="add"?{op,parent:from,name,points}:
      {op,prefix:name,parent:from,count:+count.value,selection:pick.value,digest,base:hint,points,reweight:transfer.checked};
    const {model,uvHash,sha256:mask}=meta,id=params.get("id"),rev=params.get("rev");
    busy=fields.disabled=true;
    if (gizmo) gizmo.enabled=false;
    status.textContent="Checking clips in Blender...";
    try {
      if(op==="retarget") {
        const report=await api("plugin/characters/validate?"+new URLSearchParams({id,rev}));
        edit.mapSha=report.mapSha;
        edit.node=report.humanoid.find(b=>b.slot==="Head")?.node;
        if(!edit.mapSha || report.quadruped || edit.node==null) {
          status.textContent="Assign Head and save the humanoid rig map first.";
          return;
        }
      }
      const started=await post("job-rig",{id,rev,model,mask,uvHash,edit});
      resume?.remove();
      const key={id:started.id};
      try { sessionStorage.setItem(pendingKey,key.id); } catch {}
      const job=await waitForRig(started);
      if (!job) return;
      if (job.state!=="done") {
        forget(key.id);
        const message=workerFailure(job.reason);
        if (!message) throw Error();
        status.textContent=message;
        return;
      }
      await open(key,job.revision,true);
      if (!signal.aborted) offer(key,job.revision);
    } catch { status.textContent=isWeight()?"Weight edit failed. Check the selection and job status.":
      op==="remove"?"Removal failed. Check for children, animation and joint references.":
      op==="rest"?"Rest edit failed. Keep endpoints over 1 mm apart and try a smaller pivot shift.":
      op==="reparent"?"Move failed. Check the job status and try a parent with similar motion.":
      "Draft unavailable. Check bone names, rest points and job status."; }
    finally { busy=fields.disabled=false; if (gizmo) gizmo.enabled=true; }
  };
}
