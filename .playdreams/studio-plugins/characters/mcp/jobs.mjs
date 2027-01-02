import { isAbsolute } from "node:path";
import { readJson } from "../server/node-compat.mjs";
import { matches } from "../server/schema.mjs";
import { openJobs, sameActor, validActor } from "../server/jobs.mjs";
import { exportPreview } from "../server/exporters/index.mjs";
import { review } from "../server/registration.mjs";
import { planDigest, planPublish, publishTint } from "../server/publish.mjs";
const spring = readJson("schemas/spring.json");
const schema = readJson("schemas/job.json");
const publishSchema = readJson("schemas/publish-request.json");

// The digest is the page's: its click has no approval card. The tool's caller gets the card instead.
const {planDigest:_pageOnly,...toolArgs}=publishSchema.properties;

// Separate from the stock action table: the host registers char_publish itself, behind its own
// approval card, and publishes only the plan it froze (planPublish, publishTint).
export const publishAction={
  name:"char_publish",kind:"domain",scope:"write",target:"checkout",button:false,
  paid:false,destructive:true,annotations:{readOnlyHint:false,destructiveHint:true},
  description:"Publish a reviewed tint job's revision into the game's export folder. Destructive: the first call returns needs_confirmation and the human approves the card in the studio; retry with approval_request to publish once.",
  schema:{...publishSchema,properties:toolArgs}
};

const closed=(properties,required=Object.keys(properties))=>({type:"object",additionalProperties:false,properties,required});
const {id,char,baseRev}=schema.properties;
const digest=schema.$defs.digest;
const start=closed({id:char,action:{enum:["bake_tint"]},params:closed({rev:{enum:[baseRev.const]},model:digest,mask:digest,uvHash:digest,outfitRev:digest})});
const rigStart={...closed({id:char,rev:baseRev,model:digest,mask:digest,uvHash:digest,
  edit:schema.$defs.rig.properties.edit}),$defs:schema.$defs};
const lookup=closed({id});
const renderStart=closed({id:char,rev:baseRev,model:digest,mask:digest,uvHash:digest});
const splitStart=closed({id:char,rev:baseRev,model:digest,labelsSha:schema.$defs.split.properties.labelsSha});
// char_job runs every job the page starts, through the page's own route: action -> [route, strict
// input schema, route args]. The host's schema subset has no oneOf, so the published params are the
// union of the actions' fields (all optional) and each action is checked strictly here.
const JOB_ACTIONS={
  bake_tint:["job",start,a=>a],
  edit_rig:["job-rig",rigStart,({id,params})=>({id,...params})],
  render:["job-render",renderStart,({id,params})=>({id,...params})],
  split_parts:["job-split",splitStart,({id,params})=>({id,...params})],
  spring:["job-spring",closed({id,settings:spring}),({params})=>({id:params.job,settings:params.settings})]
};
const startSchema=closed({id:char,action:{type:"string",enum:Object.keys(JOB_ACTIONS)},
  params:closed({rev:{type:"string",enum:[baseRev.const]},model:digest,mask:digest,uvHash:digest,outfitRev:digest,
    edit:{description:"edit_rig: one bone edit (op rename|add|rest|reparent|remove|retarget|paint|filter|smooth|normalize|chain), as the page's rig editor sends it."},
    labelsSha:schema.$defs.split.properties.labelsSha,job:id,settings:spring},[])});
const routes=["job","job-status","job-cancel","job-review"];
export const jobActions=routes.map((route,i)=>({
  name:"char_"+route.replace("-","_"),kind:"domain",scope:i===1?"read":"write",
  ...(i===1?{}:{target:"checkout"}),button:false,paid:false,destructive:false,
  annotations:{readOnlyHint:i===1,destructiveHint:false},
  description:[
    "Start a trusted local $0 Blender job, as the Characters page does. bake_tint: params rev, model, mask, uvHash, outfitRev (a saved outfit). edit_rig: rev, model, mask, uvHash and one bone edit. render: rev, model, mask, uvHash (a rest-pose portrait). split_parts: rev, model and the saved element labelsSha. spring: job (a reviewed rig job) and its spring settings. Creates drafts only.",
    "Read the state of your local tint job by job id.",
    "Request cancellation of your running tint job by job id.",
    "Verify your baked draft, register its GLB once and return its lineage. Grants no approval."
  ][i],schema:i===0?startSchema:lookup
}));

// The MCP char_job: [route, route args] for one action, or null when its params do not fit.
export function jobRoute(args) {
  const [route,strict,input]=JOB_ACTIONS[args?.action] ?? [];
  const keys=args && typeof args==="object" ? Object.keys(args).sort().join() : "";
  const params=args?.params;
  if (!route || keys!=="action,id,params" || !params || typeof params!=="object" || Object.hasOwn(params,"id") ||
      (route==="job-spring" && Object.keys(params).sort().join()!=="job,settings")) return null;
  const routeArgs=input(args);
  return matches(strict,route==="job"?args:routeArgs) ? [route,routeArgs] : null;
}

