import { DEFAULT_PARTS_PALETTE } from "../client/segment.js";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "../plugin.mjs";
import { resolve } from "node:path";
import { exportTarget, selectExporter } from "../server/exporters/index.mjs";

test("config selects a profile and overrides never inherit another destination", () => {
  const exportRoots = {"web-three":resolve("a"),godot4:resolve("b"),unity:resolve("c")};
  const ctx = {config:{engine:"web"},paths:{exportRoots}};
  const adapter = {preview:async()=>[],build:async()=>new Map()};
  const adapters = new Map([["godot4",adapter]]);
  for (const [engine,profile] of [["web","web-three"],["godot","godot4"],["unity","unity"]]) {
    ctx.config.engine = engine;
    assert.deepEqual(exportTarget(ctx),{engine,profile,root:exportRoots[profile]});
  }
  assert.equal(selectExporter(ctx,adapters,"godot4").adapter,adapter);
  assert.equal(exportTarget(ctx).root,exportRoots.unity);
  assert.throws(()=>selectExporter(ctx,adapters),/unavailable/);
  assert.throws(()=>exportTarget(ctx,"../a"),/Unknown/);
  exportRoots.godot4 = "relative";
  assert.throws(()=>exportTarget(ctx,"godot4"),/Missing/);
  assert.throws(()=>exportTarget({paths:{}}),/Unknown/);
});

test("settings authenticate and disclose only the selected project-relative destination", () => {
  let read;
  const projectRoot = resolve("project");
  const exportRoots = {"web-three":resolve(projectRoot,"public","characters"),
    godot4:resolve(projectRoot,"characters"),unity:resolve(projectRoot,"Assets","Characters")};
  const config = {engine:"web",other:"private"};
  register({paths:{characters:projectRoot,projectRoot,exportRoots},config,
    auth:{checkRequest:req=>({ok:req.allowed})},
    routes:{get(name,handler){if(name==="settings") read=handler;}}});
  assert.throws(()=>read({}),/Access denied/);
  const req = {allowed:true};
  assert.equal(read(req,new URLSearchParams("profile=unity")),null);
  for(const [id,engine,exportPath] of [["web","Web","public/characters"],["godot","Godot 4","characters"],
    ["unity","Unity","Assets/Characters"],["unknown",null,null]]) {
    config.engine=id;
    assert.deepEqual(read(req),{ok:true,engine,exportPath,swatches:[],autoPartsPalette:[...DEFAULT_PARTS_PALETTE]});
  }
  config.engine="unity";
  for(const root of [undefined,"relative",projectRoot,resolve("project-other")]) {
    exportRoots.unity=root;
    assert.deepEqual(read(req),{ok:true,engine:"Unity",exportPath:null,swatches:[],autoPartsPalette:[...DEFAULT_PARTS_PALETTE]});
  }
});

import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { tintSnapshot } from "../server/manifest.mjs";
import { inspectGlb } from "../server/inspect.mjs";
import { exportFox, fixture, morphFixture } from "./builders.mjs";

const {adapter}=selectExporter({config:{engine:"web"},paths:{exportRoots:{"web-three":resolve("unused")}}});
const sha=b=>hash("sha256",b);
function reviewed(glb,character="fox",previous=null) {
  return {glb,decision:"apr_"+"a".repeat(24),args:{character,revision:"r1-"+sha("revision"),
    outfitRev:sha("outfit"),format:"uncompressed-v1",output:"sha256:"+sha(glb),
    expectedManifest:previous===null ? null : sha(previous)}};
}

