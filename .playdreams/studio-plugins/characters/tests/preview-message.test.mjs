import { test } from "node:test";
import assert from "node:assert/strict";
import { NEEDS_MODEL, previewMessage } from "../client/preview-message.js";

const issue = "Revision missing, changed or unsupported";

test("each way to have no model says what happened and what helps",()=>{
  const c = {workspaceRev:"r1"};
  for (const [step,character,text,action] of [
    [undefined,{workspaceRev:null},"No 3D model yet.",undefined],
    [undefined,{workspaceRev:"r1",issue},"This model could not be checked. "+issue+".","sources"],
    ["ticket",c,"Could not load the model.","retry"],
    ["download",c,"Could not load the model.","retry"],
    ["parse",c,"This model could not be opened.","retry"],
    ["webgl",c,"3D needs WebGL, which this browser has turned off.",undefined]
  ]) assert.deepEqual(previewMessage(step,character),{text,action},String(step));
  assert.equal(NEEDS_MODEL,"Needs a loaded model.");
});

test("an unsupported model is not called missing or changed, and only WebGL is blamed for WebGL",()=>{
  // One recorded issue covers three causes, so the studio's own words claim none of them.
  const own = previewMessage(undefined,{workspaceRev:"r1",issue}).text.replace(issue,"");
  assert.doesNotMatch(own,/missing|changed|unsupported/i);
  assert.doesNotMatch(previewMessage("parse",{workspaceRev:"r1"}).text,/missing|changed/i);
  for (const step of [undefined,"ticket","download","parse"])
    assert.doesNotMatch(previewMessage(step,{workspaceRev:"r1"}).text,/webgl/i);
});
