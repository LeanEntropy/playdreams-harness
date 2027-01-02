import { test } from "node:test";
import assert from "node:assert/strict";
import { playback, contactSlide } from "../client/playback.js";
import { headOffsetDriver } from "../client/head-offset.js";

test("direct morph playback releases head motion during preview and on clip change",()=>{
  let q=[0,0,0,1];
  const clip={duration:1},turn={duration:1},end=[.6,0,0,.8];
  const driver=headOffsetDriver({fps:1,frames:[q,end]},()=>q,value=>q=value);
  const action={reset(){return this;},play(){return this;},stop(){}};
  const player=playback({clipAction:()=>action,update(){}},[clip,turn],()=>{},()=>{},{clip,driver});
  player.select(0);
  player.seek(1);
  player.redraw();
  assert.deepEqual(q,end);
  player.preview({duration:1,sample(){assert.deepEqual(q,[0,0,0,1]);},stop(){}});
  player.preview(null);
  assert.deepEqual(q,end);
  player.select(1);
  player.seek(1);
  assert.deepEqual(q,[0,0,0,1]);
});

function setup() {
  const action = {
    reset() { return this; },
    play() { this.active = true; return this; },
    stop() { this.active = false; },
  };
  const samples = [];
  const mixer = { clipAction: () => action, update: dt => assert.equal(dt,0) };
  const player = playback(mixer,[{duration:2},{duration:0}],() => {},
    (...state) => samples.push(state));
  player.select(0);
  return {player,action,samples};
}

test("speed scales elapsed time, loops and respects pause", () => {
  const {player,action,samples} = setup();
  player.setSpeed(2);
  player.tick(1.25);
  assert.equal(action.time,0.5);
  player.toggle();
  player.tick(4);
  assert.deepEqual(samples.at(-1),[0.5,2,false]);
  player.setSpeed(0.1);
  player.toggle();
  player.tick(5);
  assert.equal(action.time,1);
});

test("scrub holds last key, replay starts at zero and rest releases action", () => {
  const {player,action,samples} = setup();
  player.seek(1);
  player.tick(1);
  assert.equal(action.time,2);
  assert.deepEqual(samples.at(-1),[2,2,false]);
  player.toggle();
  assert.equal(action.time,0);
  for (const index of [-1,1]) {
    player.select(index);
    player.toggle();
    player.tick(1);
    assert.equal(action.active,false);
    assert.deepEqual(samples.at(-1),[0,0,false]);
  }
});

test("with Loop off a clip stops on its last pose, once, and Play starts it again",()=>{
  const {player,action,samples}=setup();
  player.setLoop(false);
  player.tick(1.5);
  player.tick(1.5);
  assert.deepEqual(samples.at(-1),[2,2,false]);
  assert.equal(action.time,2,"the last pose, not the first");
  const count=samples.length;
  player.tick(1);
  assert.equal(samples.length,count);
  player.toggle();
  assert.deepEqual(samples.at(-1),[0,2,true]);
  player.select(0);
  player.tick(3);
  assert.deepEqual(samples.at(-1),[2,2,false],"kept for the next clip");
  player.setLoop(true);
  player.toggle();
  player.tick(3);
  assert.deepEqual(samples.at(-1),[1,2,true]);
});

test("with Loop off springs settle on the last pose, and a preview still repeats",()=>{
  const {player,action,samples}=setup(),steps=[];
  player.setLoop(false);
  player.setSpring({restore(){},init(){ steps.length=0; },advance(dt,wrapped){ steps.push([action.time,!!wrapped]); }});
  for(let i=0;i<50;i++) player.tick(.05);
  assert.equal(steps.length,240);
  assert(Math.abs(steps.at(-1)[0]-2)<1e-9);
  assert(steps.every(([,wrapped])=>!wrapped));
  assert.deepEqual(samples.at(-1),[2,2,false]);
  player.preview({duration:1,sample(){},stop(){}});
  player.tick(1.25);
  assert.deepEqual(samples.at(-1),[.25,1,true]);
  player.preview(null);
  assert.deepEqual(samples.at(-1),[2,2,false]);
});

