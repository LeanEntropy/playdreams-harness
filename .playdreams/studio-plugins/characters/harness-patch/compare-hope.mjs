import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { join } from "node:path";
import { tintSnapshot } from "../server/manifest.mjs";
import { webThree } from "../server/exporters/web-three.mjs";

// Optional integration probe. Use a development server with webPreview installed.
// No game source writes, live publication, registry events or real approvals.
export async function compareHope({browser, origin, glb, captures}) {
  const digest = hash("sha256", glb);
  const snapshot = tintSnapshot({glb, decision:"apr_"+"0".repeat(24), args:{
    character:"hope", revision:"r1-"+digest, outfitRev:digest, format:"uncompressed-v1",
    output:"sha256:"+digest, expectedManifest:null
  }});
  const files = await webThree.build(snapshot);
  const model = snapshot.manifest.characters.hope.files.default.path;
  async function capture(enabled) {
    const page = await browser.newPage({viewport:{width:960,height:540}});
    const seen = [];
    try {
      page.on("pageerror",error=>console.error(error.message));
      await page.route("**/hope.glb",route=>{
        seen.push("legacy");
        return route.continue();
      });
      await page.route("**/characters/**",route=>{
        const path = new URL(route.request().url()).pathname.slice("/characters/".length);
        seen.push(path);
        return files.has(path) ? route.fulfill({body:files.get(path),
          contentType:path===model?"model/gltf-binary":"application/json"}) : route.abort();
      });
      await page.goto(origin+"/?testMode=1"+(enabled?"&characterManifest=1":""),{timeout:120000});
      await page.waitForFunction(()=>!!window.__GAME_TEST__,null,{timeout:90000});
      assert.deepEqual(seen,enabled?["manifest.json",model]:["legacy"]);
      await page.evaluate(()=>window.__GAME_TEST__.turnaround());
      return await page.locator("#river-view").first().screenshot({
        path:join(captures,enabled?"manifest.png":"legacy.png")});
    } finally { await page.close(); }
  }
  const legacy = await capture(false);
  const flagged = await capture(true);
  assert.equal(hash("sha256",flagged),hash("sha256",legacy));
  return {model,png:hash("sha256",flagged)};
}
