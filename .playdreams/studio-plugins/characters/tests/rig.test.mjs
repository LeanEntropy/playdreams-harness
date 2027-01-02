import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { verifyNod } from "../server/edit-rig.mjs";
import { matches } from "../server/schema.mjs";
import jobSchema from "../schemas/job.json" with {type:"json"};
import rigSchema from "../schemas/rig-rev.json" with {type:"json"};
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { weights,rigReport,quadrupedMap } from "../server/rig.mjs";
import { register } from "../plugin.mjs";
import { restChoices,parentChoices,poseJoints,posePresets,stressStep,gameSkeleton,removalPreview,stretchedEdges } from "../client/rig.js";

test("Nod-v1 binds licence and saved mapping, rotates through parent rest and preserves prior streams",()=>{
  const edit={op:"retarget",clip:"Nod-v1",license:"CC0-1.0",mapSha:"a".repeat(64),node:1};
  for(const schema of [jobSchema.$defs.rig.properties.edit,rigSchema.properties.inputs.properties.edit]) {
    assert.ok(matches(schema,edit));
    for(const override of [{license:"unknown"},{node:null},{mapSha:""},{clip:"other"}])
      assert.ok(!matches(schema,{...edit,...override}));
  }
  const doc={nodes:[{rotation:[0,0,Math.SQRT1_2,Math.SQRT1_2],children:[1]},{}],
    buffers:[{byteLength:4}],accessors:[],bufferViews:[]};
  const actual={...doc,buffers:[{byteLength:124}],
    bufferViews:[{buffer:0,byteOffset:4,byteLength:24},{buffer:0,byteOffset:28,byteLength:96}],
    accessors:[{bufferView:0,type:"SCALAR",componentType:5126,count:6,min:[0],max:[1]},
      {bufferView:1,type:"VEC4",componentType:5126,count:6}],
    animations:[{name:"Nod-v1",samplers:[{input:0,output:1}],channels:[{sampler:0,target:{node:1,path:"rotation"}}]}]};
  const out=Buffer.from(Float32Array.from([0,0,.16,.38,.5,.78,1,
    ...[0,-.04,.31,.32,-.035,0].flatMap(a=>[0,-Math.sin(a/2),0,Math.cos(a/2)])]).buffer);
  const verify=()=>verifyNod(structuredClone(doc),actual,Buffer.alloc(4),out,1);
  verify();
  out[0]=1;
  assert.throws(verify);
  out[0]=0;
  out.writeFloatLE(.1,28);
  assert.throws(verify);
});

test("stretch inspection ranks added length, counting shared edges once with their first face",()=>{
  const points=xs=>xs.map(x=>({x,distanceTo:p=>Math.abs(p.x-x)}));
  const index={count:6,getX:i=>[0,1,2,2,1,3][i]};
  const edges=stretchedEdges(index,points([0,1,2,3]),points([0,1,4,10]));
  assert.deepEqual(edges.map(({face,a,b,gain})=>[face,a,b,gain]),
    [[1,1,3,7],[1,3,2,5],[0,1,2,2],[0,2,0,2]]);
  assert.deepEqual(stretchedEdges(null,points([0,.0001,1]),points([0,.0005,1.8])),[]);
});

test("game skeleton paths define 52 unique deform bones with hand mounts",()=>{
  const seen=new Set();
  for (const [parent,...path] of gameSkeleton()) {
    assert(seen.size ? seen.has(parent) : parent==="");
    for (const bone of path) {
      assert(!seen.has(bone));
      seen.add(bone);
    }
  }
  assert.equal(seen.size,52);
  for (const side of ["L","R"]) assert(seen.has("hand."+side));
});

test("removal preview preserves protected, procedural and unrecognized joints",()=>{
  const tree=["Pelvis","R_ElbowShareBone","L_UpperarmTwist01","L_UpperarmTwist02",
    "Tie","Curl","Head","Strand1","R_Mid2","L_Index3","FacialBoneExtra"].map((name,node)=>({name,node,weighted:true}));
  const groups=removalPreview(tree,new Set([0,1]));
  assert.deepEqual(groups.flatMap(([,bones])=>bones),[tree[3],tree[9],tree[8]]);
});

test("stress loop holds, eases and wraps for preset and manual poses",()=>{
  for (const count of [2,4,7]) {
    const last=(count-1)*1500;
    assert.deepEqual(stressStep(last+600,count),{from:count-1,to:0,mix:0});
    assert.equal(stressStep(last+825,count).mix,.15625);
    assert.equal(stressStep(last+1050,count).mix,.5);
    assert.deepEqual(stressStep(last+1500,count),stressStep(0,count));
  }
});

