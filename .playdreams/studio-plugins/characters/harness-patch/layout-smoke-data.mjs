// The disposable project of layout-smoke.mjs, and the edited fox its stubbed draft returns.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "node:crypto";
import { splitHeadFixture } from "../tests/builders.mjs";

export const FOX = join(import.meta.dirname,"../fixtures/fox");

/** Two foxes, so that a switch has somewhere to go, a concept without a model and a changed model. */
export function layoutProject(root) {
  for (const [id,name] of [["fox","Fox"],["den-fox","Den Fox"]]) {
    const dir = join(root,"art/characters",id);
    cpSync(FOX,dir,{recursive:true});
    const record = JSON.parse(readFileSync(join(FOX,"character.json"),"utf8"));
    writeFileSync(join(dir,"character.json"),JSON.stringify({...record,id,name}));
  }
  // A head with face shapes. It looks towards -Z.
  const head = join(root,"art/characters/head"), bytes = splitHeadFixture(undefined,true);
  const digest = "sha256:"+hash("sha256",bytes);
  mkdirSync(join(head,"revs/r0-legacy"),{recursive:true});
  writeFileSync(join(head,"character.json"),JSON.stringify({schemaVersion:1,id:"head",name:"Head",
    role:"player",kind:"biped",tags:[],sourceArtIds:[],workspaceRev:"r0-legacy"}));
  writeFileSync(join(head,"revs/r0-legacy/rev.json"),JSON.stringify({id:"r0-legacy",parent:null,
    inputs:{script:"test",scriptHash:digest},outputs:{glb:digest}}));
  writeFileSync(join(head,"revs/r0-legacy/model.glb"),bytes);
  mkdirSync(join(root,"art/characters/den-fox/masks")); // offers the bone editor and its drafts
  const concept = join(root,"art/characters/stag"), changed = join(root,"art/characters/broken");
  mkdirSync(concept,{recursive:true});
  writeFileSync(join(concept,"character.json"),JSON.stringify({schemaVersion:1,id:"stag",name:"Stag",
    role:"npc",kind:"quadruped",sourceArtIds:[],workspaceRev:null,tags:[]}));
  cpSync(join(root,"art/characters/den-fox"),changed,{recursive:true});
  const record = JSON.parse(readFileSync(join(changed,"character.json"),"utf8"));
  writeFileSync(join(changed,"character.json"),JSON.stringify({...record,id:"broken",name:"Broken"}));
  writeFileSync(join(changed,"revs",record.workspaceRev,"model.glb"),"changed");
}

/** The fox as an edited draft would return it: other clip order, and Death is gone. */
export function draftModel(source) {
  const length = source.readUInt32LE(12), g = JSON.parse(source.subarray(20,20+length));
  g.animations = g.animations.filter(a=>!a.name.endsWith("Death")).reverse();
  const json = Buffer.from(JSON.stringify(g)), text = Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]);
  const out = Buffer.concat([source.subarray(0,20),text,source.subarray(20+length)]);
  out.writeUInt32LE(out.length,8);
  out.writeUInt32LE(text.length,12);
  return out;
}
