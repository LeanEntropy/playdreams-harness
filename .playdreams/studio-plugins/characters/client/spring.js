// Minimum angle from the sphere centre ray for a finite segment.
// A short segment contacts at its endpoint, a longer one at the tangent.
export function clearanceAngle(distance,length,radius) {
  if(distance>=length+radius) return 0;
  if(distance<=radius) return Math.PI/2;
  if(length*length>=distance*distance-radius*radius) return Math.asin(radius/distance);
  return Math.acos(Math.min(1,(distance*distance+length*length-radius*radius)/(2*distance*length)));
}

// Size a first approximation from the shoulder span on compatible bipeds.
export function bodySpheres(T,model,root) {
  const bones=["Head","L_Upperarm","R_Upperarm","Spine02","NeckTwist01"].map(name=>model.getObjectByName(name));
  if(bones.some(b=>!b?.isBone)) return {};
  let parent=root.parent;
  while(parent && parent!==bones[0]) parent=parent.parent;
  if(!parent) return {};
  const pos=b=>b.getWorldPosition(new T.Vector3());
  const span=pos(bones[1]).distanceTo(pos(bones[2]));
  if(span<.001) return {};
  // Oversized shoulder spheres can force a sharp bend near the tie.
  const sizes=[.39,.375,.375,.55,.26];
  return {strandRadius:span*.23,colliders:bones.map((b,i)=>({
    bone:b.name,offset:[0,0,0],radius:span*sizes[i]
  }))};
}

// The draft writer aligns each joint's local +Y with its segment.
// Simulate endpoints in metres, retaining the baked lengths and local twist.
export function strandSpring(T,bones,settings,report,root) {
  const joints=bones.map((bone,i)=>({
    bone,rest:bone.quaternion.clone(),last:bone.quaternion.clone(),length:settings.lengths[i],
    tip:new T.Vector3(),previous:new T.Vector3()
  }));
  const origin=new T.Vector3(),axis=new T.Vector3(),next=new T.Vector3();
  const desired=new T.Vector3(),velocity=new T.Vector3(),base=new T.Vector3();
  const anchor=new T.Vector3(),shift=new T.Vector3();
  const rotation=new T.Quaternion(),bend=new T.Quaternion(),identity=new T.Quaternion();
  let model=bones[0];
  while(model.parent) model=model.parent;
  const spheres=(settings.colliders??[]).map(c=>({
    bone:(root??model).getObjectByName(c.bone),
    local:new T.Vector3().fromArray(c.offset),centre:new T.Vector3(),
    radius:c.radius+(settings.strandRadius??0)
  }));
  const ray=new T.Vector3(),side=new T.Vector3();
  function constrain(direction,length) {
    for(let pass=0;pass<3;pass++) {
      let changed=false;
      for(const sphere of spheres) {
        const distance=ray.subVectors(sphere.centre,origin).length();
        if(distance<1e-9) continue;
        const angle=clearanceAngle(distance,length,sphere.radius);
        if(!angle) continue;
        ray.normalize();
        const dot=direction.dot(ray);
        if(dot<=Math.cos(angle)+1e-9) continue;
        side.copy(direction).addScaledVector(ray,-dot);
        if(side.lengthSq()<1e-12) {
          side.set(0,0,1);
          if(Math.abs(ray.z)>.99) side.set(1,0,0);
          side.addScaledVector(ray,-side.dot(ray));
        }
        direction.copy(ray).multiplyScalar(Math.cos(angle)).addScaledVector(side.normalize(),Math.sin(angle));
        changed=true;
      }
      if(!changed) break;
    }
  }
  function restore() {
    for (const j of joints) j.bone.quaternion.copy(j.rest);
    report(0);
  }
  function target(j) {
    j.bone.getWorldPosition(origin);
    j.bone.getWorldQuaternion(rotation);
    axis.set(0,1,0).applyQuaternion(rotation);
    return desired.copy(origin).addScaledVector(axis,j.length);
  }
  return {
    restore,
    init() {
      this.advance(0);
      for(const j of joints) j.previous.copy(j.tip);
    },
    advance(dt,wrapped=false) {
      for (const j of joints) j.bone.quaternion.copy(j.rest);
      joints[0].bone.getWorldPosition(origin);
      if(wrapped) {
        // Carry both samples across a clip cut so it adds no velocity.
        shift.subVectors(origin,anchor);
        for(const j of joints) {
          j.tip.add(shift);
          j.previous.add(shift);
        }
      }
      anchor.copy(origin);
      for(const s of spheres) s.bone.localToWorld(s.centre.copy(s.local));
      const end=joints.at(-1);
      base.copy(target(end));
      for (const j of joints) {
        target(j);
        velocity.subVectors(j.tip,j.previous).multiplyScalar(Math.exp(-settings.damping*dt));
        next.copy(j.tip).add(velocity).lerp(desired,settings.stiffness*dt*dt);
        next.y-=settings.gravity*dt*dt;
        if(!dt) next.copy(desired);
        next.sub(origin);
        if (next.lengthSq()<1e-12) next.copy(axis);
        bend.setFromUnitVectors(axis,next.normalize());
        // Bound local flex, especially on animation cuts.
        const angle=bend.angleTo(identity);
        if (angle>0.14) bend.slerp(identity,1-0.14/angle);
        if(spheres.length) {
          next.copy(axis).applyQuaternion(bend);
          constrain(next,j.length);
          bend.setFromUnitVectors(axis,next);
        }
        j.bone.quaternion.multiply(rotation.clone().invert().multiply(bend).multiply(rotation));
        if(dt && j.last.angleTo(j.bone.quaternion)>dt*16) {
          // Limit the response to abrupt changes in the body spheres.
          j.last.rotateTowards(j.bone.quaternion,dt*16);
          j.bone.quaternion.copy(j.last);
          j.bone.getWorldQuaternion(rotation);
          axis.set(0,1,0).applyQuaternion(rotation);
          bend.identity();
        }
        j.last.copy(j.bone.quaternion);
        j.previous.copy(j.tip);
        j.tip.copy(origin).addScaledVector(axis.applyQuaternion(bend),j.length);
      }
      report(end.tip.distanceTo(base));
    }
  };
}