test("pose presets require the mapped chains they move",()=>{
  const slots=new Set(["Spine","Chest","Hips",...["Left","Right"].flatMap(s=>
    ["UpperArm","LowerArm","Hand","UpperLeg","LowerLeg","Foot"].map(k=>s+k))]);
  assert.deepEqual(posePresets(slots),["T","A","Crouch","Reach up","Sit","Extreme twist"]);
  slots.delete("RightFoot");
  assert.deepEqual(posePresets(slots),["T","A","Reach up","Extreme twist"]);
  slots.delete("Chest");
  assert.deepEqual(posePresets(slots),["T","A","Reach up"]);
  slots.delete("LeftHand");
  assert.deepEqual(posePresets(slots),[]);
});

test("test pose follows mapped node IDs, skipping unmatched and absent joints",()=>{
  const slots=[{slot:"Tail1",node:2},{slot:"Tail2",node:null},{slot:"Tail3",node:9},{slot:"Root",node:0}];
  const bones=new Map([[0,{name:"Joint"}],[2,{name:"Joint"}]]);
  assert.deepEqual(poseJoints(slots,bones),[slots[0],slots[3]]);
});

test("rest picker excludes roots, joints with non-joint children and ambiguous names",()=>{
  const root={name:"Root",children:[]};
  const tip={name:"Tip",parent:root,children:[]};
  const duplicate={...tip,name:"Duplicate"};
  const tie={name:"Tie",parent:root,children:[tip]};
  tip.parent=tie;
  const attached={...tip,name:"Attached",children:[{}]};
  assert.deepEqual(restChoices([root,tie,tip,duplicate,{...duplicate},attached]),[tie,tip]);
});

test("parent picker offers only unique alternative joints outside the moved branch",()=>{
  const head={name:"Head"},tie={name:"Tie",parent:head},curl={name:"Curl",parent:tie};
  const tip={name:"Tip",parent:curl},side={name:"Side",parent:tie};
  const bones=[head,tie,curl,tip,side,{name:"Other"},{name:"",parent:head},
    {name:"Duplicate",parent:head},{name:"Duplicate",parent:side}];
  assert.deepEqual(parentChoices(bones,curl),[head,side]);
  assert.deepEqual(parentChoices(bones,head),[]);
  assert.deepEqual(parentChoices(bones,tie),[]);
  assert.deepEqual(parentChoices(bones,bones.at(-1)),[]);
});

test("normalized integer sets combine per vertex and count zero, bad sums and excess influences",()=>{
  const joints = {count:3,type:"VEC4",componentType:5121};
  const first = {...joints,normalized:true}, second = {...first,componentType:5123};
  const g = {accessors:[joints,first,joints,second]};
  const data = [Uint8Array.of(0,1,2,3,0,0,0,0,0,0,0,0),Uint8Array.of(51,51,51,51,0,0,0,0,20,0,0,0),
    Uint8Array.of(4,0,0,0,0,0,0,0,0,0,0,0),Uint16Array.of(13107,0,0,0,0,0,0,0,0,0,0,0)];
  const attrs = {JOINTS_0:0,WEIGHTS_0:1,JOINTS_1:2,WEIGHTS_1:3};
  const run = (a=attrs)=>{
    const result = weights(g,data);
    result.scan(a,3,{joints:[5,6,7,8,9]});
    return result;
  };
  const {counts,used} = run();
  assert.deepEqual(counts,{vertices:3,maxInfluences:5,overFour:1,unweighted:1,notNormalized:1});
  assert.deepEqual([...used],[5,6,7,8,9]);
  assert.throws(()=>run({JOINTS_0:0}));
  assert.throws(()=>run({}));
  second.normalized=false;
  assert.throws(()=>run());
  second.normalized=true;
  data[2][0]=5;
  assert.throws(()=>run());
});

test("tree skips intervening non-joints and ambiguous names stay unmapped",()=>{
  const g = {scenes:[{nodes:[0]}],nodes:[{name:"Hip",children:[1]},{children:[2,3,4]},
    {name:"R_Hand"},{name:"R_Hand"},{name:"mixamorig:LeftHand"}]};
  const r = rigReport(g,new Set([0,2,3,4]),{used:new Set([4]),counts:{}});
  assert.deepEqual(r.tree.map(b=>b.parent),[null,0,0,0]);
  assert.equal(r.humanoid.length,22);
  assert.equal(r.humanoid.find(b=>b.slot==="RightHand").node,null);
  assert.equal(r.humanoid.find(b=>b.slot==="LeftHand").node,4);
});