test("spring steps follow clip time across wraps, pause, seek and removal",()=>{
  function simulate(frames) {
    const {player,action}=setup(),steps=[];
    let restores=0;
    player.setSpring({restore(){ restores++; },init(){ steps.length=0; },
      advance(dt){ assert.equal(dt,1/120); steps.push(action.time); }});
    player.setSpeed(1.5);
    for(let i=0;i<frames;i++) player.tick(2/frames);
    assert.equal(steps.length,360);
    const path=steps.map(t=>Math.round(t*120)%240);
    player.toggle();
    player.tick(1);
    assert.equal(steps.length,360);
    player.seek(.25);
    assert.equal(steps.length,60);
    assert.equal(action.time,.5);
    player.setSpring(null);
    assert.equal(restores,3);
    player.toggle();
    player.tick(.1);
    assert.equal(steps.length,60);
    return path;
  }
  assert.deepEqual(simulate(48),simulate(120));
});

test("spring wrap follows the integrated step even across fractional render ticks",()=>{
  const {player,action}=setup(),cuts=[];
  player.setSpring({restore(){},init(){},advance(dt,wrap){if(wrap) cuts.push(action.time);}});
  player.tick(1.999);
  assert.deepEqual(cuts,[]);
  player.tick(.02);
  assert.equal(cuts.length,1);
  assert(cuts[0]<1/120);
  player.seek(.75);
  player.toggle();
  player.tick(.1);
  assert.equal(cuts.length,1);
});

test("enabling springs before the first clip reports a valid rest clock",()=>{
  let state;
  const player=playback({},[],()=>{},(...values)=>state=values);
  player.setSpring({restore(){}});
  assert.deepEqual(state,[0,0,false]);
});

import { matches } from "../server/schema.mjs";
import schema from "../schemas/spring.json" with {type:"json"};

test("neutral chain settings bound solver parameters",()=>{
  const settings={joints:["A","B","C"],lengths:[.1,.1,.08],stiffness:900,damping:32,gravity:2};
  assert(matches(schema,settings));
  for (const invalid of [{gravity:-1},{stiffness:2401},{damping:81},{lengths:[0,.1,.1]},{engine:"x"}])
    assert(!matches(schema,{...settings,...invalid}));
});

import { bodySpheres, clearanceAngle } from "../client/spring.js";

test("head chains fit both shoulders independently of the back and strand padding",()=>{
  const bones=Object.fromEntries(["Head","L_Upperarm","R_Upperarm","Spine02","NeckTwist01"]
    .map(name=>[name,{name,isBone:true}]));
  const model={getObjectByName:name=>bones[name]};
  const T={Vector3:class {}};
  bones.L_Upperarm.getWorldPosition=()=>({distanceTo:other=>{
    assert.equal(other,bones.R_Upperarm);
    return .25;
  }});
  bones.R_Upperarm.getWorldPosition=()=>bones.R_Upperarm;
  const fit=bodySpheres(T,model,{parent:bones.Head});
  assert.equal(fit.strandRadius,.25*.23);
  assert.deepEqual(fit.colliders.map(c=>c.radius),[.39,.375,.375,.55,.26].map(r=>r*.25));
  assert.deepEqual(bodySpheres(T,model,{parent:bones.Spine02}),{});
});

test("sphere constraints account for the strand between two clear endpoints",()=>{
  assert.equal(clearanceAngle(3,1,1),0);
  assert.equal(clearanceAngle(1,3,1),Math.PI/2);
  assert.equal(clearanceAngle(.8,3,1),Math.PI/2);
  assert.equal(clearanceAngle(2,4,1),Math.asin(.5));
  const angle=clearanceAngle(2,1.2,1);
  assert(Math.abs(Math.hypot(2-1.2*Math.cos(angle),1.2*Math.sin(angle))-1)<1e-10);
});

test("sphere offsets are local triples and both radii are nonnegative",()=>{
  const sphere={bone:"Head",offset:[0,-.01,0],radius:.1};
  const data={joints:["A","B","C"],lengths:[.1,.1,.08],stiffness:900,damping:32,gravity:2,
    strandRadius:.02,colliders:[sphere]};
  assert(matches(schema,data));
  assert(!matches(schema,{...data,strandRadius:-.1}));
  for(const invalid of [{bone:""},{offset:[0,1]},{radius:0},{offset:[0,NaN,0]}])
    assert(!matches(schema,{...data,colliders:[{...sphere,...invalid}]}));
});

