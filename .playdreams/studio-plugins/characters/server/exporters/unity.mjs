import { glbExporter } from "./glb.mjs";
import { hash } from "../node-compat.mjs";

const base=glbExporter({
  importHint:"Import the GLBs under Assets with glTFast or stage FBX companions and check materials and animation takes. Use embedded PNG or JPEG textures.",
  influenceLimit:4
});

export const unity={
  ...base,
  // Offline staging only. Publication always uses the canonical GLB build.
  async buildFbx(snapshot,ctx) {
    const {path}=snapshot.manifest.characters[snapshot.character].files.default;
    const files=await base.build(snapshot);
    const glb=files.get(path);
    const fbx=await ctx.blenderRun("export_fbx",{glb:Buffer.from(glb)});
    if (!Buffer.isBuffer(fbx) || fbx.length<27 ||
        !fbx.subarray(0,23).equals(Buffer.from("Kaydara FBX Binary  \0\x1a\0")))
      throw Error("Invalid binary FBX");
    const companion=path.slice(0,-4)+".fbx";
    files.set(companion,fbx);
    files.set(companion+".sha256",Buffer.from(hash("sha256",fbx)+"\n"));
    return files;
  }
};