for (const [engine,profile,hint] of [["web","web-three"],["godot","godot4",/res:\/\//],["unity","unity",/glTFast/]]) {
  test(profile+" round trips named clips, morph targets and local socket transforms",async()=>{
    const ctx={config:{engine},paths:{exportRoots:{[profile]:resolve("unused",profile)}}};
    const {adapter,target}=selectExporter(ctx);
    assert.equal(target.root,ctx.paths.exportRoots[profile]);
    const source=readFileSync(new URL("../fixtures/fox/revs/r0-legacy/model.glb",import.meta.url));
    assert.throws(()=>tintSnapshot(reviewed(source)),/Unsupported GLB/);
    const fox=exportFox(source);
    const snapshot=tintSnapshot(reviewed(fox));
    const messages=await adapter.preview(snapshot);
    if (hint) assert(messages.some(m=>hint.test(m.message)));
    assert(!messages.some(m=>m.severity==="warning" && /skin quality/.test(m.message)));
    const files=await adapter.build(snapshot);
    assert.deepEqual(files,await adapter.build(snapshot));
    assert.equal(files.size,2);
    const first=files.get("manifest.json");
    const manifest=JSON.parse(first);
    assert.equal(manifest.prevHash,null);
    assert.equal(manifest.characters.fox.clips[11],"AnimalArmature|Walk");
    assert.deepEqual(files.get("fox/fox."+sha(fox)+".glb"),fox);
    assert.deepEqual(manifest.characters.fox.files.default.decoders,[]);
    const face=morphFixture();
    assert.equal(inspectGlb(face).vertices,3);
    const next=tintSnapshot(reviewed(face,"face",first),first);
    assert.match((await adapter.preview(next))[0].message,/1 morph/);
    const output=await adapter.build(next);
    const updated=JSON.parse(output.get("manifest.json"));
    assert.deepEqual(updated.characters.fox,manifest.characters.fox);
    assert.equal(updated.prevHash,"sha256:"+sha(first));
    const bytes=output.get(updated.characters.face.files.default.path);
    assert.deepEqual(bytes,face);
    const doc=JSON.parse(bytes.toString("utf8",20,20+bytes.readUInt32LE(12)));
    assert.deepEqual(doc.meshes[0].extras.targetNames,["jawOpen"]);
    assert.deepEqual(doc.nodes[1],{name:"socket_head",translation:[0,1,0],rotation:[0,0.6,0,0.8]});
    assert.doesNotMatch(output.get("manifest.json").toString(),/web-three|unity|godot|unused/);
  });
}

test("Unity warns when a second weight set exceeds default skin quality",async()=>{
  const bin=Buffer.alloc(84);
  bin.writeFloatLE(1,12);
  bin.writeFloatLE(1,28);
  for(let i=0;i<3;i++) {
    bin.set([0,1,2,3],36+i*4);
    bin.set([51,51,51,51],48+i*4);
    bin.set([4,0,0,0],60+i*4);
    bin.set([51,0,0,0],72+i*4);
  }
  const glb=fixture({
    animations:undefined,skins:[{joints:[1,2,3,4,5],skeleton:1}],
    nodes:[{mesh:0,skin:0},{name:"Root",children:[2,3,4,5]},
      {name:"Arm"},{name:"Arm"},{name:"Leg"},{name:"Head"}],
    meshes:[{primitives:[{attributes:{POSITION:0,JOINTS_0:1,WEIGHTS_0:2,JOINTS_1:3,WEIGHTS_1:4}}]}],
    bufferViews:[0,36,48,60,72].map(byteOffset=>({buffer:0,byteOffset,byteLength:byteOffset?12:36,target:34962})),
    accessors:[{bufferView:0,count:3,type:"VEC3",componentType:5126,min:[0,0,0],max:[1,1,0]},
      ...[1,2,3,4].map(bufferView=>({bufferView,count:3,type:"VEC4",componentType:5121,normalized:bufferView%2===0}))]
  },bin);
  const snapshot=tintSnapshot(reviewed(glb));
  const ctx={config:{engine:"unity"},paths:{exportRoots:{unity:resolve("unused")}}};
  const warnings=(await selectExporter(ctx).adapter.preview(snapshot)).filter(m=>m.severity==="warning");
  assert(warnings.some(m=>/only 4 influences/.test(m.message)));
  assert(warnings.some(m=>/Duplicate bone/.test(m.message)));
  assert(!(await adapter.preview(snapshot)).some(m=>/skin quality/.test(m.message)));
});

test("invalid bindings, untrusted previous bytes and nonportable outputs fail closed",async()=>{
  const glb=morphFixture();
  for (const id of ["../foo","con","__proto__","a/b","constructor"])
    assert.throws(()=>tintSnapshot(reviewed(glb,id)));
  for (const bad of [Buffer.from("{}"),Buffer.from("invalid")]) {
    assert.throws(()=>tintSnapshot(reviewed(glb),bad));
    assert.throws(()=>tintSnapshot(reviewed(glb,"fox",bad),bad));
  }
  for (const bad of [fixture({extensionsUsed:["EXT_meshopt_compression"]}),
    fixture({images:[{uri:"external.png"}]}),glb.subarray(0,60)])
    assert.throws(()=>tintSnapshot(reviewed(bad)));
  for (const mutate of [
    e=>e.files.default.path="../path",e=>e.files.default.path=e.files.default.path.replaceAll("fox","dog"),
    e=>e.files.default.decoders.push("draco"),e=>e.engine="web",e=>e.clips.push("extra"),
    e=>e.approval="missing",e=>e.outfitRev="mutable"
  ]) {
    const s=tintSnapshot(reviewed(glb));
    mutate(s.manifest.characters.fox);
    await assert.rejects(adapter.build(s));
  }
  const s=tintSnapshot(reviewed(glb));
  s.glbs.get(sha(glb))[0]=0;
  await assert.rejects(adapter.build(s));
  await assert.rejects(adapter.preview(s));
});

import { loadCharacter } from "../server/exporters/load-character.mjs";

test("flagged web consumer resolves the exported default tier relative to the manifest",async()=>{
  const snapshot=tintSnapshot(reviewed(morphFixture()));
  const files=await adapter.build(snapshot);
  const base=new URL("https://example.test/demo/characters/manifest.json");
  const request=async(url,options)=>{
    assert.equal(url,base);
    assert.equal(options.cache,"no-store");
    return new Response(files.get("manifest.json"));
  };
  const loader={loadAsync:url=>url};
  assert.equal(await loadCharacter("fox","default",loader,base,request),
    new URL(snapshot.manifest.characters.fox.files.default.path,base).href);
  await assert.rejects(loadCharacter("missing","default",loader,base,request),/Unsupported/);
});

test("Unity catalog package binds the active default prefabs in a v1 snapshot",async()=>{
  const {files}=await import("../pack.mjs");
  const base="engines/unity/com.playdreams.characters/";
  function source(name){
    assert(files.includes(base+name));
    return readFileSync(new URL("../"+base+name,import.meta.url),"utf8");
  }
  const pkg=JSON.parse(source("package.json"));
  assert.equal(pkg.name,"com.playdreams.characters");
  assert(pkg.dependencies["com.unity.nuget.newtonsoft-json"]);
  const editor=JSON.parse(source("Editor/PlayDreams.Characters.Editor.asmdef"));
  const runtime=JSON.parse(source("Runtime/PlayDreams.Characters.asmdef"));
  assert.deepEqual(editor.includePlatforms,["Editor"]);
  assert.deepEqual(editor.references,[runtime.name]);
  assert.match(source("Runtime/CharacterCatalog.cs.meta"),/^guid: [a-f0-9]{32}$/m);
  const catalog=source("Runtime/CharacterCatalog.cs");
  assert.doesNotMatch(catalog,/UnityEditor|Newtonsoft/);
  assert.match(catalog,/class CharacterCatalog : ScriptableObject/);
  assert.match(catalog,/public GameObject prefab;/);
  const script=source("Editor/CharacterImporter.cs");
  for (const token of ['"-characterFbx"','Path.ChangeExtension(source, ".fbx")',
    'Verify(source, File.ReadAllText(source + ".sha256").Trim())']) assert(script.includes(token));
  const ctx={config:{engine:"unity"},paths:{exportRoots:{unity:resolve("Assets","Heroes")}}};
  const model=morphFixture();
  const output=await selectExporter(ctx).adapter.build(tintSnapshot(reviewed(model,"face")));
  const entry=JSON.parse(output.get("manifest.json")).characters.face;
  assert.equal(entry.files.default.path,"face/face."+sha(model)+".glb");
  assert.deepEqual(output.get(entry.files.default.path),model);
  for(const token of ['manifest["characters"]','entry["files"]["default"]','file["sha256"]',
    'id + "/" + id + "." + sha + ".glb"','file["path"] != relative','SHA256.Create()',
    'digest != sha','AssetDatabase.LoadAssetAtPath<GameObject>(source)','public static void ImportBatch()',
    'AssetDatabase.SaveAssetIfDirty(catalog)']) assert(script.includes(token),token);
  for(const field of ["rev","outfitRev","clips"]){
    assert(Object.hasOwn(entry,field));
    assert(script.includes('entry["'+field+'"]'));
  }
});

test("Unity rig preview preserves the neutral spring fields on a scene copy",async()=>{
  const {files}=await import("../pack.mjs");
  function source(path){
    const file="engines/unity/com.playdreams.characters/"+path;
    assert(files.includes(file));
    return readFileSync(new URL("../"+file,import.meta.url),"utf8");
  }
  const component=source("Runtime/CharacterSpring.cs");
  assert.match(source("Runtime/CharacterSpring.cs.meta"),/^guid: [a-f0-9]{32}$/m);
  assert.match(component,/class CharacterSpring : MonoBehaviour/);
  assert.doesNotMatch(component,/UnityEditor|Newtonsoft/);
  const schema=JSON.parse(readFileSync(new URL("../schemas/spring.json",import.meta.url)));
  function fields(name,properties){
    const body=component.split("class "+name)[1].split("}")[0];
    const types={string:"string",number:"float",object:"Sphere"};
    for(const [key,value] of Object.entries(properties)){
      const type=value.items ? types[value.items.type]+"[]" : types[value.type];
      assert(body.includes("public "+type+" "+key+";"),key);
    }
  }
  fields("Settings",schema.properties);
  fields("Sphere",schema.properties.colliders.items.properties);
  const editor=source("Editor/CharacterImporter.cs");
  const preview=editor.split("public static void PreviewRig()")[1].split("static List<")[0];
  assert.doesNotMatch(preview,/CreateAsset|SaveAsset|SetDirty/);
  for(const token of ['ReadModels(path, false, true','spring["parent"] != model.revision',
    'spring["glb"] != "sha256:" + model.sha256','data.ToObject<CharacterSpring.Settings>()',
    'child?.Type == JTokenType.Null','CreatePreview(model.prefab, assignments)','Instantiate(prefab)','Undo.AddComponent<CharacterSpring>(instance)','component.settings = settings'])
    assert(preview.includes(token),token);
  assert(editor.includes('((bool?)manifest["draft"] ?? false) != preview'));
  for(const text of [component,editor]){
    let depth=0;
    for(const brace of text.match(/[{}]/g)) assert((depth+=brace==="{"?1:-1)>=0);
    assert.equal(depth,0);
  }
});

test("Unity draft Avatar uses saved names and imported local rest transforms on both preview paths",()=>{
  const script=readFileSync(new URL("../engines/unity/com.playdreams.characters/Editor/CharacterImporter.cs",import.meta.url),"utf8");
  assert.equal(script.split("CreatePreview(model.prefab, assignments)").length-1,2);
  for(const token of ['entries[model.id]["humanoid"] as JArray','if (assignments != null)',
    'AttachAvatar(instance, assignments)','GetComponentsInChildren<Transform>(true)','!names.Add(joint.name)',
    'position = joint.localPosition','rotation = joint.localRotation','scale = joint.localScale',
    'row["node"]?.Type == JTokenType.Null','slot = (string)row["slot"]','name = (string)row["name"]',
    '!names.Contains(name)','!used.Add(name)','humanName = slot, boneName = name','HumanTrait.BoneName',
    'HumanTrait.RequiredBone(i)','AvatarBuilder.BuildHumanAvatar(instance','!avatar.isValid || !avatar.isHuman',
    'animator.avatar = avatar']) assert(script.includes(token),token);
  assert(script.indexOf("HumanTrait.RequiredBone")<script.indexOf("AvatarBuilder.BuildHumanAvatar"));
  assert(script.indexOf("!avatar.isHuman")<script.indexOf("animator.avatar = avatar"));
});

test("Godot post-import source matches the packaged v1 snapshot layout",async()=>{
  const path="engines/godot/addons/playdreams_characters/character_import.gd";
  const {files}=await import("../pack.mjs");
  assert(files.includes(path));
  const script=readFileSync(new URL("../"+path,import.meta.url),"utf8");
  assert.match(script,/^@tool\nextends EditorScenePostImport\n/);
  assert(script.includes("func _post_import(scene: Node) -> Object:"));
  assert(script.includes("var folder := source.get_base_dir()"));
  assert(script.includes("var root := folder.get_base_dir()"));
  assert(script.includes('root.path_join("manifest.json")'));
  assert(!script.includes("res://"));
  const ctx={config:{engine:"godot"},paths:{exportRoots:{godot4:resolve("Art","Heroes")}}};
  const model=morphFixture();
  const output=await selectExporter(ctx).adapter.build(tintSnapshot(reviewed(model,"face")));
  const entry=JSON.parse(output.get("manifest.json")).characters.face;
  assert.equal(entry.files.default.path,"face/face."+sha(model)+".glb");
  assert(script.includes('model.get("path") != relative_path'));
  assert(script.includes("FileAccess.get_sha256(source)"));
  assert(script.includes('model.get("sha256") != digest'));
  for(const field of ["rev","outfitRev","clips"]){
    assert(Object.hasOwn(entry,field));
    assert(script.includes('entry["'+field+'"]'));
  }
  assert.deepEqual([...script.matchAll(/scene\.set_meta\("playdreams_(\w+)"/g)].map(m=>m[1]),
    ["character","revision","outfit","sha256","clips","eye_atlas","head_offset"]);
});

test("Unity FBX staging validates the canonical GLB and adds a checked companion",async()=>{
  const ctx={config:{engine:"unity"},paths:{exportRoots:{unity:resolve("unused")}}};
  const {adapter}=selectExporter(ctx);
  const model=morphFixture();
  const snapshot=tintSnapshot(reviewed(model,"face"));
  const base=await adapter.build(snapshot);
  const fbx=Buffer.concat([Buffer.from("Kaydara FBX Binary  \0\x1a\0"),Buffer.alloc(4)]);
  let calls=0;
  ctx.blenderRun=async(name,{glb})=>{
    calls++;
    assert.equal(name,"export_fbx");
    assert.deepEqual(glb,model);
    glb.fill(0);
    return fbx;
  };
  const path="face/face."+sha(model)+".fbx";
  assert.deepEqual(await adapter.buildFbx(snapshot,ctx),
    new Map([...base,[path,fbx],[path+".sha256",Buffer.from(sha(fbx)+"\n")]]));
  await assert.rejects(adapter.buildFbx(snapshot,{blenderRun:async()=>model}),/Invalid binary FBX/);
  snapshot.glbs.get(sha(model)).fill(0);
  await assert.rejects(adapter.buildFbx(snapshot,ctx),/changed GLB/);
  assert.equal(calls,1);
});

import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { prepare, install, review } from "../server/registration.mjs";
import { defaults, rigSettings } from "../server/rig-map.mjs";

test("saved humanoid slots resolve against baked joint indices on every profile",async t=>{
  const characters=makeTempDir("humanoid-export-");
  t.after(()=>rmSync(characters,{recursive:true,force:true}));
  cpSync(new URL("../fixtures/fox",import.meta.url),resolve(characters,"fox"),{recursive:true});
  const file=resolve(characters,"fox/character.json");
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file)),kind:"biped"}));
  const source=readFileSync(resolve(characters,"fox/revs/r0-legacy/model.glb")),glb=exportFox(source);
  // Swap equal-length joint names to simulate a changed index for Back.
  const body=glb.indexOf('"Body"'),back=glb.indexOf('"Back"');
  glb.write('"Back"',body);
  glb.write('"Body"',back);
  const edit={op:"normalize",selection:"sel-"+"0".repeat(36),digest:sha("selection")};
  const job={id:"j-"+sha("map").slice(0,32),action:"edit_rig",state:"done",char:"fox",baseRev:"r0-legacy",
    createdAt:new Date().toISOString(),params:{model:sha(source),edit},outputHash:sha(glb)};
  const {rev}=await prepare(characters,job,{glb,sha256:job.outputHash});
  job.revision=rev.id;
  install(characters,job,rev,glb,()=>true);
  const map=defaults(await rigSettings(characters,"fox",job.baseRev));
  map.humanoid.find(b=>b.slot==="Head").node=null;
  map.humanoid.find(b=>b.slot==="Spine").node=3;
  const saved=await rigSettings(characters,"fox",job.baseRev,{map,previous:null},()=>true);
  for(const profile of ["web-three","godot4","unity"]) {
    const {adapter}=selectExporter({paths:{exportRoots:{[profile]:characters}}},undefined,profile);
    const files=await adapter.buildRig({characters},job);
    const entry=JSON.parse(files.get("manifest.json")).characters.fox;
    assert.equal(entry.sourceMapSha256,saved.mapSha);
    assert.deepEqual(entry.humanoid,map.humanoid.map(({slot})=>slot==="Spine" ?
      {slot,node:2,name:"Back"} : {slot,node:null,name:null}));
  }
  // Exercise all slot names with distinct fixture joints, without assuming humanoid anatomy.
  const joints=saved.tree.slice(0,22);
  const full={...map,humanoid:map.humanoid.map(({slot},i)=>({slot,node:joints[i].node}))};
  await rigSettings(characters,"fox",job.baseRev,{map:full,previous:saved.mapSha},()=>true);
  const {adapter}=selectExporter({paths:{exportRoots:{unity:characters}}},undefined,"unity");
  const files=await adapter.buildRig({characters},job);
  const rows=JSON.parse(files.get("manifest.json")).characters.fox.humanoid;
  const limbs=["Shoulder","UpperArm","LowerArm","Hand","UpperLeg","LowerLeg","Foot","Toes"];
  assert.deepEqual(rows.map(b=>b.slot),["Hips","Spine","Chest","UpperChest","Neck","Head",
    ...["Left","Right"].flatMap(side=>limbs.map(part=>side+part))]);
  assert.deepEqual(rows.map(b=>b.name),joints.map(b=>b.name));
});

