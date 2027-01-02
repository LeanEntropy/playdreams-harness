import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { library, revisionBytes } from "../server/library.mjs";
import rev from "../fixtures/fox/revs/r0-legacy/rev.json" with { type:"json" };

test("CC0 fox matches the reviewed mirror and has a skinned walk", async () => {
  const root = join(import.meta.dirname,"../fixtures");
  const { characters:[fox] } = await library(root);
  assert.equal(fox.id,"fox");
  assert.equal(fox.stats.skinned,1);
  assert(fox.stats.maxInfluences > 0 && fox.stats.maxInfluences <= 4);
  assert.equal(fox.stats.draws,5);
  assert.equal(fox.stats.joints,51);
  assert.equal(fox.stats.clips.length,12);
  assert(fox.stats.clips.includes("AnimalArmature|Walk"));
  assert.equal(rev.inputs.creator,"Quaternius");
  assert.equal(rev.inputs.licence,"CC0-1.0");
  const {sha} = await revisionBytes(root,"fox","r0-legacy");
  assert.equal(sha,"1785e9ce836107276853a8a8183d7c6fa14e5befbd105d79be1fb7e38de9f446");
});