test("authenticated validation and MCP agree on the fox and reject stale or unknown inputs",async()=>{
  const paths = {characters:join(import.meta.dirname,"../fixtures")};
  const handlers = {};
  const bind = (key,fn)=>handlers[key]=fn;
  register({paths,mcp:{bind}});
  register({paths,routes:{get:bind},auth:{checkRequest:req=>({ok:req.ok})}});
  const args = {id:"fox",rev:"r0-legacy"}, query = new URLSearchParams(args);
  assert.throws(()=>handlers.validate({},query),/denied/);
  const report = await handlers.char_validate(args);
  assert.deepEqual(await handlers.validate({ok:true},query),report);
  assert.equal(report.tree.length,51);
  assert.equal(report.tree.filter(b=>!b.weighted).length,5);
  assert.deepEqual(report.humanoid,[]);
  const slots=Object.fromEntries(report.quadruped.map(({slot,node})=>[slot,report.tree.find(b=>b.node===node)?.name]));
  assert.equal(report.quadruped.length,37);
  assert.equal(slots.Root,"Body");
  assert.equal(slots.Tail8,"Tail8");
  assert.equal(slots.FLUpper,"FrontUpperLeg.L");
  assert.equal(slots.HRLower,"BackUpperLeg.R");
  assert.equal(slots.EarL,"Ear1.L");
  assert.equal(slots.AntlerL,undefined);
  assert.ok(checkMap(report,defaults(report)));
  assert.deepEqual(report.weights,{vertices:3752,unweighted:0,notNormalized:0,overFour:0,maxInfluences:4});
  for (const extra of [{id:"../fox"},{rev:"r1"},{file:"model.glb"}])
    await assert.rejects(handlers.char_validate({...args,...extra}),/unavailable/);
});
import { boneWeights } from "../client/rig.js";

test("heatmap sums repeated slots and additional sets using each primitive's palette",()=>{
  const a={},b={};
  const attr=row=>({count:1,getComponent:(_,k)=>row[k]});
  const data={skinIndex:attr([0,1,1,0]),skinWeight:attr([.1,.2,.3,0]),
    joints_1:attr([1,0,0,0]),weights_1:attr([.4,0,0,0])};
  assert.equal(boneWeights(data,[a,b],b)[0],Math.fround(.9));
  assert.equal(boneWeights(data,[b,a],b)[0],Math.fround(.1));
  assert.equal(boneWeights(data,[a,b],{})[0],0);
});

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { hash } from "node:crypto";
import { openJobs } from "../server/jobs.mjs";
import { loadSqlite } from "../../../scripts/characters-jobs.mjs";
import { fixture } from "./builders.mjs";

test("rig draft pins the rename, rejects unrelated changes and recovers its committed lineage",async t=>{
  const characters=makeTempDir("rig-test-");
  let jobs;
  t.after(()=>{ jobs?.close(); rmSync(characters,{recursive:true,force:true}); });
  cpSync(join(import.meta.dirname,"../fixtures/fox"),join(characters,"fox"),{recursive:true});
  const rev="r0-legacy", base=join(characters,"fox","revs",rev);
  // Omit the fixture's invalid optional skeleton root for export validation.
  const raw=readFileSync(join(base,"model.glb")),end=20+raw.readUInt32LE(12);
  const doc=JSON.parse(raw.subarray(20,end));
  delete doc.skins[0].skeleton;
  const source=fixture(doc,raw.subarray(end+8)),model=hash("sha256",source);
  writeFileSync(join(base,"model.glb"),source);
  const info=JSON.parse(readFileSync(join(base,"rev.json")));
  info.outputs.glb="sha256:"+model;
  writeFileSync(join(base,"rev.json"),JSON.stringify(info));
  const edit={op:"rename",from:"Tail1",to:"TailBase"},args={id:"fox",rev,model,edit};
  let corrupt=false,calls=0;
  const ctx={paths:{characters,jobs:join(characters,"jobs")},generation:"a",isCurrent:()=>true,sqlite:await loadSqlite(),
    async blenderRun(name,{glb,params}){
      calls++;
      assert.equal(name,"edit_rig");
      assert.deepEqual(JSON.parse(params),edit);
      const end=20+glb.readUInt32LE(12),g=JSON.parse(glb.subarray(20,end));
      g.nodes.find(n=>n.name==="Tail1").name="TailBase";
      if (corrupt) g.animations[0].name="Different";
      return fixture(g,glb.subarray(end+8));
    }};
  jobs=openJobs(ctx);
  assert.throws(()=>jobs.startRig({...args,edit:{...edit,op:"script"}}),/Invalid job/);
  for (const change of [{model:"0".repeat(64)},{edit:{...edit,to:"Head"}}])
    assert.equal((await jobs.startRig({...args,...change}).completion).record.reason,"rig");
  for(const change of [{op:"remove",from:"Tail1"},
    {op:"add",name:"Anchor",parent:"Tail1",points:[[0,0,0],[0,0,0]]}])
    assert.equal((await jobs.startRig({...args,edit:change}).completion).record.reason,"rig");
  assert.equal(calls,0);
  corrupt=true;
  assert.equal((await jobs.startRig(args).completion).record.reason,"rig");
  corrupt=false;
  const {record}=await jobs.startRig(args).completion;
  assert.equal(record.state,"done");
  const target=join(characters,"fox","revs",".drafts",record.revision);
  const meta=JSON.parse(readFileSync(join(target,"rev.json")));
  assert.deepEqual(meta.inputs.edit,edit);
  assert.equal(meta.outputs.glb,"sha256:"+record.outputHash);
  assert.deepEqual(readFileSync(join(base,"model.glb")),source);
  jobs.close();
  writeFileSync(join(ctx.paths.jobs,record.id+".json"),JSON.stringify({...record,state:"registering"}));
  jobs=openJobs(ctx);
  assert.equal(jobs.status(record.id).state,"done");
});