test("weight-only drafts preserve baked skins and load without a spring or hand catalog",async t=>{
  const characters=makeTempDir("weight-export-");
  t.after(()=>rmSync(characters,{recursive:true,force:true}));
  cpSync(new URL("../fixtures/fox",import.meta.url),resolve(characters,"fox"),{recursive:true});
  const source=readFileSync(resolve(characters,"fox/revs/r0-legacy/model.glb")),glb=exportFox(source);
  const paths={characters},brush={selection:"sel-"+"0".repeat(36),digest:sha("selection")};
  for(const edit of [{...brush,op:"paint",bone:"Back",strength:.35},{...brush,op:"smooth"},{...brush,op:"normalize"}]) {
    const job={id:"j-"+sha(edit.op).slice(0,32),action:"edit_rig",state:"done",char:"fox",baseRev:"r0-legacy",
      createdAt:new Date().toISOString(),params:{model:sha(source),edit},outputHash:sha(glb)};
    const {rev}=await prepare(characters,job,{glb,sha256:job.outputHash});
    job.revision=rev.id;
    install(characters,job,rev,glb,()=>true);
    for(const profile of ["web-three","godot4","unity"]) {
      const {adapter}=selectExporter({paths:{exportRoots:{[profile]:characters}}},undefined,profile);
      await assert.rejects(adapter.buildRig(paths,job,"r2-"+sha("other")),/stale/);
      const files=await adapter.buildRig(paths,job),manifest=JSON.parse(files.get("manifest.json"));
      const entry=manifest.characters.fox;
      assert.equal(manifest.draft,true);
      assert.equal(entry.rev,rev.id);
      assert.equal(entry.spring,null);
      assert.equal(entry.humanoid,undefined);
      assert.deepEqual(entry.clips,rev.clips);
      assert.equal(entry.files.default.sha256,sha(glb));
      assert.deepEqual(files.get(entry.files.default.path),glb);
      if(profile==="web-three") {
        const model={animations:rev.clips};
        assert.equal(await loadCharacter("fox","default",{loadAsync:async()=>model},
          "https://example.test/manifest.json",async()=>Response.json(manifest)),model);
      }
    }
  }
});