test("contact slide samples inclusive quarter frames with continuous travel across both wraps",()=>{
  const calls = [];
  const point = {};
  const rows = contactSlide((name,side,phase,z)=>{
    const frame = phase*(name==="walk"?70:19);
    assert.equal(z,-phase*(name==="walk"?2.561548:2.564344));
    calls.push([name,side,Math.round(frame*4)]);
    // Two interior extrema. Ignore height and allow reuse of the sample vector.
    const k = Math.round(frame*4);
    point.x = name==="walk" && k===49 ? -.03 : name==="walk" && k===51 ? .01 : 0;
    point.z = name==="run" && k===81 ? .02 : 0;
    point.y = frame;
    return point;
  });
  assert.deepEqual(rows.map(r=>r.cm),[4,0,0,0,0,2]);
  assert.deepEqual(calls,[
    ["walk","R",12,27],["walk","L",31,45],["walk","R",48,62],
    ["walk","L",64,80],["run","L",8,13],["run","R",17,22]
  ].flatMap(([name,side,start,end])=>Array.from({length:4*(end-start)+1},
    (_,i)=>[name,side,4*start+i])));
});

import { contactTrail } from "../client/animation.js";

test("auto slip joins wrapped contacts and separates swing from travel",()=>{
  const points=[0,1,1,0,0].map((y,i)=>({x:i===4?.04:0,y,z:i>=3?i/5-1:0}));
  const {segments,cm}=contactTrail(points,1,1,.02);
  assert.deepEqual(segments.map(s=>s.slip),[false,false,false,true,true]);
  assert.equal(cm,8);
  assert.equal(segments.at(-1).b.z,-1);
  assert.equal(contactTrail(points.slice(0,3),0,1,.02).cm,null);
});

test("a stationary foot has zero slip and counts the closing segment once",()=>{
  const points=[0,1,2,3].map(i=>({x:0,y:1,z:0}));
  assert.equal(contactTrail(points,0,1,.01).cm,0);
  assert.equal(contactTrail(points,1,1,.01).cm,100);
});

test("embedded root travel uses the final key without a jump to the origin",()=>{
  const points=[0,.25,.5,.75].map(z=>({x:0,y:0,z}));
  assert.equal(contactTrail(points,0,1,.01,{x:0,y:0,z:1}).cm,100);
});

import { fadeLeg, additiveClip } from "../client/animation.js";

test("warped fades integrate both speed ramps and reverse at a cycle boundary",()=>{
  for(const [a,b] of [[2,1],[1,2],[.1,.05]]) {
    const leg=fadeLeg(a,b,.16,true);
    assert(leg.duration>.16);
    const [outgoing,incoming]=leg.times(.16);
    assert(Math.abs(outgoing-.08*(1+a/b))<1e-10);
    assert(Math.abs(incoming-.08*(1+b/a))<1e-10);
    const cycles=leg.times(leg.duration)[1]/b;
    assert(Math.abs(cycles-Math.round(cycles))<1e-10);
    assert.deepEqual(fadeLeg(a,b,.16,false).times(.08),[.08,.08]);
  }
});

test("preview owns the clock temporarily and restores a held base frame",()=>{
  const {player,action,samples}=setup(),times=[];
  player.seek(.75);
  const preview={duration:3,sample(t){times.push(t);},stop(){times.push("stop");}};
  player.preview(preview);
  assert.equal(action.active,false);
  player.tick(3.25);
  player.seek(.5);
  player.redraw();
  player.preview(null);
  assert.deepEqual(times,[0,.25,1.5,1.5,"stop"]);
  assert.deepEqual(samples.at(-1),[1.5,2,false]);
  assert.equal(action.active,true);
  player.preview(preview);
  player.select(-1);
  assert.equal(times.at(-1),"stop");
  assert.deepEqual(samples.at(-1),[0,0,false]);
});