import { centreline,removeLeaf,reparent,restJoint } from "../server/edit-rig.mjs";

test("strand fit follows selected cross sections even with a gap to the base hint",()=>{
  const points=[[0,1,0],[0.02,0.9,0],[0.03,0.8,0],[0,0.7,0],[0,0.6,0]];
  const vertices=points.flatMap(([x,y,z],i)=>i===4?[[x,y,z]]:[[x-0.01,y,z],[x+0.01,y,z]]);
  const line=centreline(vertices,[0,1.2,0],4);
  line.forEach((p,i)=>p.forEach((x,j)=>assert.ok(Math.abs(x-points[i][j])<1e-8)));
  assert.throws(()=>centreline([points[0],points[4]],[0,1.2,0],4),/Invalid chain/);
  assert.throws(()=>centreline([points[0],points[0]],[0,1.2,0],4),/Invalid chain/);
});

import { strandWeights,transfer,strandFade } from "../server/edit-rig.mjs";

test("strand falloff clamps ends and blends adjacent bones across a bend",()=>{
  const points=[[0,0,0],[0,1,0],[1,1,0],[2,1,0]];
  assert.deepEqual(strandWeights([0,-1,0],points),[0,0]);
  assert.deepEqual(strandWeights([0,0.75,0.1],points),[0,0.15625]);
  assert.deepEqual(strandWeights([0,1,0],points),[0,0.5]);
  assert.deepEqual(strandWeights([1,1,0],points),[1,0.5]);
  assert.deepEqual(strandWeights([3,1,0],points),[2,0]);
});

test("transfer changes only selected slots and refuses joint overflow",()=>{
  const doc={skins:[{joints:[0,1]}],meshes:[{primitives:[{attributes:{JOINTS_0:0,WEIGHTS_0:1}}]}],
    accessors:[{bufferView:0,count:3,componentType:5121},{bufferView:1,count:3,componentType:5126}],
    bufferViews:[{byteOffset:0},{byteOffset:12}]};
  const src=Buffer.alloc(60,1),expected=Buffer.from(src);
  expected.set([3,4,0,0],4);
  expected.fill(0,28,44);
  expected.writeFloatLE(0.75,28);
  expected.writeFloatLE(0.25,32);
  assert.deepEqual(transfer(doc,src,[[1,1,0.25]],3),expected);
  assert.deepEqual(src,Buffer.alloc(60,1));
  assert.throws(()=>transfer(doc,src,[[1,2,0.25]],3),/Invalid chain/);
  doc.skins[0].joints.length=254;
  assert.throws(()=>transfer(doc,src,[[1,1,0.25]],3),/Invalid chain/);
});

import { strandInterior } from "../client/centreline.js";

test("strand transfer pins shared cuts and split UV copies",()=>{
  const p=Float32Array.of(0,0,0, 1,0,0, 0,1,0, 1,0,0, 2,0,0);
  const indices=Uint16Array.of(0,1,2, 2,3,4);
  assert.deepEqual([...strandInterior(p,indices,[0])],[0]);
  assert.deepEqual([...strandInterior(p,indices,[0,1])],[0,1,2,3,4]);
});

