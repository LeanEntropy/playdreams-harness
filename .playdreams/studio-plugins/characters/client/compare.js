import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { previewSplit } from "./preview-split.js";

// Synthetic stress poses for the named biped rig, never saved as animation.
function stress(root,kind) {
  const saved=[];
  for (const side of ["L","R"]) {
    const bone=name=>root.getObjectByName(side+"_"+name);
    if (kind==="Fist") {
      for (const digit of ["Index","Mid","Ring","Pinky"]) {
        for (const [i,bend] of [.75,1,.85].entries()) {
          const b=bone(digit+(i+1));
          saved.push([b,b.quaternion.clone()]);
          b.rotateX(side==="L"?-bend:bend);
        }
      }
    } else {
      for (const name of ["Upperarm","Forearm"]) {
        const b=bone(name), parent=b.parent.getWorldQuaternion(new T.Quaternion());
        saved.push([b,b.quaternion.clone()]);
        const axis=new T.Vector3(0,1,0).applyQuaternion(b.quaternion);
        const forward=new T.Vector3(0,0,-1).applyQuaternion(parent.invert());
        b.quaternion.premultiply(new T.Quaternion().setFromUnitVectors(axis,forward));
      }
    }
  }
  return ()=>saved.forEach(([b,q])=>b.quaternion.copy(q));
}

function sample({scene,animations},pose) {
  const mixer=new T.AnimationMixer(scene);
  if (!pose.restPose) {
    const action=mixer.clipAction(animations.find(c=>c.name===pose.clip)).play();
    action.time=pose.time;
    mixer.update(0);
  }
  const restore=pose.kind?stress(scene,pose.kind):null;
  scene.updateMatrixWorld(true);
  return ()=>{restore?.();mixer.stopAllAction();};
}

export async function compare(view,labels,draft) {
  const {signal,bytes,manager,dispose,player,clips}=view;
  const current=draft?.pose??player.pose(), camera=view.camera.clone();
  if (draft) {
    camera.position.fromArray(current.camera);
    camera.fov=current.fov;
    camera.lookAt(new T.Vector3().fromArray(current.target));
  } else if (!current.restPose) player.seek(current.time/clips.find(c=>c.name===current.clip).duration);
  const models=[];
  let renderer;
  try {
    for (const data of [bytes,draft?.bytes??previewSplit(bytes,labels)]) {
      models.push(await new GLTFLoader(manager).parseAsync(data,""));
      if (signal.aborted) return;
    }
    const poses=clips.map(c=>({clip:c.name,time:c.duration*.5}));
    for (let i=0;poses.length<12 && clips.length;i++) {
      const clip=clips[i%clips.length];
      poses.push({clip:clip.name,time:clip.duration*(i+1)/13});
    }
    const dlg=document.createElement("dialog");
    dlg.style.cssText="width:min(1080px,92vw);max-height:88vh;overflow:auto;background:#22272b;color:white;border:1px solid #687078;border-radius:12px;padding:18px";
    dlg.innerHTML='<button data-local style="float:right">Close</button><b>Source / Open split preview</b><p>Saved labels / Original texture / No repair or tint applied</p><section style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(310px,100%),1fr));gap:14px"></section>';
    if (draft) {
      dlg.querySelector("b").textContent="Source / Rebaked draft";
      dlg.querySelector("p").textContent=draft.revision+" / Unpublished";
    }
    let grid=dlg.querySelector("section");
    renderer=new T.WebGLRenderer({antialias:true});
    renderer.toneMapping=view.renderer.toneMapping;
    renderer.toneMappingExposure=view.renderer.toneMappingExposure;
    const scene=new T.Scene();
    scene.background=view.scene.background.clone();
    for (const light of view.scene.children.filter(o=>o.isLight)) scene.add(light.clone());
    function pair(pose,focus,side) {
      const box=document.createElement("div"), canvas=document.createElement("canvas");
      const label=pose.kind??(pose.restPose?"Rest":pose.clip+" "+pose.time.toFixed(2)+" s");
      box.textContent=(side?side+" wrist / ":focus?(draft?"Saved pose / ":"Current view / "):"")+label;
      if (focus) box.style.gridColumn="1 / -1";
      const w=focus?512:240,h=focus?Math.min(1024,Math.round(w/camera.aspect)):280;
      canvas.width=2*w;canvas.height=h;
      canvas.style.cssText="display:block;margin-top:6px;width:100%;cursor:zoom-in";
      canvas.onclick=()=>{box.style.gridColumn=box.style.gridColumn?"":"1 / -1";};
      renderer.setSize(w,h);
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      const cam=focus?camera:new T.PerspectiveCamera(32,w/h,.01,100);
      cam.aspect=w/h;cam.updateProjectionMatrix();
      for (const [i,model] of models.entries()) {
        const reset=sample(model,pose);
        if (side && !i) {
          const wrist=model.scene.getObjectByName(side+"_Hand");
          const centre=wrist.getWorldPosition(new T.Vector3());
          const length=centre.distanceTo(wrist.parent.getWorldPosition(new T.Vector3()));
          cam.position.copy(centre).addScaledVector(new T.Vector3(side==="L"?-1:1,.35,-1).normalize(),length*2.8);
          cam.lookAt(centre);
        } else if (!focus && !i) {
          const bounds=new T.Box3().setFromObject(model.scene,true);
          const centre=bounds.getCenter(new T.Vector3()), size=bounds.getSize(new T.Vector3());
          cam.position.copy(centre);
          cam.position.z-=Math.max(size.x/cam.aspect,size.y)*2+size.z/2;
          cam.lookAt(centre);
        }
        scene.add(model.scene);
        renderer.render(scene,cam);
        ctx.drawImage(renderer.domElement,i*w,0);
        scene.remove(model.scene);
        reset();
      }
      const a=ctx.getImageData(0,0,w,h).data,b=ctx.getImageData(w,0,w,h).data;
      let diff=0;
      for (let j=0;j<a.length;j+=4) if (a[j]!==b[j] || a[j+1]!==b[j+1] || a[j+2]!==b[j+2]) diff++;
      canvas.dataset.changed=diff;
      box.append(" / "+diff+(diff===1?" changed pixel":" changed pixels"),canvas);
      grid.append(box);
    }
    pair(current,true);
    for (const pose of poses.slice(0,12)) pair(pose,false);
    const required=["Upperarm","Forearm","Hand",...["Index","Mid","Ring","Pinky"].flatMap(d=>[1,2,3].map(i=>d+i))];
    if (models.every(m=>["L","R"].every(s=>required.every(n=>m.scene.getObjectByName(s+"_"+n))))) {
      const title=document.createElement("p");
      title.textContent="Cuff checks / Synthetic fist and reach from rest";
      grid=grid.cloneNode(false);
      grid.style.gridTemplateColumns="repeat(auto-fit,minmax(min(420px,100%),1fr))";
      dlg.append(title,grid);
      for (const pose of [{restPose:true,kind:"Fist"},{restPose:true,kind:"Reach"}])
        for (const side of ["L","R"]) pair(pose,false,side);
    }
    dlg.querySelector("button").onclick=()=>dlg.close();
    const close=()=>dlg.close();
    signal.addEventListener("abort",close,{once:true});
    dlg.onclose=()=>{signal.removeEventListener("abort",close);dlg.remove();};
    document.body.append(dlg);
    dlg.showModal();
  } finally {
    for (const model of models) dispose(model.scene);
    renderer?.dispose();
    renderer?.forceContextLoss();
  }
}