test("upper layer converts only copied bone tracks against the original frame",()=>{
  const source={tracks:["Foot","Spine","Hat","Arm"].map(name=>({name})),
    clone(){return {tracks:structuredClone(this.tracks)};}};
  const upper={traverse(fn){for(const name of ["Spine","Arm","Hat"]) fn({name,isBone:name!=="Hat"});}};
  const T={PropertyBinding:{parseTrackName:nodeName=>({nodeName})},AdditiveAnimationBlendMode:42,
    AnimationUtils:{makeClipAdditive(clip,frame,original,fps){
      assert.equal(original,source);
      assert.deepEqual([frame,fps],[6,30]);
      assert.deepEqual(clip.tracks.map(t=>t.name),["Spine","Arm"]);
      clip.tracks[0].converted=true;
    }}};
  assert.equal(additiveClip(T,source,6,upper).blendMode,42);
  assert.equal(source.tracks.length,4);
  assert.equal(source.tracks[1].converted,undefined);
  assert.equal(additiveClip(T,source,6,{traverse(){}}),null);
});

import { compareClips } from "../client/animation.js";

test("split preview locks phase, runs B through A wraps and resyncs on demand",()=>{
  const {player,samples}=setup();
  const match={checked:true},actions=[],views=[];
  class AnimationMixer {
    clipAction() {
      const action={play(){return this;}};
      actions.push(action);
      return action;
    }
    update(dt){assert.equal(dt,0);}
    stopAllAction(){this.stopped=true;}
  }
  const split=enabled=>views.push(enabled);
  const pair=compareClips({AnimationMixer},{},split,{duration:2},{duration:3},match,()=>{});
  player.preview(pair);
  const times=()=>actions.map(a=>a.time);
  player.tick(201.5);
  assert.deepEqual(times(),[2.25,1.5]);
  match.checked=false;
  player.tick(.5);
  assert.deepEqual(times(),[2.75,0]);
  player.tick(.5);
  assert.deepEqual(times(),[.25,.5]);
  player.seek(.75);
  assert.deepEqual(times(),[1.5,1.5]);
  match.checked=true;
  player.redraw();
  assert.deepEqual(times(),[2.25,1.5]);
  player.seek(1);
  assert.deepEqual(times(),[3,2]);
  player.preview(null);
  assert.deepEqual(views,[true,false]);
  assert.deepEqual(samples.at(-1),[0,2,true]);
});

import {randomFrames} from "../client/animation.js";

test("photo sheet covers playable clips and samples inside distinct transitions",()=>{
  const clips=Array.from({length:8},(_,duration)=>({duration}));
  const plan=randomFrames(clips,.16,()=>.25);
  assert.equal(plan.length,12);
  assert.deepEqual(new Set(plan.slice(0,7).map(f=>f.a)),new Set([1,2,3,4,5,6,7]));
  for(const {a,b,time} of plan.slice(0,7)) {
    assert.equal(b,undefined);
    assert.equal(time,a*.25);
  }
  for(const {a,b,time} of plan.slice(7)) {
    assert.notEqual(a,b);
    assert(b>0 && a>0 && time>0 && time<.16);
  }
  assert.deepEqual(randomFrames(clips.slice(0,1),.16),[]);
  const single=randomFrames(clips.slice(0,2),.16);
  assert.equal(single.length,12);
  assert(single.every(f=>f.a===1 && f.b===undefined));
});

import {canLayerFace} from "../client/animation.js";
test("face overlay requires disjoint body and weight-only tracks",()=>{
  const body={duration:1,tracks:[{name:"Hips.position"}]};
  const face={duration:2,tracks:[{name:"Head.morphTargetInfluences"}]};
  const mixed={duration:2,tracks:[...body.tracks,...face.tracks]};
  assert.ok(canLayerFace(body,face));
  for (const pair of [[mixed,face],[body,mixed],[face,body],[undefined,face],[body,{...face,duration:0}]])
    assert.equal(canLayerFace(...pair),false);
});
import { bindings,groups } from "../client/face.js";

test("ARKit controls bind all matching primitives by exact name",()=>{
  const names=Object.values(groups).flat();
  assert.equal(new Set(names).size,52);
  assert.deepEqual(Object.values(groups).map(list=>list.length),[5,14,5,4,23,1]);
  const mesh=keys=>({isMesh:true,morphTargetDictionary:Object.fromEntries(keys.map((k,i)=>[k,i])),
    morphTargetInfluences:keys.map(()=>0)});
  const a=mesh(names),b=mesh(["JawOpen","jawOpen"]);
  const targets=bindings({traverse:fn=>[{},a,b].forEach(fn)});
  for (const {weights,index} of targets.get("jawOpen")) weights[index]=.8;
  assert.equal(a.morphTargetInfluences[names.indexOf("jawOpen")],.8);
  assert.deepEqual(b.morphTargetInfluences,[0,.8]);
});

