import {test} from "node:test";
import assert from "node:assert/strict";
import {budget} from "../client/budget.js";

test("tier feedback uses longest texture edge and the next tier", () => {
  const stats = {triangles:17571,joints:80,textures:[{width:512,height:2048}]};
  for (const [tier,state] of ["Over","Next tier","Fits"].entries())
    assert(budget(stats,"Hero",tier).every(metric => metric.state === state));
  assert.equal(budget(stats,"Tiny",0)[1].cap,0);
  assert.equal(budget(stats,"Tiny",1)[1].state,"Unrated");
  assert.equal(budget({...stats,textures:[]},"Small",2)[2].value,0);
  assert.equal(budget(stats,"Large",1)[0].cap,8000);
});
