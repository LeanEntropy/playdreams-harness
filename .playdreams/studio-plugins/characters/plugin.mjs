import { bindFace, faceActions } from "./mcp/face.mjs";
import { hash } from "./server/node-compat.mjs";
import { visionAsset } from "./server/vision.mjs";
import { facePoses, faceClips } from "./server/poses.mjs";
import { clipEvents } from "./server/events.mjs";
import { rigSettings } from "./server/rig-map.mjs";
import { importDraft, requestImport } from "./mcp/sketchfab.mjs";
import { bindRequests, requestActions } from "./mcp/requests.mjs";
import { elementMap } from "./server/element-map.mjs";
import { sockets, items, loadouts } from "./server/items.mjs";
import { draft, save, saveDraft } from "./mcp/draft.mjs";
import { draftState } from "./server/outfit.mjs";
import { regions } from "./server/regions.mjs";
import { lineage, sourceImage } from "./server/sources.mjs";
import { definition, handler } from "./mcp/lineage.mjs";
import { previewAction, previewTool } from "./mcp/extension-preview.mjs";
import { reads, unknownFilter } from "./mcp/library.mjs";
import { bindJobs, jobActions } from "./mcp/jobs.mjs";
export { startLocalJobs, publishAction } from "./mcp/jobs.mjs";
export { planPublish, publishTint } from "./server/publish.mjs";
export const actions = [importDraft,...faceActions,...requestActions,...jobActions,definition,draft,previewAction,...reads.map(r=>r.definition)];
import { revisionBytes } from "./server/library.mjs";
import { settings, settingsPatch, exportPreview } from "./server/exporters/index.mjs";
import { assertHost } from "./server/host-contract.mjs";
import { bindExtensions } from "./server/extension-routes.mjs";