test("fade follows folded edges across UV copies and stops at full transfer",()=>{
  const p=Float32Array.of(0,0,0, 1,0,0, 1,1,0, 1,0,0, 0,0.1,0, 2,2,0);
  const indices=Uint16Array.of(0,1,2, 3,4,5);
  const fade=strandFade(p,indices,[0,1],new Set([1,2,3,4,5]),2);
  assert.equal(fade(0),0);
  assert.equal(fade(1),0.5);
  assert.equal(fade(3),0.5);
  assert.equal(fade(4),1);
  assert.equal(fade(5),1);
});

test("feathered weights keep the four strongest influences normalized",()=>{
  const doc={skins:[{joints:[0,1,2,3]}],meshes:[{primitives:[{attributes:{JOINTS_0:0,WEIGHTS_0:1}}]}],
    accessors:[{bufferView:0,count:1,componentType:5121},{bufferView:1,count:1,componentType:5126}],
    bufferViews:[{byteOffset:0},{byteOffset:4}]};
  const src=Buffer.alloc(20);
  src.set([0,1,2,3]);
  [0.5,0.25,0.125,0.125].forEach((w,i)=>src.writeFloatLE(w,4+i*4));
  const out=transfer(doc,src,[[0,0,0.5,0.5]],3);
  assert.deepEqual([...out.subarray(0,4)],[4,5,0,1]);
  for(let i=0;i<4;i++) assert.equal(out.readFloatLE(4+i*4),Math.fround((i===3?1:2)/7));
});

import { springRevision } from "../server/springs.mjs";

test("spring drafts preserve prior revisions and verify the weighted parent, joints and content",t=>{
  const dir=makeTempDir("spring-");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const edit={op:"chain",reweight:true,count:3,parent:"Head",prefix:"Tail",points:[0,1,2,3].map(y=>[0,y,0])};
  const rev={id:"r1-"+"a".repeat(64),inputs:{edit},outputs:{glb:"sha256:"+"b".repeat(64)}};
  const joints=["Tail1","Tail2","Tail3"];
  const rig={tree:["Head",...joints].map((name,node)=>({name,node,parent:node-1}))};
  const settings={joints,lengths:[1,1,1],gravity:2,stiffness:950,damping:32};
  const run=value=>springRevision(dir,rev,rig,value);
  assert.equal(run(),undefined);
  const first=run(settings);
  assert.deepEqual(run(),first);
  for (const change of [{lengths:[1,2,1]},{joints:joints.toReversed()},{gravity:-1},
    {colliders:[{bone:"Missing",offset:[0,0,0],radius:.1}]}])
    assert.throws(()=>run({...settings,...change}));
  assert.deepEqual(run(),first);
  const second=run({...settings,damping:50});
  assert.deepEqual(run(),second);
  assert.deepEqual(JSON.parse(readFileSync(join(dir,first.id+".json"))),first);
  rev.outputs.glb="sha256:"+"c".repeat(64);
  assert.throws(()=>run());
  rev.outputs.glb=first.glb;
  writeFileSync(join(dir,second.id+".json"),JSON.stringify({...second,settings}));
  assert.throws(()=>run());
});

test("removing an unused leaf remaps later joints, inverse binds and animation targets",()=>{
  const doc={nodes:[{children:[1,2]},{name:"Anchor"},{},{}],scenes:[{nodes:[0,3]}],
    skins:[{joints:[0,1,2],inverseBindMatrices:1,skeleton:0}],
    animations:[{channels:[{target:{node:2}}]}],
    meshes:[{primitives:[{attributes:{JOINTS_0:0}}]}],
    accessors:[{bufferView:0,count:1,componentType:5121},
      {bufferView:1,count:3,type:"MAT4",componentType:5126}],
    bufferViews:[{}, {byteOffset:4}]};
  const src=Buffer.alloc(196);
  src[0]=2;
  src.fill(42,132);
  const remove=(g,bytes)=>removeLeaf(g,bytes,g.nodes[1]);
  const animated=structuredClone(doc);
  animated.animations[0].channels[0].target.node=1;
  assert.throws(()=>remove(animated,src));
  assert.throws(()=>remove(structuredClone(doc),Buffer.from(src).fill(1,0,1)));
  const out=remove(doc,src);
  assert.equal(src[0],2);
  assert.equal(out[0],1);
  assert.deepEqual(out.subarray(68,132),src.subarray(132));
  assert.equal(doc.accessors[1].count,2);
  assert.deepEqual(doc.nodes[0].children,[1]);
  assert.deepEqual(doc.scenes[0].nodes,[0,2]);
  assert.deepEqual(doc.skins[0].joints,[0,1]);
  assert.equal(doc.animations[0].channels[0].target.node,1);
});

