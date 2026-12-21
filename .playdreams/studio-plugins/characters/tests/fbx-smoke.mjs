import assert from "node:assert/strict";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { hash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { windowsRunner } from "../harness-patch/windows-runner.mjs";
import { tintSnapshot } from "../server/manifest.mjs";
import { unity } from "../server/exporters/unity.mjs";
import { exportFox, morphFixture } from "./builders.mjs";

const jobs=makeTempDir("fbx-");
try {
  const ctx={blenderRun:windowsRunner(process.argv[2],jobs)};
  const fox=exportFox(readFileSync(new URL("../fixtures/fox/revs/r0-legacy/model.glb",import.meta.url)));
  for (const [character,glb] of [["face",morphFixture()],["fox",fox]]) {
    const sha=hash("sha256",glb);
    const snapshot=tintSnapshot({glb,decision:"apr_"+"a".repeat(24),args:{
      character,revision:"r1-"+sha,outfitRev:sha,format:"uncompressed-v1",
      output:"sha256:"+sha,expectedManifest:null}});
    const files=await unity.buildFbx(snapshot,ctx);
    const prefix=character+"/"+character+"."+sha;
    assert.deepEqual(files.get(prefix+".glb"),glb);
    const fbx=files.get(prefix+".fbx");
    const names=character==="face" ? ["jawOpen","socket_head"] :
      ["AnimationStack","Skin",...snapshot.manifest.characters.fox.clips];
    assert.equal(files.get(prefix+".fbx.sha256").toString().trim(),hash("sha256",fbx));
    console.log(character,fbx.length,"bytes");
    for(const name of names) assert(fbx.includes(name),name);
  }
} finally {
  rmSync(jobs,{recursive:true,force:true,maxRetries:3});
}
