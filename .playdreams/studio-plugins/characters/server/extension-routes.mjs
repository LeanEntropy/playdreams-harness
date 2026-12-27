// The extension routes, bound by plugin.mjs behind its session check. GET extension-values is bound
// with the other reads: it is char_extensions (mcp/library.mjs).
import { listExtensions, stageModule } from "./extensions.mjs";
import { drawPreview, sceneOf } from "./extension-preview.mjs";
import { saveValues } from "./extension-values.mjs";

export function bindExtensions(ctx,authenticate) {
  const {engine=null,roots=null} = ctx.extensions ?? {};
  const allowed = req=>req.method==="POST" && !!ctx.generation && req.headers["x-pd-generation"]===String(ctx.generation);
  ctx.routes.get("extensions",(req,query)=>{
    authenticate(req);
    return query.size ? null : {ok:true,engine,extensions:listExtensions(roots,engine),generation:ctx.generation};
  });
  // JSON, not raw bytes: the dispatcher sends a Buffer as a GLB. The page hands the source to a
  // frame with its own origin (client/stage-frame.js) and never runs it itself.
  ctx.routes.get("extension-module",(req,query)=>{
    authenticate(req);
    if (query.size!==1 || !query.has("id")) return null;
    return stageModule(roots,engine,query.get("id")) ??
      {ok:false,status:404,code:"NO_EXTENSION",error:"No working extension with a live preview has this id."};
  });
  // A still picture from the game's own engine. JSON for the same reason as above.
  ctx.routes.post?.("extension-preview",async (req,query)=>{
    authenticate(req);
    if (!allowed(req) || query.size) return null;
    const body = await ctx.readJson(req,32768).catch(()=>null);
    if (!body || ctx.canWrite(req)!==true) return null;
    const {png,...answer} = await drawPreview(ctx,body);
    return png ? {...answer,image:"data:image/png;base64,"+png.toString("base64")} : answer;
  });
  // The page opened or left its Game look tab. This may start or close the project's own Godot, and it
  // draws nothing. Not a write: Windows refuses that Godot every file of the project.
  ctx.routes.post?.("extension-engine",async (req,query)=>{
    authenticate(req);
    if (!allowed(req) || query.size) return null;
    const body = await ctx.readJson(req,1024).catch(()=>null), {preview} = ctx.extensions ?? {};
    if (!body || typeof body.open!=="boolean" || Object.keys(body).some(k=>!["open","id"].includes(k))) return null;
    if (!preview?.open) return {ok:true};
    if (body.open) {
      const scene = sceneOf(ctx,body.id);
      if (scene) preview.open(scene).catch(()=>{}); // the first Refresh says what is wrong
    } else preview.leave().catch(()=>{});
    return {ok:true};
  });
  // "Import in Godot", the user's own click: the host asks for the page key, and no tool reaches this.
  ctx.routes.post?.("extension-import",async (req,query)=>{
    authenticate(req);
    if (!allowed(req) || query.size) return null;
    const body = await ctx.readJson(req,1024).catch(()=>null), {preview} = ctx.extensions ?? {};
    if (!body || Object.keys(body).length || ctx.canWrite(req)!==true || !preview?.importNow) return null;
    const answer = await preview.importNow({still:()=>ctx.canWrite(req)===true});
    if (answer.ok) return answer;
    // The host sends only the code and the message of a refusal, so the message names the files.
    const files = (answer.changed ?? []).slice(0,5).join(", "), more = answer.total-5;
    return {ok:false,status:409,code:answer.code,error:answer.error+(files ? ` Changed: ${files}${more>0 ? ` and ${more} more` : ""}.` : "")};
  });
  ctx.routes.post?.("extension-values",async (req,query)=>{
    authenticate(req);
    if (!allowed(req) || query.size!==2 || !query.has("id") || !query.has("extension")) return null;
    try {
      const body = await ctx.readJson(req,32768);
      const saved = body && saveValues(ctx,query.get("id"),query.get("extension"),body,()=>ctx.canWrite(req));
      return saved?.ok ? {...saved,generation:ctx.generation} : saved;
    } catch { return null; }
  });
}