test("all profiles pin the reviewed spring child and preserve the complete skinned draft",async t=>{
  const characters=makeTempDir("rig-export-");
  t.after(()=>rmSync(characters,{recursive:true,force:true}));
  cpSync(new URL("../fixtures/fox",import.meta.url),resolve(characters,"fox"),{recursive:true});
  const source=readFileSync(resolve(characters,"fox/revs/r0-legacy/model.glb"));
  const glb=exportFox(source),points=[0,1,2,3].map(y=>[0,y,0]);
  const edit={op:"chain",reweight:true,parent:"Back",prefix:"Tail",count:3,points,base:points[0],
    selection:"sel-"+"0".repeat(36),digest:sha("selection")};
  const job={id:"j-"+"1".repeat(32),action:"edit_rig",state:"done",char:"fox",baseRev:"r0-legacy",
    createdAt:new Date().toISOString(),params:{model:sha(source),edit},outputHash:sha(glb)};
  const {rev}=await prepare(characters,job,{glb,sha256:job.outputHash});
  job.revision=rev.id;
  install(characters,job,rev,glb,()=>true);
  const paths={characters},settings={joints:["Tail1","Tail2","Tail3"],lengths:[1,1,1],
    gravity:2,stiffness:950,damping:32,strandRadius:.01,colliders:[{bone:"Back",offset:[.1,.2,-.3],radius:.1}]};
  await assert.rejects(adapter.buildRig(paths,job),/Missing/);
  const spring=review({paths},job,false,settings).lineage.spring;
  for (const profile of ["web-three","godot4","unity"]) {
    const {adapter}=selectExporter({paths:{exportRoots:{[profile]:characters}}},undefined,profile);
    const files=await adapter.buildRig(paths,job,spring.id);
    const manifest=JSON.parse(files.get("manifest.json"));
    assert.equal(manifest.draft,true);
    const entry=manifest.characters.fox;
    if (profile==="web-three") {
      const loader={loadAsync:async()=>({})};
      const open=()=>loadCharacter("fox","default",loader,"https://example.test/manifest.json",
        async()=>Response.json(manifest));
      assert.deepEqual((await open()).spring,spring);
      entry.rev="r1-"+sha("different");
      await assert.rejects(open(),/Incompatible rig/);
      entry.rev=spring.parent;
    }
    assert.equal(entry.rev,spring.parent);
    assert.deepEqual(entry.spring,spring);
    assert.deepEqual(entry.clips,rev.clips);
    assert.equal(entry.files.default.sha256,sha(glb));
    assert.deepEqual(files.get(entry.files.default.path),glb);
  }
  const newer=review({paths},job,false,{...settings,gravity:3}).lineage.spring;
  await assert.rejects(adapter.buildRig(paths,job,spring.id),/stale/);
  writeFileSync(resolve(characters,"fox/revs/.drafts",rev.id,"model.glb"),source);
  await assert.rejects(adapter.buildRig(paths,job,newer.id),/Invalid rig/);
});