test("reparent changes local rest and keys, keeps shared bytes and rejects cycles or ambiguous parents",()=>{
  const h=Math.SQRT1_2;
  const fixture={nodes:[{name:"root",children:[1,3]},{name:"a",translation:[1,0,0],rotation:[0,0,h,h],children:[2]},
    {name:"tip",translation:[1,0,0],children:[4]},{name:"b",translation:[0,2,0]},{name:"child"}],
    skins:[{joints:[0,1,2,3,4]}],scenes:[{nodes:[0]}],buffers:[{byteLength:12}],bufferViews:[{buffer:0,byteLength:12}],
    accessors:[{bufferView:0,count:1,type:"VEC3",componentType:5126}],
    animations:[{channels:[{target:{node:2,path:"translation"},sampler:0},{target:{node:1,path:"translation"},sampler:1}],
      samplers:[{input:1,output:0},{input:1,output:0}]}]};
  const src=Buffer.from(Float32Array.of(2,0,0).buffer);
  const move=(doc,name)=>reparent(doc,src,doc.nodes[2],name);
  for(const name of ["a","tip","child","missing"]) assert.throws(()=>move(structuredClone(fixture),name));
  const ambiguous=structuredClone(fixture);
  ambiguous.nodes.push({name:"b"});
  assert.throws(()=>move(ambiguous,"b"));
  const {rest,binary}=move(fixture,"b");
  assert(Math.hypot(rest.translation[0]-1,rest.translation[1]+1,rest.translation[2])<1e-9);
  assert(Math.abs(rest.rotation[2]-h)<1e-9);
  assert.deepEqual(fixture.nodes[3].children,[2]);
  assert.equal(fixture.nodes[1].children,undefined);
  assert.deepEqual(binary.subarray(0,12),src);
  assert.equal(binary.readFloatLE(12),1);
  assert(Math.abs(binary.readFloatLE(16))<1e-9);
  assert.deepEqual(fixture.animations[0].samplers.map(s=>s.output),[1,0]);
});

test("terminal rest edit moves the pivot, swings +Y, rebases keys and preserves the parent bind",()=>{
  const doc={nodes:[{name:"root",children:[1]},{name:"tip"}],scenes:[{nodes:[0]}],
    skins:[{joints:[0,1],inverseBindMatrices:0}],buffers:[{byteLength:140}],
    bufferViews:[{buffer:0,byteLength:128},{buffer:0,byteOffset:128,byteLength:12}],
    accessors:[{bufferView:0,type:"MAT4",componentType:5126,count:2},
      {bufferView:1,type:"VEC3",componentType:5126,count:1}],
    animations:[{channels:[{target:{node:1,path:"translation"},sampler:0}],samplers:[{output:1}]}]};
  const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const src=Buffer.from(Float32Array.from([...matrix,...matrix,0,2,0]).buffer);
  const points=[[1,0,0],[2,0,0]];
  assert.throws(()=>restJoint(doc,src,doc.nodes[0],points));
  assert.throws(()=>restJoint(doc,src,doc.nodes[1],[points[0],points[0]]));
  const {rest,bind,binary}=restJoint(doc,src,doc.nodes[1],points);
  assert.deepEqual(rest.translation,points[0]);
  assert(Math.abs(rest.rotation[2]+Math.SQRT1_2)<1e-9);
  assert(Math.abs(bind[1]-1)<1e-9 && Math.abs(bind[13]+1)<1e-9);
  assert.deepEqual(binary.subarray(0,64),src.subarray(0,64));
  assert.deepEqual(binary.subarray(128,140),src.subarray(128));
  assert.equal(binary.readFloatLE(140),1);
  assert.equal(binary.readFloatLE(144),2);
});

test("rest edit compensates both branches and child keys without touching deeper locals",()=>{
  const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const src=Buffer.from(Float32Array.from([...Array(5).fill(matrix).flat(),2,3,0,0,0,0,1]).buffer);
  const doc={nodes:[{children:[1]},{children:[2,3]},{translation:[2,0,0],children:[4]},
      {translation:[1,1,0]},{translation:[0,1,0]}],scenes:[{nodes:[0]}],
    skins:[{joints:[0,1,2,3,4],inverseBindMatrices:0}],buffers:[{byteLength:src.length}],
    bufferViews:[{buffer:0,byteLength:320},{buffer:0,byteOffset:320,byteLength:28}],
    accessors:[{bufferView:0,type:"MAT4",componentType:5126,count:5},
      {bufferView:1,type:"VEC3",componentType:5126,count:1},
      {bufferView:1,byteOffset:12,type:"VEC4",componentType:5126,count:1}],
    animations:[{channels:[{target:{node:2,path:"translation"},sampler:0},
      {target:{node:3,path:"rotation"},sampler:1}],samplers:[{output:1,interpolation:"STEP"},{output:2}]}]};
  const {binary,children}=restJoint(doc,src,doc.nodes[1],[[1,0,0],[2,0,0]]);
  const near=(a,b)=>assert(Math.hypot(...a.map((x,i)=>x-b[i]))<1e-6);
  assert.deepEqual(children.map(c=>c.index),[2,3]);
  near(doc.nodes[2].translation,[0,1,0]);
  near(doc.nodes[3].translation,[-1,0,0]);
  assert.deepEqual(doc.nodes[4],{translation:[0,1,0]});
  assert.deepEqual(binary.subarray(128,src.length),src.subarray(128));
  const keys=Array.from({length:7},(_,i)=>binary.readFloatLE(src.length+4*i));
  near(keys.slice(0,3),[-3,1,0]);
  near(keys.slice(3),[0,0,Math.SQRT1_2,Math.SQRT1_2]);
});

