import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bakeFace } from "../server/exporters/face.mjs";
import { selectExporter } from "../server/exporters/index.mjs";
import { tintSnapshot } from "../server/manifest.mjs";
import { atlasFixture, movingAtlasFixture, exportFox, morphFixture, splitHeadFixture } from "./builders.mjs";

// Inject Khronos validateBytes from a separate test host. Never load it in the plugin.
export async function validateExports(validateBytes) {
  const fox=exportFox(readFileSync(new URL("../fixtures/fox/revs/r0-legacy/model.glb",import.meta.url)));
  const baked=bakeFace(splitHeadFixture(undefined,true),{
    clip:{name:"Greeting",dur:10,fps:100,visemes:[[1,"aa"]],blinks:[]},
    keys:[{time:0,weights:{jawOpen:0},head:{nod:20,turn:0,tilt:0}}]
  });
  const atlas=bakeFace(atlasFixture(),{
    clip:{name:"Blink",dur:1,fps:100,visemes:[],blinks:[.5]},
    keys:[{time:0,weights:{},head:{nod:0,turn:0,tilt:0}}]
  });
  const moving=movingAtlasFixture();
  const greeting=bakeFace(moving.bytes,moving.take);
  const failures=[];
  for (const [engine,profile] of [["web","web-three"],["godot","godot4"],["unity","unity"]]) {
    const ctx={config:{engine},paths:{exportRoots:{[profile]:resolve("unused",profile)}}};
    const {adapter}=selectExporter(ctx);
    for (const [character,glb] of [["greeting",greeting],["atlas",atlas],["baked",baked],["fox",fox],["face",morphFixture()],["head",splitHeadFixture()],["turn",splitHeadFixture(undefined,true)]]) {
      const sha=hash("sha256",glb);
      const snapshot=tintSnapshot({glb,decision:"apr_"+"a".repeat(24),args:{
        character,revision:"r1-"+sha,outfitRev:sha,format:"uncompressed-v1",
        output:"sha256:"+sha,expectedManifest:null}});
      const files=await adapter.build(snapshot);
      const entry=JSON.parse(files.get("manifest.json")).characters[character];
      const uri=entry.files.default.path;
      const bytes=files.get(uri);
      assert.deepEqual(bytes,glb);
      const {issues}=await validateBytes(bytes,{uri,maxIssues:0});
      const {numErrors,numWarnings,messages}=issues;
      const warnings=messages.filter(m=>m.severity===1).map(m=>m.code+" "+m.pointer).sort();
      console.log(profile,character,numErrors,"errors",numWarnings,"warnings",warnings);
      const expected=character==="fox" ?
        ["NODE_SKINNED_MESH_LOCAL_TRANSFORMS /nodes/69","NODE_SKINNED_MESH_NON_ROOT /nodes/69"] : [];
      if (numErrors || numWarnings!==expected.length || warnings.some((w,i)=>w!==expected[i]))
        failures.push({profile,character,messages:messages.filter(m=>m.severity<=1)});
    }
  }
  assert.deepEqual(failures,[]);
}