test("face rotation requires the resolved head and excludes other bone channels",()=>{
  const clip=(...names)=>({duration:1,tracks:names.map(name=>({name}))});
  const body=clip("Hips.quaternion","Head.quaternion");
  const nod=clip("Head.quaternion");
  assert.ok(canLayerFace(body,nod,"Head"));
  assert.ok(canLayerFace(body,clip("Head.quaternion","Face.morphTargetInfluences"),"Head"));
  assert.equal(canLayerFace(body,nod),false);
  for(const track of ["Hips.quaternion","Head.position","Head.scale"])
    assert.equal(canLayerFace(body,clip("Head.quaternion",track),"Head"),false);
});
import { checkSplit } from "./head-split.mjs";
import { fixture as headSource } from "./builders.mjs";

test("shared skin split preserves corners and locks the UV duplicate on the neck",()=>{
  const chunks=[],accessors=[],bufferViews=[];
  let byteOffset=0;
  function add(type,componentType,array,count,bounds={}) {
    const bytes=Buffer.from(array.buffer);
    chunks.push(bytes);
    bufferViews.push({buffer:0,byteOffset,byteLength:bytes.length});
    byteOffset+=bytes.length;
    return accessors.push({bufferView:accessors.length,type,componentType,count,...bounds})-1;
  }
  const POSITION=add("VEC3",5126,new Float32Array([-1,1,0,1,1,0,0,0,0,0,2,0,-1,1,0]),5,
    {min:[-1,0,0],max:[1,2,0]});
  const JOINTS_0=add("VEC4",5121,new Uint8Array(Array(5).fill([0,1,0,0]).flat()),5);
  const WEIGHTS_0=add("VEC4",5126,new Float32Array([.5,.5,0,1,.5].flatMap(x=>[1-x,x,0,0])),5);
  const indices=add("SCALAR",5123,new Uint16Array([0,2,1,4,1,3]),6);
  const bytes=headSource({bufferViews,accessors,animations:[],scenes:[{nodes:[0,2]}],
    nodes:[{name:"Neck",children:[1]},{name:"Head"},{mesh:0,skin:0}],
    skins:[{joints:[0,1]}],meshes:[{primitives:[{attributes:{POSITION,JOINTS_0,WEIGHTS_0},indices}]}]},
    Buffer.concat(chunks));
  const {parts,seam}=checkSplit(bytes);
  assert.deepEqual(parts.map(p=>p.faces),[[0],[1]]);
  assert.deepEqual(seam,[0,1]);
});

import { mouthDelta, upperDelta } from "./head-split.mjs";

test("mouth falloff respects anatomical sides, coincident copies and pinned vertices",()=>{
  const left=[-.031,1.385,-.153],right=[.029,1.385,-.153];
  const points=new Float32Array([...left,...left,...right,...right,...left.slice(0,2),.1]);
  const smile=mouthDelta(points,[3],-1,true),frown=mouthDelta(points,[3],1,false);
  assert.deepEqual(smile.slice(0,3),smile.slice(3,6));
  assert.ok(smile[0]<0 && smile[1]>.0069 && !smile.slice(6).some(Boolean));
  assert.ok(!frown.slice(0,6).some(Boolean) && frown[7]<-.0079 && !frown.slice(9).some(Boolean));
});

import { lidMasks } from "./blink-study.mjs";

test("lid atlas isolates eyes and skips overlapping UVs, gutters never cover other islands",()=>{
  const positions=[-.038,.036,0].flatMap(x=>Array(3).fill([x,1.441,-.15]).flat());
  const uv=[0,.625,.25].flatMap(x=>[x,0,x+.25,0,x,.25]);
  const mesh={positions,uv,indices:Uint16Array.of(0,1,2,3,4,5,6,7,8)};
  const [left,right]=lidMasks(mesh,8).map(rows=>rows.map(([id])=>id));
  assert(left.includes(0) && right.includes(5));
  assert(!left.includes(2) && !right.includes(3));
  assert(!left.some(id=>right.includes(id)));
  mesh.indices=Uint16Array.of(...mesh.indices,0,1,2);
  assert.deepEqual(lidMasks(mesh,8)[0],[]);
});

