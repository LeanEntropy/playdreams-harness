// Numeric fields use the parent bone frame. Move uses TransformControls along the node's local axes;
// Rotate (or R, then X/Y/Z) uses the Blender-style rotate gizmo. Both only edit the anchor: Save posts it.
import { eulerDegToQuat, socketDraftBody, wireRotateGizmo } from "./rotate-wiring.js";

export function socketEditor({THREE,camera,canvas,controls,scene,anchor,signal,draw,pause},panel,toggle,set,api,params) {
  const details=document.createElement("details");
  panel.append(details);
  details.innerHTML=`<summary>Edit hand socket</summary><fieldset>
    <select data-local aria-label="Socket tool"><option value="translate">Move</option><option value="rotate">Rotate</option></select>
    <label><input data-local type="checkbox"> Snap 1 cm / 5&deg;</label>
    <small>Position (m)</small><div></div><small>Rotation (&deg; XYZ)</small><div></div>
    <button data-local>Reset</button> <button data-action="char_draft">Save socket</button>
    <small role="status"></small><small class="fallback"></small></fieldset>`;
  const form=details.querySelector("fieldset"), mode=form.querySelector("select"), snap=form.querySelector("input");
  const [reset,save]=form.querySelectorAll("button"), status=form.querySelector("[role=status]");
  const radians=Math.PI/180;
  let base=set.sockets[0], previous=set.socketSetSha, gizmo, rotator, loading=false;
  const fields=[];
  for (const [i,row] of [...form.querySelectorAll("div")].entries()) {
    for (const axis of "XYZ") {
      const label=document.createElement("label"), field=document.createElement("input");
      label.textContent=axis;
      field.type="number";
      field.required=true;
      field.step=i?"1":"0.001";
      field.setAttribute("aria-label",(i?"Rotation ":"Position ")+axis);
      field.oninput=()=>{
        if (fields.some(f=>!Number.isFinite(f.valueAsNumber))) {
          panel.dispatchEvent(new CustomEvent("offset",{detail:{dirty:true,previous}}));
          save.disabled=true;
          status.textContent="Enter all six values.";
          return;
        }
        const values=fields.map(f=>f.valueAsNumber);
        if (i) anchor.quaternion.fromArray(eulerDegToQuat(values.slice(3)));
        else anchor.position.fromArray(values);
        refresh(false);
      };
      fields.push(field);
      label.append(field);
      row.append(label);
    }
  }
  function refresh(sync=true) {
    if (sync) {
      const angles=anchor.rotation.toArray().slice(0,3).map(v=>v/radians);
      [...anchor.position.toArray(),...angles].forEach((v,i)=>fields[i].value=Number(v.toFixed(6)));
    }
    const far=anchor.position.length()>1;
    const dirty=!anchor.position.equals(anchor.position.clone().fromArray(base.pos)) ||
      !anchor.quaternion.equals(anchor.quaternion.clone().fromArray(base.quat));
    panel.dispatchEvent(new CustomEvent("offset",{detail:{dirty,previous}}));
    save.disabled=!set.generation || far || !dirty;
    status.textContent=far?"Keep within 1 m of the joint.":!set.generation?"Read only":
      dirty?"Unsaved offset":"Saved / "+previous.slice(7,15);
    draw();
  }
  reset.onclick=()=>{
    anchor.position.fromArray(base.pos);
    anchor.quaternion.fromArray(base.quat);
    refresh();
  };
  save.onclick=async()=>{
    form.disabled=true;
    configure();
    status.textContent="Saving...";
    try {
      const result=await api("plugin/characters/sockets?"+params,{method:"POST",generation:set.generation,
        body:socketDraftBody(previous,anchor)});
      if (!result?.socketSetSha) throw Error();
      previous=result.socketSetSha;
      base=result.sockets[0];
      refresh();
    } catch {
      status.textContent="Could not save. Reload to check the latest draft.";
    } finally {
      form.disabled=false;
      configure();
    }
  };
  function configure() {
    if (!gizmo) return;
    const on=details.open && !form.disabled && !signal.aborted, rotate=mode.value==="rotate";
    gizmo.setMode("translate");
    gizmo.setTranslationSnap(snap.checked ? .01 : null);
    gizmo.enabled=on && !rotate;
    if (on && !rotate) { if (gizmo.object!==anchor) gizmo.attach(anchor); } else gizmo.detach();
    if (rotator) {
      rotator.snapDeg=snap.checked ? 5 : 0;
      if (on && rotate) { if (!rotator.attached) rotator.attach(anchor); } else rotator.detach();
    }
    controls.enabled=true;
    draw();
  }
  mode.onchange=snap.onchange=configure;
  details.ontoggle=async()=>{
    if (signal.aborted) return;
    if (!details.open) return configure();
    pause();
    if (!toggle.checked) toggle.click();
    if (!gizmo && !loading) {
      loading=true;
      try {
        const {TransformControls}=await import("three/addons/controls/TransformControls.js");
        if (signal.aborted) return;
        gizmo=new TransformControls(camera,canvas);
        gizmo.setSize(.55);
        gizmo.setSpace("local");
        scene.add(gizmo.getHelper());
        gizmo.addEventListener("change",draw);
        gizmo.addEventListener("objectChange",()=>refresh());
        gizmo.addEventListener("dragging-changed",e=>{ controls.enabled=!e.value; if (e.value) pause(); });
        rotator=wireRotateGizmo({THREE,camera,dom:canvas,draw,enabled:()=>details.open && !form.disabled,
          beforeBegin:()=>{ pause(); if (mode.value!=="rotate") { mode.value="rotate"; configure(); } },
          onChange:()=>{ pause(); refresh(); },onCommit:()=>refresh(),onCancel:()=>refresh()});
        rotator.space="local";
        signal.addEventListener("abort",()=>{
          controls.enabled=true;
          scene.remove(gizmo.getHelper());
          gizmo.dispose();
          rotator?.dispose();
        },{once:true});
      } catch {
        form.querySelector(".fallback").textContent="Gizmo unavailable. Refresh the Gallery runtime and reload.";
      } finally { loading=false; }
    }
    configure();
  };
  refresh();
}