import { createRigPlayer } from "../server/exporters/web-rig.mjs";

test("web rig player refuses disconnected joints and missing body colliders before mixing",()=>{
  const a={isBone:true},b={isBone:true,parent:a},c={isBone:true,parent:a};
  const scene={getObjectByName:name=>({a,b,c})[name]};
  const settings={joints:["a","b","c"],lengths:[1,1,1]};
  const start=()=>createRigPlayer({}, {scene,spring:{settings}});
  assert.throws(start,/skeleton/);
  c.parent=b;
  settings.colliders=[{bone:"Head"}];
  assert.throws(start,/skeleton/);
});

import { splitHeadFixture } from "./builders.mjs";
test("split head shares the body skin and preserves independent weight animation",async()=>{
  const glb=splitHeadFixture();
  assert.deepEqual(inspectGlb(glb).clips,["Bob","Speak"]);
  for (const profile of ["web-three","godot4","unity"]) {
    const {adapter}=selectExporter({paths:{exportRoots:{[profile]:resolve("unused")}},config:{engine:"web"}},undefined,profile);
    const snapshot=tintSnapshot(reviewed(glb,"head"));
    const files=await adapter.build(snapshot);
    const entry=JSON.parse(files.get("manifest.json")).characters.head;
    assert.deepEqual(entry.clips,["Bob","Speak"]);
    assert.deepEqual(files.get(entry.files.default.path),glb);
  }
  for (const change of [d=>d.nodes[2].weights=[0,1],d=>d.animations[1].channels[0].target.node=1,d=>d.accessors.at(-1).count=2,
    d=>d.animations[1].samplers[0].input=d.accessors.length-1])
    assert.throws(()=>tintSnapshot(reviewed(splitHeadFixture(change))),/Unsupported GLB/);
});

