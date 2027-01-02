import { blinkStudy, mouthPaint } from "../tests/blink-study.mjs";
import { checkSplit, mouthStudy } from "../tests/head-split.mjs";
import { join } from "node:path";
import { writeFileSync } from "node:fs";

// Run in a disposable Studio page with its normal viewer import map.
export async function compareHead(page,bytes,captures,mode=true,distance=false) {
  if(mode==="opening") {
    if(!captures) throw Error("Opening review needs a captures directory");
    return compareHead(page,bytes,captures,"expressions",mode);
  }
  if(mode==="distance" || mode==="contrast") {
    if(!captures) throw Error("Distance review needs a captures directory");
    return {low:await compareHead(page,bytes,captures,"blink",mode),
      medium:await compareHead(page,bytes,captures,"expressions",mode)};
  }
  const contrast=distance==="contrast";
  const expressions=mode==="expressions",blink=mode==="blink",mouth=expressions || mode==="mouth";
  const baseline=checkSplit(bytes);
  const {parts,seam}=baseline;
  const glb=mouth?mouthStudy(baseline,expressions):baseline.glb;
  const ids=parts.map(p=>[...p.vertices.keys()]);
  const result=await page.evaluate(async({models,ids,seam,render,mouth,expressions,lids,paint,distance})=>{
    const T=await import("three");
    const {GLTFLoader}=await import("three/addons/loaders/GLTFLoader.js");
    const [source,split]=await Promise.all(models.map(s=>new GLTFLoader().parseAsync(
      Uint8Array.fromBase64(s).buffer,"")));
    const original=source.scene.getObjectByName("Hope");
    const meshes=["Hope","Face"].map(name=>split.scene.getObjectByName(name));
    const bones=original.skeleton.bones;
    const stats={clips:[],samples:0,bones:bones.length,seam:seam.length,matrix:0,vertex:0,gap:0};
    let setLids;
    if(lids || paint) {
      if(lids && (meshes.some(m=>m.morphTargetInfluences?.length) || lids.some(mask=>!mask.length)))
        throw Error("Expected two masks and zero morph targets");
      stats[lids?"lidPixels":"mouthPixels"]=(lids || paint).map(mask=>mask.length);
      const face=meshes[1],open=face.material.map;
      face.material=face.material.clone();
      const canvas=document.createElement("canvas");
      canvas.width=canvas.height=2048;
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      ctx.drawImage(open.image,0,0);
      const maps=[open,...[1,2,3].map(bits=>{
        const frame=ctx.getImageData(0,0,2048,2048);
        (lids || paint).forEach((mask,i)=>{
          if(paint ? bits===i+1 : bits & (1<<i)) for(const [id,w,...rgb] of mask)
            rgb.forEach((c,h)=>frame.data[id*4+h]+=(c-frame.data[id*4+h])*w);
        });
        const map=new T.DataTexture(frame.data,2048,2048);
        for(const key of ["colorSpace","wrapS","wrapT","magFilter","minFilter","flipY"])
          map[key]=open[key];
        map.generateMipmaps=map.needsUpdate=true;
        return map;
      })];
      setLids=bits=>{
        face.material.map=maps[bits];
        if(meshes[0].material.map!==open) throw Error("Changed body atlas");
      };
    }
    const pos=(mesh,i,out)=>mesh.getVertexPosition(i,out).applyMatrix4(mesh.matrixWorld);
    const a=new T.Vector3(),b=a.clone();
    const key=(m,i)=>a.fromBufferAttribute(m.geometry.attributes.position,i).toArray().join(",");
    const body=new Map(ids[0].map((_,i)=>[key(meshes[0],i),i]));
    const pairs=seam.map(i=>[body.get(key(meshes[1],i)),i]);
    const moving=new Set();
    if(mouth) {
      for(const attr of meshes[1].geometry.morphAttributes.position)
        for(let i=0;i<attr.count;i++) if(a.fromBufferAttribute(attr,i).lengthSq()) moving.add(i);
      if(seam.some(i=>moving.has(i))) throw Error("Unpinned seam");
      Object.assign(stats,{affected:moving.size,displacement:0});
    }
    if(!pairs.length || pairs.some(([i])=>i===undefined)) throw Error("Missing seam");
    function check(label) {
      for(const model of [source,split]) model.scene.updateMatrixWorld(true);
      for(const [side,m] of meshes.entries()) {
        if(m.skeleton.bones.length!==bones.length) throw Error("Bone count");
        bones.forEach((bone,i)=>{
          const other=m.skeleton.bones[i];
          if(other.name!==bone.name) throw Error("Bone order");
          bone.matrixWorld.elements.forEach((x,k)=>{
            stats.matrix=Math.max(stats.matrix,Math.abs(x-other.matrixWorld.elements[k]));
          });
        });
        ids[side].forEach((id,i)=>{
          const key=side && moving.has(i) && m.morphTargetInfluences.some(Boolean)?"displacement":"vertex";
          stats[key]=Math.max(stats[key],pos(original,id,a).distanceTo(pos(m,i,b)));
        });
      }
      for(const [i,j] of pairs)
        stats.gap=Math.max(stats.gap,pos(meshes[0],i,a).distanceTo(pos(meshes[1],j,b)));
      stats.samples++;
      if(!(Math.max(stats.matrix,stats.vertex,stats.gap)<=1e-6))
        throw Error(label+" "+JSON.stringify(stats));
    }
    const images={};
    const renderer=render && new T.WebGLRenderer({antialias:true});
    if(render) renderer.setSize(distance?144:600,distance?168:620);
    // Centre a native-resolution crop on the same joint for both models.
    // Compare every expression to its own neutral split to isolate facial changes.
    const sheets=new Map();
    function review(k,name,layer) {
      const scene=split.scene;
      const target=scene.getObjectByName("Head").getWorldPosition(new T.Vector3());
      const light=new T.DirectionalLight(0xfff3dd,2);
      light.position.set(2,4,3);
      const sky=new T.HemisphereLight(0xffffff,0xffe5db,1.7);
      scene.add(light,sky);
      renderer.setClearColor(0x425463);
      for(const [view,range,pitch] of [["chase",Math.hypot(17,4.3),Math.atan2(4.3,17)],["shore",6.3,.55]]) {
        const camera=new T.PerspectiveCamera(55,16/9,.1,100);
        camera.position.set(0,range*Math.sin(pitch),-range*Math.cos(pitch)).add(target);
        camera.lookAt(target);
        camera.setViewOffset(1920,1080,960-72,540-72,144,168);
        const poses=distance==="opening"?[["Neutral",0],["12 mm",0],["26 mm",0],["42 mm",0]]:
          lids?[["Open",0],["Blink",3]]:[["Neutral",0],["Smirk",.5],["Smile",1],["Frown",1.5]];
        let ctx=sheets.get(view);
        if(!ctx) {
          const canvas=document.createElement("canvas");
          canvas.width=7*144;
          canvas.height=52+190*poses.length;
          ctx=canvas.getContext("2d",{willReadFrequently:true});
          ctx.fillStyle="#16232c";
          ctx.fillRect(0,0,canvas.width,canvas.height);
          ctx.font="14px sans-serif";
          ctx.fillStyle="#fff";
          ctx.fillText((distance==="opening"?"Opening   /   ":distance==="contrast"?"Contrast   /   ":"")+(lids?"Low":"Medium")+"   /   "+view+"   /   "+range.toFixed(1)+" m   /   1080p native crops   /   30% of each clip",10,20);
          sheets.set(view,ctx);
        }
        const x=k*144;
        ctx.fillText(name,x+10,44);
        let neutral;
        for(const [row,[label,value]] of poses.entries()) {
          if(lids) setLids(value);
          else layer.setTime(value);
          if(paint) setLids(row);
          renderer.render(scene,camera);
          const y=52+row*190;
          ctx.drawImage(renderer.domElement,x,y);
          const pixels=ctx.getImageData(x,y,144,168).data;
          let changed=0;
          if(!row) neutral=pixels;
          else {
            for(let i=0;i<pixels.length;i+=4)
              if([0,1,2].some(c=>Math.abs(pixels[i+c]-neutral[i+c])>=12)) changed++;
            (stats.pixels??={})[view+" "+name+" "+label]=changed;
          }
          ctx.fillText(label+(row?"   "+changed+" px":""),x+10,y+184);
        }
      }
      scene.remove(light,sky);
      if(lids) setLids(3);
      else layer.setTime(.6);
      if(paint) setLids(0);
    }
    function capture(label,angle) {
      if(!render || distance) return;
      const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d");
      canvas.width=1200;
      canvas.height=668;
      ctx.fillStyle="#16232c";
      ctx.fillRect(0,0,1200,668);
      const camera=new T.OrthographicCamera(-.3,.3,.31,-.31,.01,5);
      const target=new T.Vector3();
      for(const [,j] of pairs) target.add(pos(meshes[1],j,a));
      target.divideScalar(pairs.length);
      target.y+=.09;
      camera.position.copy(target).add(new T.Vector3(Math.sin(angle),.08,-Math.cos(angle)));
      camera.lookAt(target);
      for(const [i,{scene}] of [source,split].entries()) {
        renderer.setClearColor(0x425463);
        const light=new T.DirectionalLight(0xfff3dd,2);
        light.position.set(2,4,3);
        const sky=new T.HemisphereLight(0xffffff,0xffe5db,1.7);
        scene.add(light,sky);
        renderer.render(scene,camera);
        scene.remove(light,sky);
        ctx.drawImage(renderer.domElement,i*600,48);
        ctx.fillStyle="#fff";
        ctx.font="20px sans-serif";
        ctx.fillText((i?(lids?"Low":mouth?"Face":"Split"):"Source")+"  /  "+label,20+i*600,31);
      }
      images[label]=canvas.toDataURL().split(",")[1];
    }
    check("rest");
    if(lids) {
      for(const [label,bits] of [["left",1],["right",2],["closed",3]]) {
        setLids(bits);
        check(label);
        capture(label,0);
      }
      setLids(0);
    } else if(!mouth) capture("rest",0);
    const layer=mouth && new T.AnimationMixer(split.scene);
    if(layer) {
      const action=layer.clipAction(split.animations.at(-1));
      action.setLoop(T.LoopOnce,1).clampWhenFinished=true;
      action.play();
      for(const [label,t] of [["smirk",.5],["smile",1],["frown",1.5]]) {
        layer.setTime(t);
        check(label);
        capture(label,0);
      }
    }
    if(source.animations.length!==7) throw Error("Expected seven Hope clips");
    for(const [k,clip] of source.animations.entries()) {
      stats.clips.push(clip.name);
      if(layer) layer.clipAction(split.animations.at(-1)).reset().play();
      const mixers=[source,split].map(model=>{
        const mixer=new T.AnimationMixer(model.scene);
        const action=mixer.clipAction(model.animations[k]);
        action.setLoop(T.LoopOnce,1).clampWhenFinished=true;
        action.play();
        return mixer;
      });
      for(let i=0;i<=20;i++) {
        for(const mixer of mixers) mixer.setTime(clip.duration*i/20);
        if(layer) {
          layer.setTime(i/10);
          const expected=expressions ?
            {0:"00000000000",5:"10000001010",10:"11001001111",15:"00110110000",20:"00000000000"}[i] :
            {0:"0000",5:"1000",10:"1100",15:"0011",20:"0000"}[i];
          if(expected && meshes[1].morphTargetInfluences.join("")!==expected) throw Error("Mouth weights "+i);
        }
        if(lids) {
          const elapsed=clip.duration*(i-6)/20;
          setLids(elapsed>=0 && elapsed<.12 ? 3 : 0);
          if((i===0 || i===6 || i===20) &&
             (meshes[1].material.map===meshes[0].material.map)!==(i!==6))
            throw Error("Blink timing on "+clip.name);
        }
        check(clip.name+" "+i);
        if(distance && i===6) review(k,clip.name,layer);
        if(clip.name==="run" && i===(mouth?10:6)) capture("run",.65);
      }
      for(const mixer of mixers) mixer.stopAllAction();
    }
    for(const [label,yaw,pitch,angle] of [["left",70,35,-.95],["right",-70,-35,.95]]) {
      const heads=[source,split].map(model=>model.scene.getObjectByName("Head"));
      const rest=heads.map(h=>h.quaternion.clone());
      for(const h of heads) {
        h.rotateY(T.MathUtils.degToRad(yaw));
        h.rotateX(T.MathUtils.degToRad(pitch));
      }
      if(layer) layer.clipAction(split.animations.at(-1)).reset().play();
      if(layer) layer.setTime(yaw>0?1:1.5);
      if(lids) setLids(3);
      check(label);
      if(!mouth && !lids) capture(label,angle);
      heads.forEach((h,i)=>h.quaternion.copy(rest[i]));
    }
    if(mouth && !(stats.displacement>.006 && stats.displacement<.009)) throw Error(JSON.stringify(stats));
    for(const [view,ctx] of sheets) images[view]=ctx.canvas.toDataURL().split(",")[1];
    if(render) renderer.dispose();
    return {stats,images};
  },{models:[bytes,glb].map(b=>b.toString("base64")),ids,seam,render:!!captures,mouth,expressions,distance,lids:blink && blinkStudy(bytes,contrast),paint:expressions && (contrast || distance==="opening") && mouthPaint(bytes,distance==="opening")});
  for(const [label,data] of Object.entries(result.images))
    writeFileSync(join(captures,(distance==="opening"?"opening-":contrast?"contrast-":"")+(expressions?"expression-":blink?"blink-":mouth?"mouth-":"seam-")+label+".png"),Buffer.from(data,"base64"));
  return result.stats;
}