test("Hope brow and cheek shapes preserve the eyes, opposite side, UV copies and seam",()=>{
  for(const side of [-1,1]) {
    const suffix=side<0?"Left":"Right";
    for(const [name,x,y,z,sign] of [["browDown",24,1465,-162,-1],
      ["browOuterUp",44,1468,-155,1],["cheekSquint",43,1422,-150,1]]) {
      const centre=[side*x-1,y,z];
      const points=[centre,centre,[-side*x-1,y,z],centre,[side*37-1,1445,-148],[side*x-1,y,100]];
      const d=upperDelta(points.flat().map(v=>v/1000),[3],name+suffix);
      assert.ok(sign*d[1]>.0038);
      assert.equal(d[2]<0,name==="cheekSquint");
      assert.deepEqual(d.slice(0,3),d.slice(3,6));
      assert.ok(!d.slice(6).some(Boolean));
    }
  }
  const inner=upperDelta([-.019,1.464,-.163,.017,1.464,-.163],[],"browInnerUp");
  assert.ok(inner[1]>.0059 && inner[1]===inner[4]);
});

import {simpleControls,heatValues} from "../client/face.js";
test("simple controls respect incomplete pairs and global shapes",()=>{
  const targets=new Set(["mouthSmileLeft","mouthSmileRight","mouthFrownRight","jawOpen"]);
  assert.deepEqual(simpleControls(targets)[0],{title:"Frown / smile",low:["mouthFrownRight"],high:["mouthSmileLeft","mouthSmileRight"]});
  assert.deepEqual(simpleControls(targets,"Left")[0].low,[]);
  assert.deepEqual(simpleControls(targets,"Right")[1].high,["jawOpen"]);
  assert.deepEqual(simpleControls(new Set()),[]);
});
test("shape heat measures relative and absolute displacement and leaves still regions cold",()=>{
  const attr=x=>({count:x.length,getX:i=>x[i],getY:()=>0,getZ:()=>0});
  const g={attributes:{position:attr([3,3,3])},morphAttributes:{position:[attr([3,4,5])]}};
  assert.deepEqual([...heatValues(g,[0])],[0,.5,1]);
  g.morphTargetsRelative=true;
  g.morphAttributes.position=[attr([0,1,0]),attr([0,0,2])];
  assert.deepEqual([...heatValues(g,[0,1])],[0,.5,1]);
  assert.deepEqual([...heatValues(g,[])],[0,0,0]);
});

import {mixPoses,presets} from "../client/face.js";
test("pose blends use zero for omitted shapes and clamp additive extremes",()=>{
  const a={weights:{jawOpen:.7,eyeBlinkLeft:1},head:{tilt:-40,nod:30,turn:0}};
  const b={weights:{jawOpen:.5,eyeBlinkRight:1},head:{tilt:-10,nod:20,turn:12}};
  assert.deepEqual(mixPoses(a,b,.5),{weights:{jawOpen:.6,eyeBlinkLeft:.5,eyeBlinkRight:.5},head:{tilt:-25,nod:25,turn:6}});
  assert.deepEqual(mixPoses(a,b,1,true),{weights:{jawOpen:1,eyeBlinkLeft:1,eyeBlinkRight:1},head:{tilt:-45,nod:45,turn:12}});
  assert.equal(a.head.tilt,-40);
});
test("expression presets adapt to the available named channels",()=>{
  assert.deepEqual(presets(new Set()),[]);
  const subset=presets(new Set(["mouthSmileLeft"]));
  assert.deepEqual(subset.find(p=>p.name==="Joy").weights,{mouthSmileLeft:.9});
  assert.equal(presets({has:()=>true}).length,13);
});

import {samplePose} from "../client/face.js";
test("face keys hold both ends and ease weights and angles together",()=>{
  const a={time:1,weights:{jawOpen:0},head:{tilt:-10}};
  const b={time:3,weights:{jawOpen:1},head:{tilt:10}};
  assert.equal(samplePose([a],4),a);
  assert.equal(samplePose([a,b],0),a);
  assert.equal(samplePose([a,b],4),b);
  assert.deepEqual(samplePose([a,b],1.5),{weights:{jawOpen:.15625},head:{tilt:-6.875}});
});