import { atlasFixture, movingAtlasFixture } from "./builders.mjs";
import { bakeFace } from "../server/exporters/face.mjs";
import { eyeAtlasPixels, eyeAtlasPlayback } from "../client/eye-atlas.js";

import { eyeAtlasDriver } from "../client/face.js";

test("recorded lids meet at the cutoff in preview and baked Low frames",()=>{
  const capture={channels:["eyeBlinkLeft","eyeBlinkRight"],
    samples:[[1980,0,1],[2040,1,0],[4000,0,1],[4060,1,0],[4990,.9,0],[5000,.1,1]]};
  const clip={name:"Crossing",dur:5,fps:100,visemes:[],blinks:[],capture};
  const base={time:0,weights:{},head:{nod:0,turn:0,tilt:0}};
  const preview=eyeAtlasDriver(.5,()=>{});
  const glb=bakeFace(atlasFixture(),{clip,keys:[base]});
  const {nodes}=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)));
  const baked=eyeAtlasPlayback(nodes[2].extras.eyeAtlas.playback,()=>{});
  for(const frame of [201,403]) for(const [offset,bits] of [[-1,2],[0,3],[1,1]]) {
    const time=(frame+offset)/100;
    assert.equal(preview.seek(base,clip,time),bits);
    assert.equal(baked.seek(time),bits);
  }
  assert.equal(eyeAtlasDriver(.1,()=>{}).seek(base,clip,5),3);
});

test("Godot Low atlas source and snapshot preserve head-local playback",async()=>{
  const {files}=await import("../pack.mjs");
  function source(name) {
    const path="engines/godot/addons/playdreams_characters/"+name+".gd";
    assert(files.includes(path));
    return readFileSync(new URL("../"+path,import.meta.url),"utf8");
  }
  const post=source("character_import"),driver=source("eye_atlas");
  assert(post.indexOf("FileAccess.get_sha256(source)")<post.indexOf("_read_glb(source)"));
  for(const token of ['file.seek(12)','0x4e4f534a','"extras"), "eyeAtlas"','atlas.has("playback")',
    'scene.set_meta("playdreams_eye_atlas", atlas)']) assert(post.includes(token),token);
  assert.match(driver,/^extends RefCounted\n/);
  for(const token of ['scene.get_meta("playdreams_eye_atlas"', 'base.duplicate()','_open.get_data()',
    'tick / 100.0 > time','tick -= 1','_apply(int(_frames[tick]))','return _apply(0)',
    'for channel in 3:', 'lower % 2 == 1','_local.albedo_texture = _textures[bits]',
    'set_surface_override_material(0, _previous)']) assert(driver.includes(token),token);
  assert(driver.indexOf('_blend(pixels, _atlas["left"])')<driver.indexOf('_blend(pixels, _atlas["right"])'));
  const glb=bakeFace(atlasFixture(),{
    clip:{name:"Blink",dur:1,fps:100,visemes:[],blinks:[.5]},
    keys:[{time:0,weights:{},head:{nod:0,turn:0,tilt:0}}]
  });
  const ctx={config:{engine:"godot"},paths:{exportRoots:{godot4:resolve("unused")}}};
  const output=await selectExporter(ctx).adapter.build(tintSnapshot(reviewed(glb,"eyes")));
  const model=output.get(JSON.parse(output.get("manifest.json")).characters.eyes.files.default.path);
  assert.equal(model.readUInt32LE(16),0x4e4f534a);
  const {nodes,meshes}=JSON.parse(model.subarray(20,20+model.readUInt32LE(12)));
  const bound=nodes.filter(n=>n.extras?.eyeAtlas?.playback);
  assert.deepEqual(bound,[nodes[2]]);
  assert.equal(meshes[0].primitives[0].material,meshes[1].primitives[0].material);
  const atlas=bound[0].extras.eyeAtlas,open=new Uint8Array(16).fill(255);
  const changes=[],player=eyeAtlasPlayback(atlas.playback,bits=>changes.push([...eyeAtlasPixels(open,atlas,bits).slice(0,8)]));
  for(const time of [-1,.5,.51,2,.5]) player.seek(time);
  player.reset();
  const rest=[...open.slice(0,8)],closed=[126,104,90,255,40,20,10,255];
  assert.deepEqual(changes,[rest,closed,rest,closed,rest]);
  assert(open.every(byte=>byte===255));
});