// One owner per checkout. A request-scoped register() never acquires a lock.
export async function startLocalJobs(host) {
  const {generation,paths:{characters,jobs}}=host;
  const current=()=>host.generation===generation && host.paths.characters===characters &&
    host.paths.jobs===jobs && host.isCurrent(generation)===true;
  if (!isAbsolute(characters) || typeof host.blenderRun!=="function" ||
      typeof host.trustedTint!=="function" || typeof host.recoverWorkers!=="function")
    throw Error("Job host unavailable");
  const owner=openJobs(host);
  try {
    await host.recoverWorkers(jobs);
    if (!current()) throw Error();
  } catch {
    owner.close();
    throw Error("Job recovery unavailable");
  }
  let failed=false, pending, draining;
  return {
    close:owner.close,
    shutdown() {
      return draining ??= Promise.resolve(pending).finally(owner.close);
    },
    dispatch(ctx,req,route,args) {
      if (failed || draining || ctx.generation!==generation || ctx.paths.characters!==characters ||
          ctx.paths.jobs!==jobs || !current() || ctx.canWrite(req)!==true) throw Error();
      const actor=ctx.jobActor(req);
      if (!validActor(actor)) throw Error();
      if (route==="job" || route==="job-rig" || route==="job-render" || route==="job-split") {
        const rig=route==="job-rig", render=route==="job-render", split=route==="job-split";
        const input=rig || render || split?args:{id:args.id,...args.params};
        // A split has no page route yet: only a host that supplies trustedSplit may run one.
        const trusted=split?host.trustedSplit?.({...input}):rig?host.trustedRig?.({...input}):host.trustedTint({...input});
        if (trusted!==true) throw Error();
        const {mask,uvHash,...pinned}=input;
        const {id,completion}=split?owner.startSplit(input,actor):render?owner.startRender(pinned,actor):rig?owner.startRig(pinned,actor):owner.start(input,actor);
        pending=completion;
        // Storage or registration exceptions require recovery. Never return worker diagnostics.
        completion.catch(()=>{ failed=true; });
        return owner.status(id);
      }
      const record=owner.status(args.id);
      if (!sameActor(record.actor,actor)) throw Error();
      if (route==="job-image") return owner.image(record.id);
      if (route==="job-spring") return review(host,record,false,args.settings,actor).lineage.spring;
      if (route==="job-status") return record;
      if (route==="job-review" || route==="job-model") return review(host,record,route==="job-model",undefined,actor);
      if (route!=="job-cancel") throw Error();
      if (!owner.cancel(args.id)) throw Error();
      return owner.status(args.id);
    }
  };
}

// POST publish: the host's approvePublish(req, plan) freezes the plan and answers the human's
// approval ({status:"approved", approval, plan}); the package never approves or publishes alone.
const refusal=e=>{ if (e.status===409) return {ok:false,status:409,code:e.code,error:e.message}; throw e; };

// POST publish-plan: what a publish would do, for the list beside the button. Writes nothing.
function planRoute(ctx,req,args) {
  try {
    const plan=planPublish(ctx,req,args);
    return {ok:true,plan,planDigest:planDigest(plan)};
  } catch (e) { return refusal(e); }
}

async function publishRoute(ctx,req,args) {
  let plan;
  try { plan=planPublish(ctx,req,args); } catch (e) { return refusal(e); }
  // The page's button is the approval, so extension values go only with the list that was shown.
  if (args.planDigest===undefined ? plan.includes?.extensions : args.planDigest!==planDigest(plan))
    return {ok:false,status:409,code:"PLAN_CHANGED",error:"What would be published changed. Check the list, then publish again."};
  const gate=await ctx.approvePublish(req,plan);
  if (gate?.status==="needs_confirmation")
    return {ok:false,status:428,code:"NEEDS_CONFIRMATION",error:"confirm the publish card in the studio"};
  if (gate?.status!=="approved") return {ok:false,status:403,code:String(gate?.code ?? "APPROVAL_UNAVAILABLE"),error:"publish not approved"};
  try { return await publishTint(ctx,gate.plan,gate.approval,req); }
  catch (e) { return refusal(e); }
}

export function bindJobs(ctx) {
  const endpoints=[...routes,"job-model","job-preview","job-rig","job-spring","job-render","job-image"];
  if (!ctx.mcp && ctx.localJobs && typeof ctx.approvePublish==="function") endpoints.push("publish","publish-plan");
  for (const [index,route] of endpoints.entries()) {
    if (ctx.mcp && index>=routes.length) continue;
    const publish=route==="publish" ? publishRoute : route==="publish-plan" ? planRoute : null;
    const {name,schema}=publish ? {schema:publishSchema} : index===0 ? {name:jobActions[0].name,schema:start} : jobActions[index] ?? {schema:route==="job-render"?closed({id:char,rev:baseRev,model:digest,mask:digest,uvHash:digest}):route==="job-rig"?rigStart:route==="job-spring"?closed({id,settings:spring}):lookup};
    function run(args,req) {
      if (ctx.mcp && index===0) {
        const job=jobRoute(args);
        if (!job) throw Error();
        if (job[0]!=="job-spring") return ctx.localJobs.dispatch(ctx,req,...job);
        // A spring belongs to the named character's own reviewed rig job.
        if (ctx.localJobs.dispatch(ctx,req,"job-status",{id:job[1].id}).char!==args.id) throw Error();
        return ctx.localJobs.dispatch(ctx,req,...job);
      }
      if (!matches(schema,args)) throw Error();
      if (publish) return publish(ctx,req,args);
      if (route==="job-preview") return exportPreview(ctx,ctx.localJobs.dispatch(ctx,req,"job-model",args));
      return ctx.localJobs.dispatch(ctx,req,route,args);
    }
    if (ctx.mcp) ctx.mcp.bind(name,async args=>{
      try { return await run(args); }
      catch { throw Error("Character job unavailable"); }
    });
    else ctx.routes.post?.(route,async (req,query)=>{
      try {
        if (ctx.auth.checkRequest(req)?.ok!==true || req.method!=="POST" || query.size ||
            !ctx.generation || req.headers["x-pd-generation"]!==String(ctx.generation)) return null;
        return await run(await ctx.readJson(req,route==="job-spring"?16384:2048),req);
      } catch { return null; }
    });
  }
}
