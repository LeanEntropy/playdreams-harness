import { review } from "../server/registration.mjs";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { defaults, rigSettings } from "../server/rig-map.mjs";
import { selectExporter } from "../server/exporters/index.mjs";
import { createRequire } from "node:module";
import { strandInterior,centreline } from "../client/centreline.js";
import { strandFaces } from "../tests/strand-mask.mjs";
import { topology } from "../server/topology.mjs";
import { geometry } from "../server/inspect.mjs";
import { region } from "../server/selections.mjs";
import { hash } from "node:crypto";
import assert from "node:assert/strict";
import { openJobs } from "../server/jobs.mjs";
import { loadSqlite } from "../../../scripts/characters-jobs.mjs";
import { readFileSync,writeFileSync,mkdirSync,rmSync } from "node:fs";
import { join } from "node:path";
import { windowsRunner } from "../harness-patch/windows-runner.mjs";

const [exe,path]=process.argv.slice(2),source=readFileSync(path);
const dir=makeTempDir("rig-");
try {
  const id="hope",rev="r0-legacy",model=hash("sha256",source);
  const character=join(dir,id),base=join(character,"revs",rev);
  mkdirSync(base,{recursive:true});
  writeFileSync(join(character,"character.json"),JSON.stringify({schemaVersion:1,id,name:"Hope",
    role:"player",kind:"biped",sourceArtIds:[],workspaceRev:rev,tags:[]}));
  writeFileSync(join(base,"model.glb"),source);
  writeFileSync(join(base,"rev.json"),JSON.stringify({id:rev,parent:null,
    inputs:{script:"test",scriptHash:"sha256:"+model},outputs:{glb:"sha256:"+model}}));
  const ctx={blenderRun:windowsRunner(exe,dir),paths:{characters:dir,jobs:join(dir,"jobs")},
    generation:"test",isCurrent:g=>g==="test",sqlite:await loadSqlite()};
  const jobs=openJobs(ctx);
  try {
    const report=await rigSettings(dir,id,rev),map=defaults(report);
    if(process.argv[4]==="nod") {
      const {mapSha}=await rigSettings(dir,id,rev,{map,previous:null},()=>true);
      const node=map.humanoid.find(row=>row.slot==="Head").node;
      const edit={op:"retarget",clip:"Nod-v1",license:"CC0-1.0",mapSha,node};
      const {record,glb}=await jobs.startRig({id,rev,model,edit}).completion;
      assert.equal(record.state,"done",JSON.stringify(record));
      const {lineage}=review(ctx,record);
      assert.deepEqual(lineage.inputs.edit,edit);
      assert.deepEqual(lineage.clips,[...geometry(source).g.animations.map(a=>a.name),"Nod-v1"]);
      assert.deepEqual(readFileSync(join(base,"model.glb")),source);
      assert.deepEqual(review(ctx,record,true),glb);
      console.log("Retarget verified",record.revision,lineage.clips,edit);
    } else await checkRigEdits();
    async function checkRigEdits() {
    map.humanoid.find(row=>row.slot==="Head").node=null;
    const saved=await rigSettings(dir,id,rev,{map,previous:null},()=>true);

    const topo=topology(source),{positions,indices}=topo.primitives[0],{g,data}=geometry(source);
    const {JOINTS_0,WEIGHTS_0}=g.meshes[0].primitives[0].attributes;
    const faces=strandFaces(topo.primitives[0],v=>{
      for(let k=v*4;k<v*4+4;k++)
        if(data[WEIGHTS_0][k] && g.nodes[g.skins[0].joints[data[JOINTS_0][k]]].name==="Curl") return true;
      return false;
    });
    const selection="sel-00000000-0000-4000-8000-000000000001",pin="sha256:"+model;
    const raw=JSON.stringify({id:selection,rev,sourceGlb:pin,topoHash:topo.topoHash,labelsSha:pin,
      ...region(topo,faces),element:"hair",mode:"region",visibleOnly:false,
      view:{camera:[0,1,2],target:[0,1,0],fov:45,clip:"",time:0,restPose:true},
      screenshot:{sha256:pin,path:"selections/"+selection+".png"}});
    mkdirSync(join(character,"selections"));
    writeFileSync(join(character,"selections",selection+".json"),raw);
    const chain={op:"chain",parent:"Head",prefix:"Strand",selection,digest:hash("sha256",raw),count:4,base:[0,1.4057,0.1044]};
    const vertices=new Set(faces.flatMap(i=>Array.from(indices.slice(3*i,3*i+3))));
    chain.points=centreline(Array.from(vertices,v=>Array.from(positions.slice(v*3,v*3+3))),chain.base,4);
    chain.points[0]=chain.base;
    const add={op:"add",parent:"Head",name:"HairAnchor",points:chain.points.slice(0,2)};
    const rest={op:"rest",from:"Curl",points:[[0.0005,1.29,0.177],[0.03,1.19,0.19]]};
    const branch={op:"rest",from:"Tie",points:[[0.001,1.406,0.105],[0.012,1.317,0.177]]};
    const brush={selection,digest:chain.digest};
    const edits=[{...brush,op:"paint",bone:"Tie",strength:.35},{...brush,op:"smooth"},{...brush,op:"normalize"}];
    for (const edit of [...edits,branch,rest,{op:"reparent",from:"Curl",parent:"Head"},add,{op:"rename",from:"Curl",to:"PonytailTip"},chain,{...chain,reweight:true}]) {
      const {record,glb}=await jobs.startRig({id,rev,model,edit}).completion;
      assert.equal(record.state,"done",JSON.stringify(record));
      const target=join(character,"revs",".drafts",record.revision);
      const meta=JSON.parse(readFileSync(join(target,"rev.json")));
      assert.deepEqual(meta.inputs.edit,edit);
      assert.equal(meta.inputs.glb,"sha256:"+model);
      assert.equal(meta.parent,rev);
      assert.deepEqual(meta.clips.slice().sort(),"climb dive idle jump run turn walk".split(" "));
      assert.deepEqual(readFileSync(join(target,"model.glb")),glb);
      assert.deepEqual(readFileSync(join(base,"model.glb")),source);
      console.log(edit.op,record.revision,meta.clips,"9 poses each",edits.includes(edit)?"joints and fixed vertices within 1e-6":edit.op==="rest"?"outside branch within 1e-6, descendants and mesh within 5e-5":edit.op==="reparent"?"unchanged joints within 1e-6, all within 5e-5":"within 1e-6");
      async function checkExports(spring) {
        for(const profile of ["web-three","godot4","unity"]) {
          const {adapter}=selectExporter({paths:{exportRoots:{[profile]:dir}}},undefined,profile);
          const files=await adapter.buildRig(ctx.paths,record,spring?.id);
          const entry=JSON.parse(files.get("manifest.json")).characters.hope;
          assert.equal(entry.rev,meta.id);
          assert.equal(entry.sourceMapSha256,saved.mapSha);
          const baked=geometry(glb).g;
          assert.deepEqual(entry.humanoid.map(({slot,node,name})=>{
            if(node!==null) {
              assert.ok(baked.skins[0].joints.includes(node));
              assert.equal(baked.nodes[node].name,name);
            }
            return {slot,name};
          }),map.humanoid.map(({slot,node})=>({slot,name:report.tree.find(b=>b.node===node)?.name??null})));
          assert.equal(entry.files.default.sha256,meta.outputs.glb.slice(7));
          assert.deepEqual(entry.spring,spring);
          assert.deepEqual(entry.clips,meta.clips);
          const uri=entry.files.default.path,bytes=files.get(uri);
          assert.deepEqual(bytes,glb);
          if(process.argv[4]) {
            const validator=createRequire(join(process.argv[4],"package.json"))("gltf-validator");
            const {issues}=await validator.validateBytes(bytes,{uri,maxIssues:0});
            console.log(profile,issues.numErrors,"errors",issues.numWarnings,"warnings",
              issues.messages.filter(m=>m.severity<=1).slice(0,5));
            assert.equal(issues.numErrors+issues.numWarnings,0);
          }
        }
      }
      if(edits.includes(edit)) {
        const result=geometry(glb),selected=strandInterior(positions,indices,faces);
        const tie=g.skins[0].joints.findIndex(i=>g.nodes[i].name==="Tie");
        let changed=0;
        for(let v=0;v<positions.length/3;v++) {
          const weights=d=>Array.from({length:4},(_,k)=>[d[JOINTS_0][4*v+k],d[WEIGHTS_0][4*v+k]]);
          const a=weights(data),b=weights(result.data);
          if(!selected.has(v)) assert.deepEqual(a,b);
          else {
            assert(Math.abs(b.reduce((sum,p)=>sum+p[1],0)-1)<1e-6);
            if(edit.op==="paint") assert(b.some(([j,w])=>j===tie && w>=.34999));
            if(JSON.stringify(a)!==JSON.stringify(b)) changed++;
          }
        }
        if(edit.op!=="normalize") assert(changed>0);
        console.log(edit.op,changed,"changed of",selected.size);
        await checkExports(null);
      }
      if(["rest","reparent"].includes(edit.op)) {
        const moved=geometry(glb).g,index=g.nodes.findIndex(n=>n.name===edit.from);
        if(edit.op==="rest") {
          for(const child of g.nodes[index].children??[]) {
            assert.notDeepEqual(moved.nodes[child].translation,g.nodes[child].translation);
            assert.notDeepEqual(moved.nodes[child].rotation,g.nodes[child].rotation);
          }
          assert.notDeepEqual(moved.nodes[index].rotation,g.nodes[index].rotation);
          assert.notDeepEqual(moved.nodes[index].translation,g.nodes[index].translation);
        } else assert.equal(moved.nodes.find(n=>n.children?.includes(index)).name,edit.parent);
        assert.deepEqual(moved.skins,g.skins);
        if(process.argv[4]) {
          const validator=createRequire(join(process.argv[4],"package.json"))("gltf-validator");
          const {issues}=await validator.validateBytes(glb,{maxIssues:0});
          console.log(edit.op,issues.numErrors,issues.numWarnings,issues.messages.filter(m=>m.severity<=1).slice(0,3));
          assert.equal(issues.numErrors+issues.numWarnings,0);
        }
      }
      if(edit.op==="add") {
        const added=geometry(glb).g;
        assert.equal(added.nodes.at(-1).name,edit.name);
        assert.equal(added.skins[0].joints.length,g.skins[0].joints.length+1);
        // Present the new rig as a separate legacy fixture. Drafts remain immutable.
        const other="anchor",folder=join(dir,other),seed=join(folder,"revs",rev);
        mkdirSync(seed,{recursive:true});
        const info=JSON.parse(readFileSync(join(character,"character.json")));
        writeFileSync(join(folder,"character.json"),JSON.stringify({...info,id:other}));
        writeFileSync(join(seed,"model.glb"),glb);
        const digest=hash("sha256",glb);
        writeFileSync(join(seed,"rev.json"),JSON.stringify({id:rev,parent:null,
          inputs:{script:"test",scriptHash:"sha256:"+digest},outputs:{glb:"sha256:"+digest}}));
        const remove={op:"remove",from:edit.name};
        const result=await jobs.startRig({id:other,rev,model:digest,edit:remove}).completion;
        assert.equal(result.record.state,"done",JSON.stringify(result.record));
        const lineage=JSON.parse(readFileSync(join(folder,"revs",".drafts",result.record.revision,"rev.json")));
        assert.deepEqual(lineage.inputs.edit,remove);
        assert.equal(lineage.inputs.glb,"sha256:"+digest);
        assert.deepEqual(lineage.clips,meta.clips);
        const restored=geometry(result.glb).g;
        assert.deepEqual(restored.nodes,g.nodes);
        assert.deepEqual(restored.skins[0].joints,g.skins[0].joints);
        assert.deepEqual(readFileSync(join(seed,"model.glb")),glb);
        console.log("removed",edit.name,lineage.clips,"9 poses each within 1e-6");
      }
      if(edit.op==="chain") {
        const result=geometry(glb),skin=result.g.skins[0];
        const selected=strandInterior(positions,indices,faces);
        assert.equal(selected.size,1516);
        const moved=new Set(Array.from(selected,i=>positions.slice(i*3,i*3+3).join()));
        const mask=new Set(faces);
        for(let i=0;i<indices.length;i++) if(!mask.has(Math.floor(i/3)))
          assert(!moved.has(positions.slice(3*indices[i],3*indices[i]+3).join()));
        const used=new Map(),original=new Set(),mixed=new Set();
        for(let k=0;k<data[WEIGHTS_0].length;k++) {
          const w=result.data[WEIGHTS_0][k],j=result.data[JOINTS_0][k];
          if(!edit.reweight || !selected.has(k>>2)) {
            assert.equal(w,data[WEIGHTS_0][k]);
            assert.equal(j,data[JOINTS_0][k]);
          } else {
            if(data[WEIGHTS_0][k]) original.add(g.nodes[g.skins[0].joints[data[JOINTS_0][k]]].name);
            if(w) {
              if(j<skin.joints.length-4) {
                assert.ok(Array.from(data[JOINTS_0].slice(k&~3,(k&~3)+4)).includes(j));
                mixed.add(k>>2);
                continue;
              }
              used.set(j,(used.get(j)??0)+1);
            }
          }
        }
        if(edit.reweight) {
          console.log(selected.size,"vertices",mixed.size,"feathered",original,used);
          assert(mixed.size>0 && mixed.size<selected.size);
          assert.equal(used.size,4);
          const settings={joints:Array.from({length:edit.count},(_,i)=>edit.prefix+(i+1)),lengths:edit.points.slice(1).map((p,i)=>
            Math.hypot(...p.map((x,k)=>x-edit.points[i][k]))),stiffness:950,damping:32,gravity:2,
            strandRadius:.04,colliders:["Head","L_Upperarm","R_Upperarm","Spine02","NeckTwist01"]
              .map(bone=>({bone,offset:[0,0,0],radius:.08}))};
          const spring=review(ctx,record,false,settings).lineage.spring;
          await checkExports(spring);
          assert.deepEqual(original,new Set(["Head","Tie","Curl"]));
        }
        const bind=result.data[skin.inverseBindMatrices];
        const centres=[];
        for(let i=bind.length-edit.count*16;i<bind.length;i+=16) {
          centres.push([0,4,8].map(j=>-(bind[i+j]*bind[i+12]+bind[i+j+1]*bind[i+13]+bind[i+j+2]*bind[i+14])));
        }
        console.log(faces.length,"selected triangles",centres);
        assert(Math.hypot(...centres[0].map((x,i)=>x-chain.base[i]))<1e-6);
        assert.ok(centres.at(-1)[0]<-0.05 && centres.at(-1)[1]<centres[0][1]);
      }
    }
    }
  } finally { jobs.close(); }
} finally { rmSync(dir,{recursive:true,force:true}); }