test("Unity Low atlas retains Winks on the verified GLB and isolates each renderer",async()=>{
  const {files}=await import("../pack.mjs");
  function source(name) {
    const path="engines/unity/com.playdreams.characters/"+name;
    assert(files.includes(path));
    return readFileSync(new URL("../"+path,import.meta.url),"utf8");
  }
  const editor=source("Editor/CharacterImporter.cs"),driver=source("Runtime/CharacterEyeAtlas.cs");
  assert.match(source("Runtime/CharacterEyeAtlas.cs.meta"),/^guid: [a-f0-9]{32}$/m);
  assert.match(source("Runtime/CharacterCatalog.cs"),/public CharacterEyeAtlas.Binding eyeAtlas;/);
  assert.match(editor,/Verify\(source, sha\);\s+var document = ReadDocument\(source\);\s+var atlas = ReadAtlas\(document\);\s+var head = ReadHead\(document\);\s+if \(useFbx\)/);
  for(const token of ['Position = 12','0x4e4f534a','extras?["eyeAtlas"]','atlas?["playback"]',
    'node = i','track["frames"].ToObject<int[]>()','eyeAtlas = atlas']) assert(editor.includes(token),token);
  assert.doesNotMatch(driver,/Newtonsoft|UnityEditor/);
  for(const token of ['new Material(original)','open.GetPixels32()','tick / 100.0 > time','tick--',
    'Apply(data.frames[tick])','Open() => local ? Apply(0)','MidpointRounding.ToEven',
    'pixels.Length - (row.pixel / width + 1) * width + row.pixel % width','p.a)',
    'local.SetTexture(slot, textures[bits])','head.sharedMaterial = original','OnDestroy() => Release()'])
    assert(driver.includes(token),token);
  assert.match(driver,/Blend\(pixels, open.width, data.left\);[^;]+Blend\(pixels, open.width, data.right\);/);
  const glb=bakeFace(atlasFixture(),{
    clip:{name:"Winks",dur:2,fps:100,visemes:[],blinks:[1],capture:{
      channels:["eyeBlinkLeft","eyeBlinkRight"],samples:[[0,0,0],[200,1,0],[400,0,0],[600,0,1],[800,0,0]]}},
    keys:[{time:0,weights:{},head:{nod:0,turn:0,tilt:0}}]
  });
  const ctx={config:{engine:"unity"},paths:{exportRoots:{unity:resolve("Assets","Heroes")}}};
  const filesOut=await selectExporter(ctx).adapter.build(tintSnapshot(reviewed(glb,"eyes")));
  const entry=JSON.parse(filesOut.get("manifest.json")).characters.eyes.files.default;
  const model=filesOut.get(entry.path);
  assert.equal(sha(model),entry.sha256);
  const {nodes,meshes}=JSON.parse(model.subarray(20,20+model.readUInt32LE(12)));
  assert.equal(meshes[0].primitives[0].material,meshes[1].primitives[0].material);
  const atlas=nodes[2].extras.eyeAtlas;
  assert.equal(atlas.playback.name,"Winks");
  const open=new Uint8Array(16).fill(255);
  let first=open,second=open;
  const a=eyeAtlasPlayback(atlas.playback,bits=>first=eyeAtlasPixels(open,atlas,bits));
  const b=eyeAtlasPlayback(atlas.playback,bits=>second=eyeAtlasPixels(open,atlas,bits));
  b.seek(0);
  assert.deepEqual([.2,.6,1,1.08,.6].map(t=>a.seek(t)),[1,2,3,0,2]);
  assert.deepEqual([...first.slice(0,8)],[255,255,255,255,40,20,10,255]);
  assert.deepEqual([...Array(4).keys()].map(i=>4-(Math.floor(i/2)+1)*2+i%2),[2,3,0,1]);
  assert(open.every(byte=>byte===255));
  assert.deepEqual(second,eyeAtlasPixels(open,atlas,0));
  assert.equal(a.reset(),0);
  assert.deepEqual(first,second);
});

import { headOffsetDriver } from "../client/head-offset.js";

test("Godot retains the source joint and composes face motion on a fresh local pose",async()=>{
  const {files}=await import("../pack.mjs");
  const source=name=>{
    const path="engines/godot/addons/playdreams_characters/"+name+".gd";
    assert(files.includes(path));
    return readFileSync(new URL("../"+path,import.meta.url),"utf8");
  };
  const post=source("character_import"),driver=source("head_offset");
  for(const token of ['_record(document, "extras"), "headOffset"', 'joint in skin.get("joints"',
    'scene.set_meta("playdreams_head_offset", track)']) assert(post.includes(token),token);
  assert.match(driver,/^extends RefCounted\n/);
  for(const token of ['scene.get_meta("playdreams_head_offset"', 'track.get("node") != joint',
    'track.get("name") != take','samples.size() != duration * 100 + 1','q.length_squared()',
    'Quaternion(sample[0], sample[1], sample[2], sample[3])','_frames[i].slerp(',
    'set_bone_pose_rotation(_bone, (_base * offset).normalized())','set_bone_pose_rotation(_bone, _base)'])
    assert(driver.includes(token),token);
  assert.match(driver,/func seek[^]*reset\(\)[^]*evaluate_body\.call\(\)[^]*get_bone_pose_rotation\(_bone\)/);
  const ctx={config:{engine:"godot"},paths:{exportRoots:{godot4:resolve("unused")}}};
  const glb=bakeFace(splitHeadFixture(undefined,true),{
    clip:{name:"Greeting",dur:1,fps:100,visemes:[],blinks:[]},
    keys:[0,1].map(time=>({time,weights:{jawOpen:time},head:{nod:30*time,turn:0,tilt:0}}))
  });
  const output=await selectExporter(ctx).adapter.build(tintSnapshot(reviewed(glb,"greeting")));
  const model=output.get(JSON.parse(output.get("manifest.json")).characters.greeting.files.default.path);
  const {extras:{headOffset:track},nodes,skins}=JSON.parse(model.subarray(20,20+model.readUInt32LE(12)));
  assert.deepEqual([track.name,track.node,nodes[track.node].name,track.frames.length],["Greeting",3,"Rig_Head",101]);
  assert.equal(skins[nodes[2].skin].joints.indexOf(track.node),1);
  const angle=Math.PI/12,body=[0,Math.sin(angle),0,Math.cos(angle)];
  let pose=body;
  const player=headOffsetDriver(track,()=>pose,q=>pose=q);
  for(const seconds of [2,.5,.5,-1]){
    player.seek(seconds,()=>assert.deepEqual(pose,body));
    const x=angle*Math.max(0,Math.min(seconds,1));
    const expected=[body[3]*Math.sin(x),body[1]*Math.cos(x),-body[1]*Math.sin(x),body[3]*Math.cos(x)];
    assert(expected.every((v,i)=>Math.abs(pose[i]-v)<1e-6));
  }
  player.seek(1);
  player.reset();
  assert.deepEqual(pose,body);
});