import {layerPose,autoBlinks,visemes,eyeAtlasDriver} from "../client/face.js";
import {eyeAtlasPlayback,eyeAtlasPixels} from "../client/eye-atlas.js";
test("atlas pixels preserve shared RGBA and round overlapping lid rows in order",()=>{
  const source=[12,17,33,0, 0,1,2,127, 90,80,70,255];
  const open=Buffer.from(source);
  const masks={left:[[1,.5,1,2,7]],right:[[1,.5,10,20,30],[2,1,3,2,1]]};
  const expected=[[0,1,2],[0,2,4],[5,10,16],[5,11,17]];
  for (const bits of [3,2,0,1]) {
    const pixels=eyeAtlasPixels(open,masks,bits);
    assert.deepEqual([...pixels],[12,17,33,0,...expected[bits],127,...(bits&2?[3,2,1]:[90,80,70]),255]);
    pixels.fill(0);
    assert.deepEqual([...open],source);
  }
  assert.throws(()=>eyeAtlasPixels(open,{left:[[3,1,0,0,0]]},1),RangeError);
});

test("baked atlas holds every tick, clamps endpoints and opens on stop",()=>{
  const frames=Array.from({length:1001},(_,i)=>(i+1)%4);
  const track={version:1,dur:10,fps:100,frames};
  const swaps=[],player=eyeAtlasPlayback(track,bits=>swaps.push(bits));
  player.seek(-1);
  player.seek(0);
  player.seek(11);
  player.reset();
  player.reset();
  assert.deepEqual(swaps,[1,0]);
  for (let i=1;i<=1000;i++) {
    assert.equal(player.seek(i/100-1e-12),frames[i-1]);
    assert.equal(player.seek(i/100),frames[i]);
  }
  assert.throws(()=>player.seek(NaN),RangeError);
  for (const change of [{version:2},{fps:50},{dur:9},{frames:frames.with(2,4)}])
    assert.throws(()=>eyeAtlasPlayback({...track,...change},()=>{}),RangeError);
});
test("Low atlas seeks through winks and layered blinks without changing the take or pose",()=>{
  const swaps=[],driver=eyeAtlasDriver(.5,bits=>swaps.push(bits));
  const base={weights:{}},cues={visemes:[],blinks:[{time:1}],capture:{
    channels:["eyeBlinkLeft","eyeBlinkRight"],samples:[[0,0,0],[1000,1,0],[2000,0,1],[3000,0,0]]
  }};
  const original=structuredClone({base,cues});
  const seek=t=>driver.seek(base,cues,t);
  assert.deepEqual([0,.49,.5,.9,1,1.2,2,3,2,.5].map(seek),[0,0,1,1,3,1,2,0,2,1]);
  driver.reset();
  assert.deepEqual(swaps,[0,1,3,1,2,0,2,1,0]);
  assert.deepEqual({base,cues},original);
  assert.deepEqual(layerPose(base,cues,1).weights,{});
});
test("Low atlas includes both threshold frames of a timeline blink",()=>{
  for (const frame of [201,403,500,805]) for (const [cutoff,width] of [[.2,12],[.4,9],[.6,6],[.8,3]]) {
    const cues={visemes:[],blinks:[{time:frame/100}]};
    const driver=eyeAtlasDriver(cutoff,()=>{});
    const seek=offset=>driver.seek({weights:{}},cues,(frame+offset)/100);
    assert.deepEqual([-width-1,-width,0,width,width+1].map(seek),[0,3,3,3,0]);
  }
});
test("atlas requires calibration and preserves a posed lid during a single-eye take",()=>{
  for (const value of [undefined,NaN,0,-1,1.1]) assert.throws(()=>eyeAtlasDriver(value,()=>{}),RangeError);
  const driver=eyeAtlasDriver(1,()=>{});
  const cues={visemes:[],blinks:[],capture:{channels:["eyeBlinkRight"],samples:[[0,1],[1000,0]]}};
  const pose={weights:{eyeBlinkLeft:1}};
  assert.equal(driver.seek(pose,cues,0),3);
  assert.equal(driver.seek(pose,cues,1),1);
});
test("speech crossfades, clamps and preserves the sparse base pose",()=>{
  assert.equal(Object.keys(visemes).length,15);
  const base={weights:{jawOpen:.2},head:{turn:12}};
  const sample=t=>layerPose(base,{visemes:[{name:"aa",time:1},{name:"sil",time:1.1}],blinks:[]},t);
  assert.deepEqual(sample(1),{weights:{jawOpen:1},head:base.head});
  assert.ok(Math.abs(sample(1.05).weights.jawOpen-.625)<1e-8);
  assert.deepEqual(sample(1.1),base);
  assert.equal(base.weights.jawOpen,.2);
});
test("seeded blinks close in 150 ms and never reopen an already closed lid",()=>{
  const blinks=autoBlinks(1,60);
  assert.deepEqual(blinks,autoBlinks(1,60));
  assert.ok(blinks.length>=9);
  let prev=0;
  for (const {time} of blinks) {
    assert.ok(time-prev>=2 && time-prev<=6);
    prev=time;
  }
  const base={weights:{eyeBlinkLeft:.8,eyeBlinkRight:0},head:{}};
  const sample=t=>layerPose(base,{visemes:[],blinks},blinks[0].time+t).weights;
  assert.equal(sample(-.075).eyeBlinkLeft,.8);
  assert.ok(Math.abs(sample(-.075).eyeBlinkRight-.5)<1e-8);
  assert.deepEqual(sample(0),{eyeBlinkLeft:1,eyeBlinkRight:1});
  assert.deepEqual(sample(.16),base.weights);
});

