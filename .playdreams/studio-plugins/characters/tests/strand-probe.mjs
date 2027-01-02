// Optional disposable Hope check. The host supplies its viewer modules.
// Reconstruct the draft without materials, so the probe needs no image decoder.
import { loadCharacter } from "../server/exporters/load-character.mjs";
import { createRigPlayer } from "../server/exporters/web-rig.mjs";
import { hash } from "node:crypto";
import { playback } from "../client/playback.js";
import { strandSpring } from "../client/spring.js";
import assert from "node:assert/strict";

export async function probeStrand({T,GLTFLoader},bytes,faces,settings,saved) {
  const end=20+bytes.readUInt32LE(12),doc=JSON.parse(bytes.subarray(20,end));
  doc.materials=[{}];
  delete doc.images;
  delete doc.textures;
  const json=Buffer.from(JSON.stringify(doc));
  const size=Math.ceil(json.length/4)*4;
  const header=Buffer.alloc(20+size,32);
  bytes.copy(header,0,0,20);
  header.writeUInt32LE(header.length+bytes.length-end,8);
  header.writeUInt32LE(size,12);
  json.copy(header,20);
  const glb=Buffer.concat([header,bytes.subarray(end)]);
  const {scene,animations}=await new GLTFLoader().parseAsync(Uint8Array.from(glb).buffer,"");
  const sha256=hash("sha256",bytes),path="hope/hope."+sha256+".glb";
  const entry={rev:saved.parent,spring:saved,clips:animations.map(a=>a.name),
    files:{default:{sha256,path,decoders:[]}}};
  const runtime=await loadCharacter("hope","default",{loadAsync:url=>{
    assert.equal(url,"https://example.test/"+path);
    return new GLTFLoader().parseAsync(Uint8Array.from(glb).buffer,"");
  }},"https://example.test/manifest.json",async()=>Response.json({
    schemaVersion:1,draft:true,characters:{hope:entry},items:{}
  }));
  const world=new T.Group(),other=new T.Bone();
  other.name="Head";
  other.position.set(8,0,0);
  world.add(other,runtime.scene);
  const web=createRigPlayer(T,runtime);
  const pairs=settings.joints.map(name=>[scene,runtime.scene].map(root=>root.getObjectByName(name)));
  const mesh=scene.getObjectByProperty("isSkinnedMesh",true);
  const player=playback(new T.AnimationMixer(scene),animations,()=>scene.updateMatrixWorld(true),()=>{});
  let offset=0;
  const spring=strandSpring(T,settings.joints.map(name=>scene.getObjectByName(name)),settings,d=>offset=d);
  const {index,attributes:{position}}=mesh.geometry;
  const ids=f=>[0,1,2].map(i=>index.getX(3*f+i));
  const key=v=>[position.getX(v),position.getY(v),position.getZ(v)].join();
  // Flood the sweater from the mid-back across exact UV splits.
  const adjacent=new Map();
  let seed,best=Infinity,headSeed,nearest=Infinity;
  for(let i=0;i<index.count;i++) {
    const v=index.getX(i),k=key(v);
    if(!adjacent.has(k)) adjacent.set(k,[]);
    adjacent.get(k).push(Math.floor(i/3));
    const distance=Math.hypot(position.getX(v),position.getY(v)-1.1,position.getZ(v)-.1);
    const neck=Math.hypot(position.getX(v),position.getY(v)-1.35,position.getZ(v));
    if(neck<nearest) { nearest=neck; headSeed=k; }
    if(distance<best) { best=distance; seed=k; }
  }
  function flood(start) {
    const queue=new Set([start]),surface=new Set();
    for(const k of queue) for(const f of adjacent.get(k)) if(!surface.has(f)) {
      surface.add(f);
      for(const v of ids(f)) queue.add(key(v));
    }
    assert(!faces.some(f=>surface.has(f)));
    return surface;
  }
  const body=flood(seed),head=flood(headSeed);
  assert(head.size>1000 && !body.has(head.values().next().value));
  const points=new Map(),seams=[],first=new Map();
  function triangle(f) {
    const vs=ids(f);
    for(const v of vs) if(!points.has(v)) points.set(v,new T.Vector3());
    return {vs,p:vs.map(v=>points.get(v)),box:new T.Box3()};
  }
  const hair=faces.map(triangle);
  for(const [v,p] of points) {
    const k=key(v);
    if(first.has(k)) seams.push([first.get(k),p]);
    else first.set(k,p);
  }
  assert(seams.length>0);
  // UV splits can stay closed while the upper cut stretches visibly.
  const upper=[];
  const rest=v=>new T.Vector3().fromBufferAttribute(position,v);
  for(const [n,h] of hair.entries()) for(let i=0;i<3;i++) {
    const a=h.vs[i],b=h.vs[(i+1)%3],length=rest(a).distanceTo(rest(b));
    if(length>.001 && Math.max(position.getY(a),position.getY(b))>1.35)
      upper.push({face:faces[n],edge:[a,b],a:points.get(a),b:points.get(b),length});
  }
  assert(upper.length);
  const sweater=Array.from(body,triangle),skin=Array.from(head,triangle);
  const ray=new T.Ray(),hit=new T.Vector3(),bounds=new T.Box3();
  function crosses(a,b) {
    for(let i=0;i<3;i++) {
      ray.origin.copy(a[i]);
      const length=ray.direction.subVectors(a[(i+1)%3],a[i]).length();
      ray.direction.normalize();
      if(ray.intersectTriangle(...b,false,hit) && ray.origin.distanceTo(hit)<=length) return true;
    }
    return false;
  }
  const reports=[];
  for(const mode of ["mixer","scrub","loop"]) {
    const motion=mode==="mixer"?null:spring;
    player.setSpring(motion);
    for(const clip of ["walk","run"]) {
      player.select(animations.findIndex(a=>a.name===clip));
      if(motion) web.play(clip);
      let headFrames=0,maxGap=0,frames=0,at55=null,tip55=null,stretch=0;
      let peak,tipMax=0;
      const previous=pairs.map(([bone])=>bone.quaternion.clone());
      let stepDeg=0,wrapDeg=0,lastTime=0;
      const samples=mode==="loop"?Math.ceil(animations.find(a=>a.name===clip).duration*240)+1:40;
      for(let i=0;i<samples;i++) {
        if(mode!=="loop") player.seek(i/40);
        else if(i) player.tick(1/120);
        if(motion) {
          if(mode==="scrub") web.seek(i/40);
          else if(i) web.tick(1/120);
          if(mode==="loop") {
            const {time}=player.pose();
            for(const [k,[bone]] of pairs.entries()) {
              const degrees=previous[k].angleTo(bone.quaternion)*180/Math.PI;
              if(time<lastTime) wrapDeg=Math.max(wrapDeg,degrees);
              else stepDeg=Math.max(stepDeg,degrees);
              previous[k].copy(bone.quaternion);
            }
            lastTime=time;
          }
          for(const [studio,game] of pairs)
            assert.deepEqual(game.matrixWorld.elements,studio.matrixWorld.elements,clip+" "+mode+" "+i);
        }
        for(const [v,p] of points) mesh.getVertexPosition(v,p);
        for(const [a,b] of seams) maxGap=Math.max(maxGap,a.distanceTo(b));
        if(motion) tipMax=Math.max(tipMax,offset);
        for(const {a,b,length,face,edge} of upper) {
          const posed=a.distanceTo(b);
          if(posed/length>stretch) {
            stretch=posed/length;
            peak={face,edge,sample:i,time:+player.pose().time.toFixed(5),
              bindMM:+(1000*length).toFixed(3),posedMM:+(1000*posed).toFixed(3)};
          }
        }
        bounds.makeEmpty();
        for(const h of hair) bounds.union(h.box.setFromPoints(h.p));
        const touched=new Set();
        for(const b of sweater) if(b.box.setFromPoints(b.p).intersectsBox(bounds)) {
          for(const h of hair) if(!touched.has(h) && h.box.intersectsBox(b.box) &&
              (crosses(h.p,b.p)||crosses(b.p,h.p))) touched.add(h);
        }
        if(skin.some(b=>b.box.setFromPoints(b.p).intersectsBox(bounds) &&
            hair.some(h=>h.box.intersectsBox(b.box) && (crosses(h.p,b.p)||crosses(b.p,h.p))))) headFrames++;
        if(touched.size) frames++;
        if(mode!=="loop" && i===22) {
          at55=touched.size;
          tip55=[...touched].filter(h=>h.vs.every(v=>position.getY(v)<1.23)).length;
        }
      }
      reports.push({clip,mode,samples,frames,headFrames,at55,tip55,maxGap,stretch:+stretch.toFixed(2),
        peak,tipMaxMM:+(1000*tipMax).toFixed(2),
        ...(mode==="loop"?{stepDeg:+stepDeg.toFixed(2),wrapDeg:+wrapDeg.toFixed(2)}:{})});
    }
  }
  player.select(-1);
  web.stop();
  for(const [studio,game] of pairs) assert.deepEqual(game.matrixWorld.elements,studio.matrixWorld.elements);
  return reports;
}
