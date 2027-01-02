import { matches } from "../server/schema.mjs";
import { readJson } from "../server/node-compat.mjs";
import { requests } from "../server/requests.mjs";
import { saveSelection } from "../server/selections.mjs";
import { sameActor, validActor } from "../server/jobs.mjs";
const event = readJson("schemas/request-event.json");
const selection = readJson("schemas/selection.json");
const character = readJson("schemas/character.json");

const s=selection.properties, f=event.oneOf[0].properties;
const pins={id:character.properties.id,rev:s.rev,sha:{type:"string",pattern:"^[0-9a-f]{64}$"}};
const digest={type:"string",pattern:"^[0-9a-f]{64}$"};
const inputs=[
  {topoHash:s.topoHash,labelsSha:s.labelsSha,mode:s.mode,visibleOnly:s.visibleOnly,view:s.view,
    faces:{type:"array",minItems:1,maxItems:131072,items:{type:"integer",minimum:0}},png:{type:"string",maxLength:786432}},
  {op:{type:"string",enum:["file","note","diagnose","rebake"]},selection:s.id,type:f.type,note:f.note,provider:f.provider,
    request:f.id,mask:digest,outfitRev:digest},
  {op:{type:"string",enum:["status","list","show"]},request:f.id,selection:s.id}
];
// The page's request panel posts one op per button; each op takes exactly these fields (? = optional).
const OPS={file:["selection","type","note","provider?"],note:["request","note"],diagnose:["request"],
  rebake:["request","mask","outfitRev"],status:["request"],list:[],show:["selection"]};
function opBody(i,{op=i===1?"file":"status",...body}) {
  const fields=OPS[op];
  if (!fields || !inputs[i].op.enum.includes(op)) throw Error();
  const names=fields.map(k=>k.replace("?",""));
  if (!fields.every(k=>k.endsWith("?") || Object.hasOwn(body,k)) || !Object.keys(body).every(k=>names.includes(k))) throw Error();
  return {...body,op};
}
export const requestActions=["char_select","char_request","char_request_status"].map((name,i)=>({
  name,kind:"domain",scope:i===2?"read":"write",...(i===2?{}:{target:"checkout"}),
  button:false,paid:false,destructive:false,annotations:{readOnlyHint:i===2,destructiveHint:false},
  description:["Save triangle IDs with a highlighted PNG and pose on a saved part map.",
    "Work a fix request as the page's request panel does. op file (default): selection, type, note, optional provider; no job or payment. note: request, note. diagnose: request; reports the mask and, when eligible, outfitRev. rebake: request, mask, outfitRev from diagnose; starts a $0 local bake draft.",
    "Read requests: op status (default) with request returns its history and stale state; list returns saved selections and request cards; show with selection returns the selection and its PNG."][i],
  schema:{type:"object",additionalProperties:false,properties:{...pins,...inputs[i]},
    required:i?Object.keys(pins):Object.keys({...pins,...inputs[i]})}
}));

export function bindRequests(ctx) {
  if (ctx.mcp) {
    for (const [i,{name,schema}] of requestActions.entries()) ctx.mcp.bind(name,async args=>{
      try {
        if (!matches(schema,args) || Buffer.byteLength(JSON.stringify(args))>768*1024) throw Error();
        const {id,rev,sha,...body}=args;
        const query=new URLSearchParams({id,rev,sha});
        return await run(query,i?opBody(i,body):body,i===0);
      } catch { throw Error("Character request unavailable"); }
    });
    return;
  }
  for (const route of ["requests","selections"]) ctx.routes.post?.(route,async(req,query)=>{
    if (ctx.auth.checkRequest(req)?.ok!==true || req.method!=="POST" ||
        !ctx.generation || req.headers["x-pd-generation"]!==String(ctx.generation)) return null;
    try {
      const select=route==="selections";
      const body=await ctx.readJson(req,(select?768:16)*1024);
      return await run(query,body,select,req);
    } catch { return null; }
  });

  function run(query,body,select,req) {
    const generation=ctx.generation;
    // The host resolves the harness actor; a host without one leaves the page as the studio UI.
    const identity=()=>ctx.jobActor?ctx.jobActor(req):req?{type:"human",name:"studio-ui",via:"studio-ui"}:null;
    const who=identity();
    function actor() {
      if (!generation || generation!==ctx.generation || !validActor(who) ||
          !sameActor(identity(),who) || ctx.canWrite(req)!==true) throw Error();
      return who;
    }
    actor();
    if (query.size!==3 || !matches({type:"object",properties:pins,required:Object.keys(pins)},Object.fromEntries(query))) throw Error();
    return select?saveSelection({...ctx,canWrite:()=>!!actor()},query,body,req)
      :requests(ctx,Object.fromEntries(query),body,actor,req);
  }
}