/** @param {import("./server/host-contract.mjs").Host} ctx */
export function register(ctx) {
  if (!ctx.mcp) assertHost(ctx);
  bindJobs(ctx);
  bindRequests(ctx);
  if (ctx.mcp) {
    bindFace(ctx);
    ctx.mcp.bind(importDraft.name,args=>requestImport(ctx,args));
    ctx.mcp.bind(draft.name,args=>saveDraft(ctx,args));
    ctx.mcp.bind(previewAction.name,args=>previewTool(ctx,args));
    ctx.mcp.bind(definition.name,args=>handler(ctx,args));
    for (const read of reads) ctx.mcp.bind(read.definition.name,args=>read.run(ctx,args,false));
    return;
  }
  bindExtensions(ctx,authenticate);
  ctx.routes.get("vision",(req,query)=>{
    authenticate(req);
    return visionAsset(ctx.paths.jobs,query.get("asset")).catch(()=>null);
  });
  ctx.routes.get("poses",(req,query)=>{
    authenticate(req);
    return facePoses(ctx,query).catch(()=>null);
  });
  ctx.routes.post?.("poses",(req,query)=>{
    authenticate(req);
    if (req.method!=="POST" || !ctx.generation || req.headers["x-pd-generation"]!==String(ctx.generation)) return null;
    return facePoses(ctx,query,req).catch(()=>null);
  });
  ctx.routes.get("face-clips",(req,query)=>{
    authenticate(req);
    return faceClips(ctx,query).catch(()=>null);
  });
  ctx.routes.post?.("face-clips",(req,query)=>{
    authenticate(req);
    if (req.method!=="POST" || !ctx.generation || req.headers["x-pd-generation"]!==String(ctx.generation)) return null;
    return faceClips(ctx,query,req).catch(()=>null);
  });
  ctx.routes.get("events",(req,query)=>{
    authenticate(req);
    return clipEvents(ctx,query).catch(()=>null);
  });
  ctx.routes.post?.("events",(req,query)=>{
    authenticate(req);
    if (req.method!=="POST" || !ctx.generation || req.headers["x-pd-generation"]!==String(ctx.generation)) return null;
    return clipEvents(ctx,query,req).catch(()=>null);
  });
  ctx.routes.post?.("rig-map", async (req,query) => {
    authenticate(req);
    if (req.method!=="POST" || !ctx.generation || req.headers["x-pd-generation"]!==String(ctx.generation) ||
        query.size!==2 || !query.has("id") || query.get("rev")!=="r0-legacy") return null;
    try {
      const edit=await ctx.readJson(req,65536);
      if (!edit) return null;
      return await rigSettings(ctx.paths.characters,query.get("id"),query.get("rev"),edit,()=>ctx.canWrite(req));
    } catch { return null; }
  });
  ctx.routes.get("elements", (req,query) => {
    authenticate(req);
    return elementMap(ctx,query).catch(()=>null);
  });
  ctx.routes.post?.("elements", async (req,query) => {
    authenticate(req);
    if (req.method!=="POST" || !ctx.generation || req.headers["x-pd-generation"]!==String(ctx.generation)) return null;
    try {
      const body=await ctx.readJson(req,512*1024);
      if (!body || typeof body!=="object") return null;
      return await elementMap(ctx,query,body,req);
    } catch { return null; }
  });
  ctx.routes.post?.("draft", async (req,query) => {
    authenticate(req);
    if (req.method!=="POST" || query.size || !ctx.generation ||
        req.headers["x-pd-generation"]!==String(ctx.generation)) return null;
    try {
      return await save(ctx,await ctx.readJson(req,2048),req);
    } catch (err) {
      return err?.code==="SWATCH_NOT_IN_ART_DIRECTION" ?
        {ok:false,status:409,code:err.code,error:"Pick Original or an art direction swatch."} : null;
    }
  });
  ctx.routes.get("items", (req,query) => {
    authenticate(req);
    return query.size ? null : items().catch(()=>null);
  });
  for (const method of ["get","post"]) ctx.routes[method]?.("loadouts", async (req,query) => {
    authenticate(req);
    if (!ctx.paths.items || query.size!==3 || !["id","rev","sha"].every(k=>query.has(k))) return null;
    try {
      let body;
      if (method==="post") {
        if (req.method!=="POST" || !ctx.generation || req.headers["x-pd-generation"]!==String(ctx.generation)) return null;
        body=await ctx.readJson(req,2048);
        if (!body) return null;
      }
      return await loadouts(ctx.paths,query.get("id"),query.get("rev"),query.get("sha"),body,()=>ctx.canWrite(req));
    } catch { return null; }
  });
  ctx.routes.get("sockets", (req,query) => {
    authenticate(req);
    if (query.size !== 3 || !["id","rev","sha"].every(k=>query.has(k))) return null;
    return sockets(ctx.paths.characters,query.get("id"),query.get("rev"),query.get("sha"))
      .then(set=>set && {...set,generation:ctx.generation}).catch(()=>null);
  });
  ctx.routes.post?.("sockets", async (req,query) => {
    authenticate(req);
    if (req.method!=="POST" || !ctx.generation || req.headers["x-pd-generation"]!==String(ctx.generation) ||
        query.size!==3 || !["id","rev","sha"].every(k=>query.has(k))) return null;
    try {
      const body=await ctx.readJson(req,2048);
      if (!body) return null;
      return await sockets(ctx.paths.characters,query.get("id"),query.get("rev"),query.get("sha"),body,()=>ctx.canWrite(req));
    } catch { return null; }
  });
  ctx.routes.get("regions", (req,query) => {
    authenticate(req);
    if (query.size !== 3 || !["id","rev","sha"].every(k=>query.has(k))) return null;
    return regions(ctx.paths.characters,query.get("id"),query.get("rev"),query.get("sha"))
      .then(meta=>meta && ({...meta,draft:draftState(ctx.paths.characters,query.get("id"),meta),
        generation:ctx.generation,rigEnabled:ctx.allowRigDrafts===true,jobsEnabled:!!ctx.localJobs && !!ctx.jobActor?.(req)})).catch(()=>null);
  });
  ctx.routes.get("export-preview", (req,query) => {
    authenticate(req);
    if (query.size !== 3 || !["id","rev","sha"].every(k=>query.has(k))) return null;
    return revisionBytes(ctx.paths.characters,query.get("id"),query.get("rev"))
      .then(({bytes,sha})=>sha===query.get("sha") ? exportPreview(ctx,bytes) : null).catch(()=>null);
  });
  ctx.routes.get("settings", (req,query) => {
    authenticate(req);
    return query?.size ? null : settings(ctx);
  });
  ctx.routes.post?.("settings", async (req,query) => {
    authenticate(req);
    if (req.method!=="POST" || query?.size || !ctx.generation || typeof ctx.writeSettings!=="function" ||
        req.headers["x-pd-generation"]!==String(ctx.generation)) return null;
    try {
      const patch=settingsPatch(await ctx.readJson(req,16384));
      if (!patch || ctx.canWrite(req)!==true) return null;
      return {ok:true,...ctx.writeSettings(patch)};
    } catch { return null; }
  });
  ctx.routes.get("lineage", (req,query) => {
    authenticate(req);
    const args = Object.fromEntries(query);
    return Object.keys(args).length === query.size ? lineage(ctx,args) : null;
  });
  ctx.routes.get("source-image", (req,query) => {
    authenticate(req);
    const args = Object.fromEntries(query);
    return Object.keys(args).length === query.size ? sourceImage(ctx,args) : null;
  });
  function authenticate(req) {
    if (ctx.auth.checkRequest(req)?.ok !== true) throw new Error("Access denied");
  }
  for (const read of reads) ctx.routes.get(read.route, (req,query=new URLSearchParams()) => {
    authenticate(req);
    const args = Object.fromEntries(query);
    if (Object.keys(args).length!==query.size) return null;
    const unknown = unknownFilter(read,Object.keys(args));
    if (unknown) return unknown;
    return read.run(ctx,args,true).then(data=>["validate","extension-values"].includes(read.route) && ctx.generation ?
      {...data,generation:ctx.generation} : data).catch(()=>null);
  });
  if (!ctx.tickets || !ctx.routes.post) return;
  function preview(issue) {
    return async (req,query) => {
      authenticate(req);
      const id = query.get("id"), rev = query.get("rev");
      const binding = hash("sha256",JSON.stringify(["characters",id,rev]));
      const pathId = "p-"+binding.slice(0,24);
      const grant = issue ? null : ctx.tickets.read(req.headers["x-project-ticket"]);
      if (!issue && (grant?.pathId !== pathId || grant.cid !== "characters" || grant.digest !== binding))
        return null;
      try {
        const {bytes,sha} = await revisionBytes(ctx.paths.characters,id,rev);
        if (!issue) return grant.sha === sha ? bytes : null;
        if (query.get("sha") !== sha) return null;
        const ticket = ctx.tickets.mint(pathId,sha,{cid:"characters",digest:binding});
        return ticket ? {ok:true,ticket} : null;
      } catch { return null; }
    };
  }
  ctx.routes.post("ticket",preview(true));
  ctx.routes.get("model",preview(false));
}
