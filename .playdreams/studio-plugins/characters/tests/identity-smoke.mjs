import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { readFileSync,writeFileSync,rmSync } from "node:fs";
import { join } from "node:path";
import { geometry } from "../server/inspect.mjs";
import { tagForBlender } from "../server/topology.mjs";

const [, ,blender,path]=process.argv;
const root=makeTempDir("parts-identity-");
try {
  for (const name of ["original","coincident","duplicate"]) {
    const bytes=readFileSync(path);
    const {g,data}=geometry(bytes);
    const [p]=g.meshes[0].primitives;
    const indices=data[p.indices];
    const first=indices.slice(0,3);
    let offset=3;
    while (offset<indices.length && indices.slice(offset,offset+3).some(i=>first.includes(i))) offset+=3;
    if (offset===indices.length) throw Error("Need disjoint triangles");
    if (name==="duplicate") indices.set(first,offset);
    if (name==="coincident") {
      // Include skin and normals so both triangles remain coincident at import.
      for (const accessor of Object.values(p.attributes)) {
        const values=data[accessor], width=values.length/g.accessors[accessor].count;
        first.forEach((i,k)=>values.copyWithin(width*indices[offset+k],width*i,width*(i+1)));
      }
    }
    const {glb,mapping}=tagForBlender(bytes);
    writeFileSync(join(root,name+".glb"),glb);
    writeFileSync(join(root,name+".json"),JSON.stringify({mapping,other:offset/3}));
  }
  const result=spawnSync(blender,["--background","--factory-startup","--python-exit-code","1",
    "--python",join(import.meta.dirname,"identity-smoke.py"),"--",root],{stdio:"inherit"});
  if (result.error) throw result.error;
  if (result.status!==0) throw Error("Blender identity check failed");
} finally {
  rmSync(root,{recursive:true,force:true});
}
