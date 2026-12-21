import { mask } from "./builders.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { coverage, layoutHash } from "../server/regions.mjs";
import { tint } from "../client/tint.js";


test("binary coverage is row major and preserves every unmasked channel",()=>{
  const bits = coverage(mask([0,255,0,0,0,255]),2,2);
  assert.equal(bits[0],9);
  const original = Uint8ClampedArray.from([255,255,255,0,12,45,67,255,88,22,1,2,120,100,80,68]);
  const copy = original.slice();
  assert.deepEqual([...tint(original,bits,"#ff0080")],[255,0,128,0,12,45,67,255,88,22,1,2,120,0,40,68]);
  assert.deepEqual(tint(original,bits,"#ffffff"),copy);
  assert.deepEqual(original,copy);
  assert.throws(()=>tint(original,bits,"red"));
  assert.throws(()=>tint(original,[],"#ffffff"));
});

test("invalid, oversized, soft and mismatched masks fail closed",()=>{
  const valid = mask([0,255,0,0,0,255]);
  assert.throws(()=>coverage(valid,2,1));
  valid[42] ^= 1;
  assert.throws(()=>coverage(valid,2,2));
  for (const rows of [[0,1,0,0,0,255],[1,255,0,0,0,255],[0,255,0,0,0,255,0]])
    assert.throws(()=>coverage(mask(rows),2,2));
});

test("either a UV or triangle index change invalidates the mask",()=>{
  const json = Buffer.from(JSON.stringify({
    meshes:[{primitives:[{indices:1,attributes:{TEXCOORD_0:0}}]}],
    accessors:[{type:"VEC2",bufferView:0,count:3,componentType:5126},
      {type:"SCALAR",bufferView:1,count:3,componentType:5123}],
    bufferViews:[{buffer:0},{buffer:0,byteOffset:24}]
  }));
  const bytes = Buffer.concat([Buffer.alloc(20),json,Buffer.alloc(8+30)]);
  bytes.writeUInt32LE(json.length,12);
  const initial = layoutHash(bytes);
  for (const offset of [30,6]) {
    const changed = Buffer.from(bytes);
    changed[changed.length-offset] = 1;
    assert.notEqual(layoutHash(changed),initial);
  }
});