test("Unity binds the verified head node and reflects local offsets before composition",async()=>{
  const {files}=await import("../pack.mjs");
  function source(name) {
    const path="engines/unity/com.playdreams.characters/"+name;
    assert(files.includes(path));
    return readFileSync(new URL("../"+path,import.meta.url),"utf8");
  }
  const editor=source("Editor/CharacterImporter.cs"),driver=source("Runtime/CharacterHeadOffset.cs");
  assert.match(source("Runtime/CharacterHeadOffset.cs.meta"),/^guid: [a-f0-9]{32}$/m);
  assert.match(source("Runtime/CharacterCatalog.cs"),/public CharacterHeadOffset.Binding headOffset;/);
  for(const token of ['extras?["headOffset"]','HasJoint(skins, node)','samples.Count != duration * 100 + 1',
    'Quaternion.Dot(rotation, rotation)','node = node, take = take','headOffset = head']) assert(editor.includes(token),token);
  assert.doesNotMatch(driver,/UnityEditor|Newtonsoft/);
  for(const token of ['track.take != take','track.node != node','target.IsChildOf(transform)',
    'new Quaternion(q.x, -q.y, -q.z, q.w)','new Quaternion(-q.x, -q.y, q.z, q.w)',
    'Quaternion.Slerp','joint.localRotation = (body * offset).normalized','joint.localRotation = body;',
    'OnDisable() => Restore()']) assert(driver.includes(token),token);
  assert.match(driver,/void Seek[^]*Restore\(\)[^]*evaluateBody\?\.Invoke\(\)[^]*body = joint.localRotation/);
  const glb=bakeFace(splitHeadFixture(undefined,true),{
    clip:{name:"Greeting",dur:1,fps:100,visemes:[],blinks:[]},
    keys:[0,1].map(time=>({time,weights:{jawOpen:time},head:{nod:30*time,turn:-15*time,tilt:20*time}}))
  });
  const ctx={config:{engine:"unity"},paths:{exportRoots:{unity:resolve("Assets","Heroes")}}};
  const output=await selectExporter(ctx).adapter.build(tintSnapshot(reviewed(glb,"greeting")));
  const entry=JSON.parse(output.get("manifest.json")).characters.greeting.files.default;
  const model=output.get(entry.path);
  assert.equal(sha(model),entry.sha256);
  const {extras:{headOffset:track},nodes,skins}=JSON.parse(model.subarray(20,20+model.readUInt32LE(12)));
  assert.deepEqual([track.node,skins[nodes[2].skin].joints.indexOf(track.node),track.name],[3,1,"Greeting"]);
  assert(track.frames.at(-1).every(v=>Math.abs(v)>.01));
  const body=[0,Math.sin(.3),0,Math.cos(.3)];
  for(const axis of [0,2]){
    const reflect=q=>q.map((v,i)=>i===axis||i===3?v:-v);
    const converted={...track,frames:track.frames.map(reflect)};
    let local=reflect(body),original=body;
    const player=headOffsetDriver(converted,()=>local,q=>local=q);
    const reference=headOffsetDriver(track,()=>original,q=>original=q);
    for(const seconds of [2,.535,.535,-1,.4]){
      reference.seek(seconds);
      player.seek(seconds,()=>assert.deepEqual(local,reflect(body)));
      assert(reflect(original).every((v,i)=>Math.abs(local[i]-v)<1e-6));
    }
    player.reset();
    assert.deepEqual(local,reflect(body));
  }
});

test("Low Greeting keeps the blink and mixed head motion synchronized over Turn in every profile",async()=>{
  const {bytes,take}=movingAtlasFixture();
  const glb=bakeFace(bytes,take);
  const read=model=>JSON.parse(model.subarray(20,20+model.readUInt32LE(12)));
  const source=read(bytes);
  const reference=read(bakeFace(splitHeadFixture(undefined,true),{
    ...take,keys:take.keys.map(k=>({...k,weights:{jawOpen:k.time}}))
  })).extras.headOffset;
  for(const [engine,profile] of [["web","web-three"],["godot","godot4"],["unity","unity"]]){
    const ctx={config:{engine},paths:{exportRoots:{[profile]:resolve("unused",profile)}}};
    const output=await selectExporter(ctx).adapter.build(tintSnapshot(reviewed(glb,"greeting")));
    const entry=JSON.parse(output.get("manifest.json")).characters.greeting.files.default;
    const model=output.get(entry.path);
    assert.equal(sha(model),entry.sha256);
    const {nodes,skins,animations,extras:{headOffset}}=read(model);
    assert.deepEqual(animations,source.animations);
    assert(animations.find(a=>a.name==="Turn").channels.some(c=>c.target.node===headOffset.node));
    assert.deepEqual(headOffset,reference);
    assert.equal(skins[nodes[2].skin].joints.indexOf(headOffset.node),1);
    const track=nodes[2].extras.eyeAtlas.playback;
    assert.deepEqual([track.name,track.dur,track.fps,track.frames.length],["Greeting",1,100,101]);
    let body=[0,0,0,1],pose=body,bits;
    const eyes=eyeAtlasPlayback(track,value=>bits=value);
    const head=headOffsetDriver(headOffset,()=>pose,value=>pose=value);
    let middle;
    for(const time of [0,.5,.5,1,.5]){
      head.seek(time,()=>{
        assert.deepEqual(pose,body);
        const halfAngle=Math.min(time,1-time)*Math.PI/6;
        pose=body=[0,Math.sin(halfAngle),0,Math.cos(halfAngle)];
      });
      eyes.seek(time);
      assert.equal(bits,time===.5?3:0);
      if(time===.5){
        assert.notDeepEqual(pose,body);
        middle??=pose;
        assert.deepEqual(pose,middle);
      }
    }
    eyes.reset();
    head.reset();
    assert.equal(bits,0);
    assert.deepEqual(pose,body);
  }
});