import { blinkPrompt,finishTake,takeSummary } from "../client/webcam.js";
test("guided take separates left and right winks with open eyes and ends relaxed",()=>{
  assert.deepEqual([0,1249,1250,2500,3750,5000,6250,7500,8750,10040].map(blinkPrompt),
    ["Look straight ahead","Look straight ahead","Blink both eyes","Wink your left eye",
      "Open both eyes","Wink your right eye","Open both eyes","Blink both eyes","Relax","Relax"]);
});
test("take review distinguishes tracked neutral from loss and points to the retimed sample",()=>{
  const rows=[{time:0,scores:{eyeBlinkLeft:0}},{time:5020,scores:{}},{time:10040,scores:{}}];
  assert.match(takeSummary(rows,10),/Face detected throughout/);
  delete rows[1].scores;
  assert.match(takeSummary(rows,10),/Face lost on 1 frame\. .*5\.000 s\./);
  delete rows[0].scores;
  assert.match(takeSummary(rows,10),/Face lost on 2 frames\. .*0\.000 s\./);
});
test("webcam retimes a left wink, smooths, drops to neutral and resumes without history",()=>{
  const channels=["eyeBlinkLeft","eyeBlinkRight"];
  const rows=[{time:0,scores:{_neutral:1}},{time:40,scores:{eyeBlinkLeft:1}},
    {time:80},{time:120,scores:{eyeBlinkLeft:1}},{time:10040,scores:{eyeBlinkRight:1}}];
  const capture=finishTake(rows,channels,10);
  assert.deepEqual(capture.samples,[[0,0,0],[40,.5,0],[80,0,0],[120,1,0],[10000,.5,.5]]);
  const base={weights:{eyeBlinkLeft:0,eyeBlinkRight:0},head:{}};
  assert.equal(layerPose(base,{capture,visemes:[],blinks:[]},.06).weights.eyeBlinkLeft,.25);
  assert.equal(finishTake([{time:0},{time:10000}],channels,10),null);
});

test("distance paint keeps the eyes and mouth separate and changes the mouth curve",()=>{
  const positions=[[-.038,1.441,-.15],[-.001,1.381,-.15]].flatMap(p=>Array(3).fill(p).flat());
  const mesh={positions,uv:[0,0,.25,0,0,.25,.625,0,.875,0,.625,.25],indices:Uint16Array.of(0,1,2,3,4,5)};
  const sample=style=>new Map(lidMasks(mesh,8,style)[0].map(([id,w,r])=>[id,r*w]));
  assert(sample("bright").get(0)>sample("normal").get(0));
  assert(!sample("bright").has(5));
  assert(!sample("smile").has(0));
  assert(sample("smile").get(5)<sample("frown").get(5));
});
