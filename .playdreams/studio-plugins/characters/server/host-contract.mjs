import { isAbsolute } from "node:path";
/**
 * register(ctx) receives capabilities from the host. No global project discovery.
 * @typedef {object} Host
 * @property {{checkRequest:(req:object)=>{ok:boolean}}} auth
 * @property {{get:(name:string, handler:Function)=>void,post?:Function}} routes Handlers receive (request, URLSearchParams). Null denies, Buffer streams GLB.
 * @property {string} [generation] Current exclusive host instance nonce.
 * @property {Function} [isCurrent] Synchronous generation check for offline job ownership.
 * @property {Function} [recoverWorkers] Await cleanup under exclusive ownership before serving jobs.
 * @property {Function} [trustedTint] Synchronous allowlist for {id,rev,model,mask,uvHash,outfitRev}.
 * @property {Function} [jobActor] Trusted synchronous identity resolver (req or authenticated MCP context).
 * @property {{draft:Function}} [sketchfabImports] Optional generation-scoped owner decision queue. Only the private host retains complete().
 * @property {Function} [trustedRig] Synchronous allowlist for rig drafts on {id,rev,model,mask,uvHash}.
 * @property {boolean} [allowRigDrafts] Show the draft action as enabled on a host with trustedRig.
 * @property {object} [localJobs] Shared result of startLocalJobs(host), scoped to generation and roots.
 * @property {Function} [readJson] Bounded request decoder (request, byteLimit).
 * @property {Function} [canWrite] Synchronous live generation and checkout check. Linked publishing requires the original authenticated registration through commit, including on card retry.
 * @property {{mint:Function,read:Function}} [tickets] Host session signing and expiry checks.
 * @property {{characters:string,items?:string,projectRoot?:string,jobs?:string,exportRoots?:Record<string,string>}} paths Absolute configured roots.
 * @property {Function} [approvePublish] Host approval of one publish plan: (request, plan) => {status:"approved",approval:"apr_<24 hex>",plan} for the frozen plan the human approved, or the host answer (needs_confirmation, refused). Binds POST publish and POST publish-plan. The package never approves.
 * @property {Function} [contain] The host's game-dir fence: (absolutePath) => true only inside the configured game directory with no linked directory on the way. Publish requires it for the export root and every installed path; absent, publish is refused.
 * @property {Function} [publishExtras] (character, lineage) => the reviewed v2 payload (sockets, loadouts, items, springs, face) or null; its digest joins the plan. Absent: the plugin reads the character's saved drafts (server/publish-extras.mjs).
 * @property {{engine:string,enablePublish?:boolean}} [config] Detected project engine. Required for default export selection.
 * @property {{engine:string|null,roots:{engine:string,game:string,project:string,contain:Function,modules:string[]}|null,preview?:{draw:Function,save:Function}|null}} [extensions] Studio extension folders of the engine and the game, the game-dir fence and the three.js addons the viewer serves. preview.draw(request) asks the project's engine for one still picture ({ok:true,png,model,version,...} or {ok:false,code,error}) and preview.save(png) keeps it for a tool caller. Absent: no extensions, or no pictures.
 * @property {{records?:Function,append?:Function}} [registry] Synchronous fresh Map by art ID and locked append(event) for draft review.
 * @property {{bind:Function}} [mcp] Trusted host action dispatch after authenticated link validation.
 * @property {Function} blenderRun Isolated allowlisted worker. render receives {glb,signal} and returns a 384-square RGBA PNG Buffer. bake_tint receives {jpeg,params} buffers and returns Promise<Buffer> with two RGBA planes. edit_rig receives {glb,params,signal} and returns a pose-checked GLB Buffer. split_parts receives {glb,params} and returns the verified open split GLB. export_fbx receives {glb} and returns Promise<Buffer> with binary FBX.
 * @property {Function} envRun Named secret scopes only.
 * @property {{send:Function}} chat
 * @property {{quote:Function,reserve:Function,settle:Function}} ledger
 * @property {{info:Function,warn:Function,error:Function}} logger
 * HTTP reads require auth, routes and paths.characters. Missing capabilities must fail closed.
 */
export function assertHost(ctx) {
  if (!isAbsolute(ctx?.paths?.characters ?? "")) throw new TypeError("Absolute character root required");
  if (typeof ctx?.auth?.checkRequest !== "function" || typeof ctx?.routes?.get !== "function")
    throw new TypeError("3D Character Studio requires authenticated GET routes");
}
