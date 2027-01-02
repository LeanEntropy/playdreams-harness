// The plan's two example extensions as test fixtures (never shipped as engine extensions), and a
// disposable project to put them in. Shared by the extension suites and the browser smoke.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { extensionHost } from "../../../scripts/characters-extensions-host.mjs";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";

export const STAGE = "prototypes/fox-run/src/render/wet-coat.js";
export const EFFECT = readFileSync(new URL("../fixtures/extensions/wet-coat.js",import.meta.url),"utf8");
export const WET_COAT = {
  api:1, id:"local-wet-coat", label:"Wet coat", engine:"web", dataVersion:1,
  fields:[
    {key:"wetness",type:"range",label:"Wetness",min:0,max:1,step:.01,default:0},
    {key:"fur",type:"range",label:"Fur length",min:0,max:.1,step:.005,default:0}
  ],
  preview:{stage:STAGE}
};
export const CLOAK = {
  api:1, id:"local-cloak-weather", label:"Cloak weather", engine:"unity", dataVersion:1,
  fields:[
    {key:"wind",type:"range",label:"Wind",min:0,max:1,step:.01,default:0},
    {key:"wetness",type:"range",label:"Wetness",min:0,max:1,step:.01,default:0}
  ],
  preview:{prefab:"Assets/Characters/{id}.prefab"}
};
export const COAT = {
  api:1, id:"local-wet-coat", label:"Wet coat", engine:"godot", dataVersion:1,
  fields:[{key:"wetness",type:"range",label:"Wetness",min:0,max:1,step:.01,default:0}],
  preview:{scene:"res://characters/{id}.tscn"}
};
export const GAME = ".playdreams/studio-extensions";
export const ENGINE = engine=>`.playdreams/engines/${engine}/studio-extensions`;

/** A project of `engine` with the game folder the example uses. No extension yet. */
export function project(engine="web") {
  const root=makeTempDir("extensions-");
  const put=(rel,data)=>{
    mkdirSync(dirname(join(root,rel)),{recursive:true});
    writeFileSync(join(root,rel),typeof data==="string" || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  };
  const configure=name=>put(".playdreams/config.json",name==="web" ?
    {engine:name,gameDirMode:"prototypes-workspace"} : {engine:name,gameDir:"Game",gameDirMode:"subdir"});
  configure(engine);
  put("prototypes/registry.json",{active:"fox-run",prototypes:{"fox-run":{status:"active"}}});
  put(STAGE,EFFECT);
  mkdirSync(join(root,"Game"),{recursive:true});
  return {
    root, put, configure,
    /** Write one extension file: `id` names the folder, `data` is its extension.json. */
    add:(data,folder=data.id,layer=GAME)=>put(`${layer}/${folder}/extension.json`,data),
    fox:()=>cpSync(join(import.meta.dirname,"../fixtures/fox"),join(root,"art/characters/fox"),{recursive:true}),
    host:(name=engine)=>extensionHost(root,name)
  };
}