import { weightRows } from "../server/edit-rig.mjs";

test("weight jobs blend, prune and normalise inside the cut using the original neighbours",()=>{
  const doc={nodes:"ABCDE".split("").map(name=>({name})),skins:[{joints:[0,1,2,3,4]}],
    meshes:[{primitives:[{attributes:{JOINTS_0:0,WEIGHTS_0:1}}]}],
    accessors:[{bufferView:0,count:4,componentType:5121},{bufferView:1,count:4,componentType:5126}],
    bufferViews:[{},{byteOffset:16}]};
  const mesh={positions:Float32Array.of(0,0,0,1,0,0,0,1,0,1,1,0),indices:Uint16Array.of(0,1,2,2,1,3)};
  const source=Buffer.alloc(80);
  source.set([0,1,2,3,1,0,0,0,2,0,0,0,3,0,0,0]);
  [.25,.25,.25,.25,1,0,0,0,1,0,0,0,1].forEach((v,k)=>source.writeFloatLE(v,16+4*k));
  const run=edit=>weightRows(doc,source,mesh,[0],edit).binary;
  const paint=run({op:"paint",bone:"E",strength:.5});
  assert.deepEqual([...paint.subarray(0,4)],[4,0,1,2]);
  assert.equal(paint.readFloatLE(16),Math.fround(4/7));
  assert.deepEqual(paint.subarray(4,16),source.subarray(4,16));
  assert.deepEqual(paint.subarray(32),source.subarray(32));
  const smooth=run({op:"smooth"});
  assert.deepEqual([...smooth.subarray(0,4)],[1,2,0,3]);
  assert.equal(smooth.readFloatLE(16),Math.fround(1.25/3));
  assert.throws(()=>run({op:"paint",bone:"Missing",strength:1}));
  source.writeFloatLE(.75,16);
  assert.equal(run({op:"normalize"}).readFloatLE(16),.5);
  source.fill(0,16,32);
  assert.throws(()=>run({op:"normalize"}),/Zero weight/);
});

import { defaults,checkMap } from "../server/rig-map.mjs";

test("Tie and Curl are intentional for the Tripo biped profile only",()=>{
  const tree=["Tie","Curl","Extra"].map((name,node)=>({name,node,weighted:false}));
  const report={tree,digest:"sha256:"+"a".repeat(64),rigProfile:"tripo-biped",
    humanoid:[{slot:"Head",node:0},{slot:"Neck",node:null}]};
  const map=defaults(report);
  assert.deepEqual(map.allowed,[0,1]);
  assert.deepEqual(defaults({...report,rigProfile:"other"}).allowed,[]);
  assert(checkMap(report,map));
  for (const change of [{allowed:[3]},{allowed:[1,1]},{rigHash:"sha256:"+"b".repeat(64)},
    {humanoid:map.humanoid.toReversed()},{humanoid:[map.humanoid[0],{slot:"Neck",node:0}]}])
    assert(!checkMap(report,{...map,...change}));
});

test("rig map saves require current generation, write target and previous map hash",async t=>{
  const characters=makeTempDir("rig-map-");
  t.after(()=>rmSync(characters,{recursive:true,force:true}));
  cpSync(join(import.meta.dirname,"../fixtures/fox"),join(characters,"fox"),{recursive:true});
  const query=new URLSearchParams({id:"fox",rev:"r0-legacy"});
  const get={},post={};
  register({paths:{characters},generation:"current",auth:{checkRequest:()=>({ok:true})},
    routes:{get:(k,f)=>get[k]=f,post:(k,f)=>post[k]=f},readJson:req=>req.body,canWrite:req=>req.live});
  const read=()=>get.validate({},query);
  const report=await read();
  const map={...defaults(report),allowed:[report.unusedWarnings[0]]};
  map.quadruped[0].node=null;
  const save=(previous,live=true,generation="current")=>post["rig-map"]({
    method:"POST",headers:{"x-pd-generation":generation},body:{map,previous},live},query);
  assert.equal(await save(null,false),null);
  assert.equal(await save(null,true,"old"),null);
  const first=await save(null);
  assert.equal(first.unusedWarnings.length,4);
  assert.equal(first.quadruped[0].node,null);
  assert.deepEqual(await read(),{...first,generation:"current"});
  assert.equal(await save(null),null);
  map.allowed=[];
  assert.equal((await save(first.mapSha)).unusedWarnings.length,5);
});