export function springPane(T,model,player,root,edit,bar,saved,persist,edits) {
  const settings={
    joints:Array.from({length:edit.count},(_,i)=>edit.prefix+(i+1)),
    lengths:edit.points.slice(1).map((p,i)=>Math.hypot(...p.map((x,k)=>x-edit.points[i][k]))),
    stiffness:900,damping:32,gravity:2
  };
  const bones=settings.joints.map(name=>model.getObjectByName(name));
  if (bones.some((b,i)=>!b?.isBone || (i && b.parent!==bones[i-1]))) return;
  Object.assign(settings,saved?.settings??bodySpheres(T,model,bones[0]));
  const box=document.createElement("section");
  box.className="cs-spring";
  box.innerHTML='<label><input data-local type="checkbox"> Spring preview</label><div hidden></div>';
  root.append(box);
  const enabled=box.querySelector("input"),panel=box.querySelector("div"),mode=bar.querySelector("small");
  const status=document.createElement("small");
  const spring=strandSpring(T,bones,settings,distance=>{
    status.textContent="Tip offset "+(distance*100).toFixed(2)+" cm";
  });
  for (const [key,title,min,max,step] of [
    ["stiffness","Stiffness",200,2400,50],["damping","Damping",5,80,1],["gravity","Gravity (m/s²)",0,10,.1]
  ]) {
    const label=document.createElement("label"),input=document.createElement("input"),out=document.createElement("span");
    Object.assign(input,{type:"range",min,max,step,value:settings[key]});
    input.setAttribute("aria-label",title);
    out.textContent=input.value;
    input.oninput=()=>{
      settings[key]=input.valueAsNumber;
      out.textContent=input.value;
      player.setSpring(spring);
    };
    label.append(title,out,input);
    panel.append(label);
  }
  const note=document.createElement("small");
  note.textContent=settings.colliders?"Head, shoulders and back spheres":"No body colliders";
  panel.append(status,document.createElement("br"),note);
  const save=document.createElement("button");
  save.textContent="Save settings JSON";
  save.onclick=()=>{
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([JSON.stringify(settings,null,2)],{type:"application/json"}));
    link.download=edit.prefix+".spring.json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };
  const commit=document.createElement("button"),message=document.createElement("small");
  commit.textContent="Save spring revision";
  let kept=JSON.stringify(settings);
  const compare=()=>edits.set("spring","Spring settings",JSON.stringify(settings)!==kept);
  const show=record=>message.textContent="Saved / "+record.id.slice(0,13)+" / Unpublished";
  panel.oninput=()=>{ message.textContent="Unsaved changes"; compare(); };
  commit.onclick=async()=>{
    commit.disabled=true;
    const copy=structuredClone(settings);
    message.textContent="Saving...";
    try {
      const record=await persist(copy);
      kept=JSON.stringify(copy);
      compare();
      if (kept===JSON.stringify(settings)) show(record);
      else message.textContent="Earlier settings saved / Unsaved changes";
    } catch { message.textContent="Save failed. Try again."; }
    finally { commit.disabled=false; }
  };
  panel.append(commit,message,save);
  enabled.onchange=()=>{
    panel.hidden=!enabled.checked;
    mode.textContent=enabled.checked?"With springs":"Animation only";
    mode.title=enabled.checked?"Springs move the strand on top of the clip.":"Only the clip moves the model. Springs are off.";
    player.setSpring(enabled.checked?spring:null);
  };
  if (saved) { show(saved); enabled.checked=true; enabled.onchange(); }
}