test("quadruped slots tolerate missing toes and leave ambiguous names unmatched",()=>{
  const names=["Root","root","tripo::1_Left_Limb_3","tripo::1_Right_Limb_4","Tail.001","Tail.002"];
  const rows=quadrupedMap(names.map((name,node)=>({name,node})));
  const slots=Object.fromEntries(rows.map(({slot,node})=>[slot,node]));
  assert.equal(slots.Root,null);
  assert.equal(slots.HLFoot,2);
  assert.equal(slots.HLToe,null);
  assert.equal(slots.HRToe,3);
  assert.equal(slots.Tail2,5);
});

test("filter follows a UV edge but separates surfaces touching only at a point",()=>{
  const positions=Float32Array.from([
    0,1,0, 1,1,0, 1,2,0,
    1,1,0, 1,2,0, 2,3,0,
    0,1,0, -1,1,0, -1,2,0
  ]);
  const indices=Uint16Array.from({length:9},(_,i)=>i);
  const doc={nodes:[{name:"A"},{name:"B"}],skins:[{joints:[0,1]}],
    meshes:[{primitives:[{attributes:{JOINTS_0:0,WEIGHTS_0:1}}]}],
    accessors:[{bufferView:0,count:9,componentType:5121},{bufferView:1,count:9,componentType:5126}],
    bufferViews:[{}, {byteOffset:36}]};
  const source=Buffer.alloc(180);
  for(let i=0;i<9;i++) {
    source[4*i+1]=1;
    source.writeFloatLE(.25,36+16*i);
    source.writeFloatLE(.75,40+16*i);
  }
  const run=groups=>weightRows(doc,source,{positions,indices},[0,1,2],{op:"filter",band:[0,1,3],groups});
  const a={seed:0,keep:[0]},b={seed:2,keep:[1]};
  const {binary,rows}=run([a,b]);
  assert.equal(rows.length,8);
  assert.equal(binary[0],0);
  assert.equal(binary[24],1);
  assert.equal(binary.readFloatLE(36),1);
  assert.equal(binary.readFloatLE(36+16*6),1);
  for(const v of [2,4]) assert.equal(binary.readFloatLE(36+16*v),.625);
  assert.deepEqual(binary.subarray(116,132),source.subarray(116,132));
  assert.throws(()=>run([a,{...b,seed:1}]),/Invalid filter group/);
  source.writeFloatLE(0,36);
  assert.throws(()=>run([a]),/remove all/);
});

test("workspace events round-trip by clip and require the latest file and live target",async t=>{
  const characters=makeTempDir("clip-events-");
  t.after(()=>rmSync(characters,{recursive:true,force:true}));
  cpSync(join(import.meta.dirname,"../fixtures/fox"),join(characters,"fox"),{recursive:true});
  const get={},post={},q=new URLSearchParams({id:"fox",rev:"r0-legacy",clip:"0",
    sha:hash("sha256",readFileSync(join(characters,"fox/revs/r0-legacy/model.glb")))});
  register({paths:{characters},generation:"current",auth:{checkRequest:()=>({ok:true})},
    routes:{get:(k,f)=>get[k]=f,post:(k,f)=>post[k]=f},readJson:req=>req.body,canWrite:req=>req.live});
  const read=()=>get.events({},q);
  const {record}=await read();
  const save=(previous=null,live=true)=>post.events({method:"POST",headers:{"x-pd-generation":"current"},
    live,body:{record,previous}},q);
  record.events=[{name:"footL",seconds:.1},{name:"sfx:step",seconds:.2}];
  assert.equal(await save(null,false),null);
  const first=await save();
  assert(first.previous);
  assert.deepEqual(await read(),first);
  assert.equal(await save(),null);
  record.events[1].seconds=99;
  assert.equal(await save(first.previous),null);
  record.events.pop();
  assert.deepEqual((await save(first.previous)).record,record);
  q.set("clip","1");
  assert.deepEqual((await read()).record.events,[]);
  assert.equal(await save(),null);
});
